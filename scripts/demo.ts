// `npm run demo`: the web page to click through, with nothing to sign in to. It runs the real Worker on the saved
// sessions of the apps' demo (macos/Fixtures), so a new route works here without being written twice. Only the machines
// and the agent are stand-ins, and nothing reaches the network. It prints an address for each person, and PORT moves
// them. Everything is kept in memory, so restart it to start over. Files in public/ are read on each request: reload
// the page to see a change there, and restart after one in src/.
// Live web previews are real, of a server on this computer: a message such as "tiny web preview 5173" runs that command,
// here or in the folder DEMO_FOLDER names, and "tiny sleep" stops the session's machine. "tiny web start" needs Linux.
// The apps want https: put a proxy in front that sends x-forwarded-proto, and name its domain in PREVIEW_DOMAIN.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createServer, request as httpRequest, type IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { Readable } from "node:stream";
import { storage } from "./worker.ts";

const { default: worker, Accounts, Artifact, Registry, SchedulesEgress, Session, Slack, Spending, WebEgress } = await import("../src/index.ts");
const { START_BRIDGE, webName } = await import("../src/webPreview.ts");
const { TINY } = await import("../src/tiny.ts");
const { parseSchedule } = await import("../src/schedules.ts");
const { written } = await import("../src/workflows.ts");
const { seal } = await import("../src/vault.ts");
const root = join(import.meta.dirname, "..");
const saved = (name: string) => readFileSync(join(root, "macos/Fixtures", name));
const fixture = (name: string) => JSON.parse(saved(name).toString());
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// GitHub, as far as a workflow it starts asks: it takes a webhook, and has one issue, one pull request and one failed release.
const author = { login: "ana" }, sha = "4f1c2a9e0b7d";
const github = (path: string) => path.endsWith("/hooks") ? { id: 1 }
	: path.includes("/issues?") ? [{ number: 142, title: "Login page is blank in Safari", html_url: "https://github.com/acme/harness/issues/142", user: author }]
	: path.includes("/pulls?") ? [{ number: 143, title: "Fix the blank login page", html_url: "https://github.com/acme/harness/pull/143", user: author, head: { ref: "safari", sha }, merged_at: "2026-12-01" }]
	: path.includes("/actions/runs?") ? { workflow_runs: [{ id: 7, name: "Release", display_title: "Add the steps column", html_url: "https://github.com/acme/harness/actions/runs/7", conclusion: "failure", event: "push", head_branch: "main", head_sha: sha, head_repository: { full_name: "acme/harness" }, triggering_actor: author }] } : undefined;
globalThis.fetch = async input => {
	const url = input instanceof Request ? input.url : String(input), answer = url.startsWith("https://api.github.com/repos/") && github(url);
	if (answer) return Response.json(answer);
	throw new Error(`The demo has no network: ${url}`);
};

// ---- The platform ----

// What a workflow's commands print. "npm test" fails for one of the packages.
function pretend(command: string, item?: string): { output: string; exit: number } {
	if (command.includes("npm outdated")) return { output: "typescript\nesbuild\nwrangler\n", exit: 0 };
	if (command.includes("npm test")) return item === "esbuild" ? { output: "✖ 1 of 214 tests failed\n", exit: 1 } : { output: "✔ 214 tests passed\n", exit: 0 };
	if (command.includes("pr list")) return { output: "139  Show web apps live beside the conversation\n137  Give scheduled runs the project's secrets\n", exit: 0 };
	if (command.includes("--log-failed")) return { output: "Error: no such column: steps\n", exit: 0 };
	return { output: "Done\n", exit: 0 };
}

// A session's machine. Every command succeeds and prints nothing, except those of a web preview and tiny workflows, which run here, and
// a workflow's, which take a second and only pretend.
class Machine {
	private commands = new Map<string, { output: string; exit: number; at: number }>();
	running = false;
	web: Record<string, { fetch(request: Request): Promise<Response> }> = {};
	images = { base: "demo" };
	start() { this.running = true; }
	async destroy() { this.running = false; }
	async setInactivityTimeout() {}
	async interceptOutboundHttp(host: string, handler: any) { this.web[host] = handler; }
	async interceptOutboundHttps() {}
	monitor() { return new Promise(() => {}); }
	async snapshotContainer() { return { id: "demo" }; }
	async exec(command: string[], { env, stdin }: { env?: Record<string, string>; stdin?: ReadableStream } = {}) {
		const script = command[2] ?? "", dir = command[4], step = this.commands.get(dir);
		if (script.includes("setsid bash")) this.commands.set(dir, { ...pretend(command.at(-1)!, env?.ITEM), at: Date.now() + 900 });
		if (step && command[3] === "read") {
			if (script.includes("-f -s")) await wait(Math.max(0, step.at - Date.now()));
			return { stdout: new Response(Date.now() < step.at ? "" : Buffer.from(step.output).subarray(Number(command[5]) - 1)).body, exitCode: Promise.resolve(0) };
		}
		if (step && script.includes("wrapper.pid")) return { stdout: null, exitCode: Promise.resolve(0), output: async () => ({ exitCode: 0, stdout: Buffer.from(Date.now() < step.at ? "running 0" : String(step.exit)) }) };
		if (command[3] === "shell") {
			const text = await new Response(stdin).text(), { stdout, exitCode } = /^tiny (web|workflows) /.test(text) ? await this.exec(["bash", "-c", text], { env }) : { stdout: "", exitCode: 0 };
			const output = Buffer.from(await new Response(stdout).arrayBuffer());
			return { stdout: new Response(Buffer.concat([Buffer.from(`${await exitCode} ${output.length}\n`), output])).body, exitCode: Promise.resolve(0) };
		}
		const real = command.includes(START_BRIDGE) || command.some(text => /^tiny (web|workflows) /.test(text));
		if (!real) return { stdout: new Response("").body, exitCode: Promise.resolve(0), output: async () => ({ exitCode: 0, stdout: Buffer.alloc(0) }) };
		const run = spawn(command[0], command.slice(1), { cwd: process.env.DEMO_FOLDER ?? process.cwd(), env: { ...process.env, ...env, HOME: process.env.HOME, PATH: `${tinyFor(this)}:${process.env.PATH}` }, stdio: ["pipe", "pipe", "inherit"] });
		run.stdin.end(stdin && Buffer.from(await new Response(stdin).arrayBuffer()));
		const exitCode = new Promise<number>(resolve => run.on("close", code => resolve(code ?? 1)));
		const stdout = Readable.toWeb(run.stdout) as ReadableStream;
		return { stdout, exitCode, output: async () => ({ stdout: Buffer.from(await new Response(stdout).arrayBuffer()), exitCode: await exitCode }) };
	}
	getTcpPort(port: number) {
		return { fetch: (input: Request | string) => new Promise<any>((resolve, reject) => {
			const { url, method, headers, body } = new Request(input, { duplex: "half" } as RequestInit), { host, pathname, search } = new URL(url);
			const sent = httpRequest({ host: "127.0.0.1", port, path: pathname + search, method, headers: { ...Object.fromEntries(headers), host, ...(headers.has("upgrade") && { connection: "upgrade" }) } });
			sent.on("error", reject);
			// The runtime hands a WebSocket on as an object. Here it is the connection itself.
			sent.on("upgrade", (answer, socket, head) => resolve({ status: 101, webSocket: { socket, head }, headers: headersOf(answer) }));
			sent.on("response", answer => resolve(new Response([204, 304].includes(answer.statusCode!) ? null : Readable.toWeb(answer) as any, { status: answer.statusCode, headers: headersOf(answer) })));
			if (body) Readable.fromWeb(body as any).pipe(sent);
			else sent.end();
		}) };
	}
}

function headersOf({ rawHeaders }: IncomingMessage) {
	const headers = new Headers();
	for (let i = 0; i < rawHeaders.length; i += 2) if (!/^(host|connection|transfer-encoding|keep-alive)$/i.test(rawHeaders[i])) headers.append(rawHeaders[i], rawHeaders[i + 1]);
	return headers;
}

const waitUntil = (task: Promise<unknown>) => { task.catch(error => console.error(error)); };
const exports = new Proxy({}, { get: (_, name) => (options: object) => name === "WebEgress" ? new WebEgress(options as any, env) : name === "SchedulesEgress" ? new SchedulesEgress(options as any, env) : {} });

// A Durable Object for each name, with a clock that rings its alarm.
function objects(make: (ctx: any) => any) {
	const live = new Map<string, any>();
	const get = (id: string) => {
		if (live.has(id) && !live.get(id).storage.deleted) return live.get(id).object;
		const store = storage();
		let timer: NodeJS.Timeout;
		const entry: any = { storage: Object.assign(store, {
			setAlarm(at: number) {
				clearTimeout(timer);
				timer = setTimeout(() => waitUntil(Promise.resolve(entry.object.alarm())), Math.min(Math.max(at - Date.now(), 0), 2 ** 31 - 1));
			},
			deleteAlarm() { clearTimeout(timer); },
		}) };
		live.set(id, entry);
		return entry.object = make({ id, storage: store, container: new Machine(), exports, waitUntil, blockConcurrencyWhile: (task: () => unknown) => task() });
	};
	const idFromName = (name: string) => createHash("sha256").update(name).digest("hex");
	return { get, getByName: (name: string) => get(idFromName(name)), idFromString: String, idFromName, newUniqueId: () => idFromName(crypto.randomUUID()) };
}

// The real tiny, with this computer as the workspace. What it asks the harness for reaches the session's own gateway.
const gateway = createServer(async (incoming, response) => {
	const [, machine, host, ...path] = incoming.url!.split("/");
	const body = incoming.method === "GET" ? undefined : Readable.toWeb(incoming) as ReadableStream;
	const headers = { "x-tiny-turn": String(incoming.headers["x-tiny-turn"] ?? "") };
	const answer = await machines[Number(machine)].web[host].fetch(new Request(`http://${host}/${path.join("/")}`, { method: incoming.method, headers, body, duplex: "half" } as RequestInit));
	response.writeHead(answer.status, Object.fromEntries(answer.headers)).end(Buffer.from(await answer.arrayBuffer()));
}).listen(0, "127.0.0.1").unref();
const machines: Machine[] = [], folders: string[] = [];
function tinyFor(machine: Machine) {
	let index = machines.indexOf(machine);
	if (index < 0) {
		index = machines.push(machine) - 1;
		folders[index] = mkdtempSync(join(tmpdir(), "tiny-demo-"));
		// Also where python3 is not in /usr/bin, or an old one is.
		const script = TINY.replace(/^#!.*/, "#!/usr/bin/env python3").replace("service + '.internal'", `'127.0.0.1:${(gateway.address() as { port: number }).port}'`);
		writeFileSync(join(folders[index], "tiny"), script.replace("conn.request(method, path,", `conn.request(method, '/${index}/' + service + '.internal' + path,`), { mode: 0o755 });
	}
	return folders[index];
}

// ---- The agent ----

const long = Array.from({ length: 8 }, (_, i) => `Paragraph ${i + 1}. ${Array(6).fill("The quick brown fox jumps over the lazy dog.").join(" ")}`).join("\n\n");

// What the agent proposes when someone asks for a workflow, or to change one.
const BUGS = { name: "Answer bug reports", start: { event: "issue_labeled", label: "bug" }, steps: [
	{ agent: "Asks for what is missing", prompt: "Read the report. Ask for at most two things you need to make it happen again.", paths: [
		{ when: "Something is missing", steps: [{ run: "Posts the question", command: 'gh issue comment "$EVENT_NUMBER" --body "$REPLY"' }, { wait: "Gives them time to answer", hours: 48 }] },
		{ when: "It’s all there" }] },
	{ agent: "Makes it happen", prompt: "Make the problem happen, starting from a fresh checkout.", paths: [
		{ when: "It happens", steps: [{ agent: "Fixes it and opens a PR", prompt: "Fix it, and show it before and after." }] },
		{ when: "It doesn’t", steps: [{ ask: "Should I close it?", paths: [
			{ when: "Close it", steps: [{ run: "Closes it with what was tried", command: 'gh issue close "$EVENT_NUMBER" --comment "$REPLY"' }] },
			{ when: "Leave it open", then: "end" }] }] }] }] };
const ASKS = { steps: written(fixture("workflows.json")[0].settings.steps).map((step: any) => step.paths ? { ...step, paths: step.paths.map((path: any) => path.when !== "An idea" ? path : { ...path, steps: [
	{ ask: "Is it worth doing?", paths: [{ when: "Yes", steps: path.steps }, { when: "No", steps: [{ run: "Closes it kindly", command: 'gh issue close "$EVENT_NUMBER" --comment "$REPLY"' }] }] }] }) } : step) };
const quoted = (value: object) => `'${JSON.stringify(value).replaceAll("'", `'\\''`)}'`;
const proposes = (text: string) => /^Change the workflow/.test(text) ? `tiny workflows propose 00000000-0000-4000-9000-000000000001 ${quoted(ASKS)}`
	: /workflow/i.test(text) && !/^tiny /.test(text) ? `tiny workflows propose ${quoted(BUGS)}` : undefined;

// Answers as the apps' demo does (macos/Core/Demo.swift): a message with "slow" runs until stopped, "fail" ends in an
// error, and "long reply" gets about 450 words.
class Agent {
	private runs = new Map<string, { log: string; done: boolean; stopped: boolean; error?: string }>();
	private connected?: number;
	constructor(connected: boolean) { if (connected) this.connected = Date.now(); }
	info() { return this.connected ? { state: "connected", connectedAt: this.connected } : null; }
	savedDisk() {}
	sleep() {}
	forget() {}
	suggestTitle() {}
	fork() { return true; }
	disconnect() { this.connected = undefined; }

	launch({ key, session, user }: { key: string; session: string; user: string }, _choice: unknown, text: string) {
		// A step of a workflow takes the first path there is, and names what it made.
		const paths = /tiny workflows choose with exactly one of: '(.+?)'/.exec(text)?.[1];
		if (paths) env.SESSION.getByName(session).chooseStep(user, paths);
		else if (/opens? a PR/i.test(text)) waitUntil(env.SESSION.getByName(session).nameResult(user, "Opened PR #143"));
		const run = { log: "", done: false, stopped: false, error: undefined as string | undefined };
		this.runs.set(key, run);
		waitUntil(this.play(run, proposes(text.trim().split("\n").at(-1)!) ?? text.trim().split("\n").at(-1)!, async command => {
			if (command === "sleep") return env.SESSION.getByName(session).container.destroy();
			return (await env.SESSION.getByName(session).workspaceShell(user, key, `tiny ${command} 2>&1`))?.content[0].text;
		}));
	}

	private async play(run: { log: string; done: boolean; stopped: boolean; error?: string }, text: string, tiny: (command: string) => Promise<string | void>) {
		const emit = (event: object) => { run.log += JSON.stringify(event) + "\n"; };
		const say = (type: string, content: object) => emit({ type, timestamp: new Date().toISOString(), message: { role: type, content: [content] } });
		const id = `toolu_${crypto.randomUUID()}`, start = Date.now();
		emit({ type: "system", subtype: "init", session_id: crypto.randomUUID() });
		const command = /^tiny ((?:web|workflows) .+|sleep)$/s.exec(text)?.[1];
		say("assistant", { type: "tool_use", id, name: "Bash", input: command ? { command: text } : { command: "ls -la", description: "Listing the workspace" } });
		await wait(350);
		const printed = command && await tiny(command);
		while (text.includes("slow") && !run.stopped) await wait(100);
		if (!run.stopped) {
			say("user", { type: "tool_result", tool_use_id: id, content: printed || "README.md\nsrc\ntest" });
			emit({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } });
			const reply = text.includes("long reply") ? long : command?.includes("propose") ? "Have a look at the map. Nothing runs until you start it." : `This is the demo, so nothing ran. You wrote: ${text}`;
			for (const word of reply.split(" ")) {
				if (run.stopped) break;
				emit({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: word + " " } } });
				await wait(12);
			}
			if (!run.stopped) {
				say("assistant", { type: "text", text: reply });
				if (text.includes("fail")) run.error = "The demo failed, as you asked.";
				else emit({ type: "result", result: reply, duration_ms: Date.now() - start, num_turns: 2 });
			}
		}
		run.done = true;
	}

	read(key: string, offset: number, follow: boolean) {
		const run = this.runs.get(key);
		if (!run) return null;
		return Readable.toWeb(Readable.from((async function* () {
			for (;;) {
				const { done } = run;
				const more = Buffer.from(run.log).subarray(offset);
				offset += more.length;
				if (more.length) yield more;
				if (done || !follow) return;
				await wait(20);
			}
		})(), { objectMode: false }));
	}

	status(key: string, stop: boolean) {
		const run = this.runs.get(key);
		if (run && stop) run.stopped = true;
		return { running: !!run && !run.done && !stop, size: run ? Buffer.byteLength(run.log) : 0, error: run?.error };
	}

	release(key: string) { return this.runs.delete(key); }

	// A follow-up joins the running turn. The receipt says the agent read it.
	steer(key: string, id: string) {
		const run = this.runs.get(key);
		if (run) run.log += JSON.stringify({ type: "tiny.delivered", id }) + "\n";
	}
}

// ---- The people ----

// With the Google app registered, so its services are offered.
const env: any = { MCP_KEY: "ab".repeat(32), OAUTH_GOOGLE_CLIENT_ID: "demo", OAUTH_GOOGLE_CLIENT_SECRET: "demo" };
for (const provider of ["GOOGLE", "GITHUB"]) Object.assign(env, { [`SIGNIN_${provider}_CLIENT_ID`]: "demo", [`SIGNIN_${provider}_CLIENT_SECRET`]: "demo" });
Object.assign(env, {
	ACCOUNTS: objects(ctx => new Accounts(ctx, env)), REGISTRY: objects(ctx => new Registry(ctx, env)), SESSION: objects(ctx => new Session(ctx, env)),
	ARTIFACT: objects(ctx => new Artifact(ctx, env)), SLACK: objects(ctx => new Slack(ctx, env)), SPENDING: objects(ctx => new Spending(ctx, env)),
	CLAUDE: objects(() => new Agent(true)), GEMINI: objects(() => new Agent(false)), CODEX: objects(() => new Agent(false)),
	ASSETS: { fetch: async ({ url }: Request) => file(new URL(url).pathname.replace(/^\/$/, "/index")) ?? new Response(null, { status: 404 }) },
});
const directory = env.ACCOUNTS.getByName("main");
directory.setOwner("ada@example.com");

async function person(name: string, email: string, inviter?: { id: string }) {
	if (inviter) await directory.changeInvitation(inviter.id, { action: "invite", email, revision: directory.invitationList(inviter.id).revision });
	const identity = { name, email, provider: "google", subject: email, avatar: null };
	const { user: id, generation } = directory.signIn(identity);
	const secret = await env.REGISTRY.getByName(id).signedIn(identity, id, generation);
	const cookie = `__Host-th-session=${id}.${secret}`;
	const call = async (method: string, path: string, body?: object) => {
		const response = await worker.fetch(new Request(`http://localhost/api/${path}`, { method, headers: { cookie, "content-type": "application/json" }, body: body && JSON.stringify(body) }), env, { waitUntil } as any);
		if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
		return response.json() as any;
	};
	return { id, name, cookie, call };
}

const ada = await person("Ada Morgan", "ada@example.com");
const max = await person("Max Weber", "max@example.com", ada);
const jin = await person("Jin Park", "jin@example.com", ada);
env.CLAUDE.getByName(jin.id).disconnect();

// ---- What Ada has saved ----

const registry = env.REGISTRY.getByName(ada.id);
const sql = registry.ctx.storage.sql;
sql.exec("INSERT INTO mcp_servers (name, url, sealed, header_names) VALUES ('github', 'https://api.githubcopilot.com/mcp/', ?, '[]')", await seal(env.MCP_KEY, "github", "{}"));
sql.exec("INSERT INTO mcp_oauth (name, sealed) VALUES ('github', ?)", await seal(env.MCP_KEY, "oauth:github", JSON.stringify({ clients: {}, tokens: { issuer: "https://github.com", access_token: "demo", token_type: "bearer" } })));
for (const project of fixture("projects.json")) sql.exec("INSERT INTO projects VALUES (?, ?)", project.id, JSON.stringify(project));
for (const { id, settings, proposal } of fixture("schedules.json")) {
	sql.exec("INSERT INTO schedules (id, proposal, created_at) VALUES (?, ?, ?)", id, proposal && JSON.stringify({ ...proposal, at: Date.now(), session: "s-nightly" }), Date.now());
	if (settings) await registry.scheduleSave(ada.id, id, settings);
}
for (const { id, settings: { prompt: _, when: __, starts: ___, steps, ...rest }, runs, arrived = [] } of fixture("workflows.json")) {
	const settings = parseSchedule({ ...rest, steps: written(steps), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, model: "opus", effort: "high" });
	if ("error" in settings) throw new Error(settings.error);
	sql.exec("INSERT INTO schedules (id, created_at) VALUES (?, ?)", id, Date.now());
	const saved = await registry.scheduleSave(ada.id, id, settings, { origin: "http://localhost", approved: true });
	if ("error" in saved) throw new Error(saved.error);
	registry.ctx.storage.kv.put(`steps:${id}`, 0);
	for (const { ago, title, out, state = "done", reason, ways = {}, done, at: now, part } of runs) {
		const at = Date.now() - ago * 60_000;
		sql.exec("INSERT INTO runs (schedule_id, at, state, reason, started_at, ended_at, title, out, trace) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", id, at, state, reason ?? null, at, at + 240_000, title ?? null, out ?? null, JSON.stringify({ done: Object.fromEntries(done.map((step: string) => [step, 1])), ways, now, part }));
	}
	const [last] = sql.exec("SELECT id FROM runs WHERE schedule_id = ? ORDER BY at DESC", id).toArray();
	for (const { ago, title = "", run, reason, payload } of arrived) sql.exec("INSERT INTO schedule_events (delivery, schedule_id, at, event, taken, reason, run) VALUES (?, ?, ?, ?, 1, ?, ?)",
		crypto.randomUUID(), id, Date.now() - ago * 60_000, JSON.stringify({ text: `Stripe: ${title}`, title, vars: payload ? { EVENT: JSON.stringify(payload, null, 1) } : {} }), reason ?? null, run === undefined ? null : last.id);
}
const artifacts = fixture("artifacts.json");
// The page opens an artifact's address only when it holds a UUID, so each gets one, the same every time.
artifacts.forEach((artifact: any, index: number) => { artifact.uuid = `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`; });
// The one that waits for an answer before it sends an email comes first.
const sessions = fixture("sessions.json"), latest = Math.max(...sessions.map((row: any) => row.updatedAt));
sessions.unshift({ ...sessions[0], id: "s-approval", title: "Send Bo and Kim the signups", createdAt: latest, updatedAt: latest });
// The saved sessions end ten minutes ago, whatever day this starts.
const age = Date.now() - 600_000 - Math.max(...sessions.map((row: any) => row.updatedAt));
for (const row of sessions) {
	sql.exec("INSERT INTO sessions (id, title, created_at, updated_at, project_id, preferences, schedule_id, run, parent_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
		row.id, row.title, row.createdAt + age, row.updatedAt + age, row.projectId, JSON.stringify({ model: row.model, effort: row.effort }), row.scheduleId, Number(row.run), row.parentId);
	const session = env.SESSION.getByName(row.id);
	const project = registry.projects().find((project: any) => project.id === row.projectId);
	session.setOwner(ada.id, { provider: "claude", setup: project && { scope: project.id, repo: project.repo, branch: project.branch, accountCheckout: project.accountCheckout, connections: ["github"] } });
	const events = artifacts.reduce((text: string, { id, uuid }: any) => text.replaceAll(`"${id}"`, `"${uuid}"`), saved(`${row.id}.jsonl`).toString()).trim().split("\n");
	for (const event of events) session.appendJson(event);
	for (const { type, request, server, tool, message, question: title, choices } of events.map(event => JSON.parse(event))) if (type === "harness.approval" && request !== "event") session.kv.put(`approval:${request}`, { request, server, tool, args: {}, at: Date.now(), key: "approval_choice", field: "approval_choice", question: { message, title, choices } });
	session.kv.put("turns", events.filter(event => JSON.parse(event).type === "harness.user").length);
}
for (const { id, uuid, title, versions, projectId, session, createdAt, updatedAt } of artifacts) {
	sql.exec("INSERT INTO artifacts (id, title, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", uuid, title, projectId, createdAt + age, updatedAt + age);
	const [page, preview] = ["html", "jpg"].map(type => new Uint8Array(saved(`artifacts/${id}.${type}`)).buffer);
	env.ARTIFACT.getByName(uuid).save(ada.id, "demo", { page, preview });
	for (let version = 1; version <= versions; version++) sql.exec("INSERT INTO artifact_versions VALUES (?, ?, 'demo', ?, ?, ?)", uuid, version, title, session ?? "", updatedAt + age);
}
// Max is in Ada's project and can open one of its sessions. Jin has an invitation to it and nothing else.
for (const email of ["max@example.com", "jin@example.com"]) await ada.call("POST", "projects/p-harness/members", { email });
await max.call("POST", `invitation/${directory.invitesFor(max.id)[0].id}`);
await ada.call("PATCH", "sessions/s-changelog", { shared: true });

// ---- The server ----

const types: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png" };
const policy = Object.fromEntries(readFileSync(join(root, "public/_headers"), "utf8").split("\n").filter(line => /^\s+\S+: /.test(line)).map(line => line.trim().split(/: (.*)/)));

// As on Cloudflare, a page has an address without .html too.
function file(path: string) {
	if (!extname(path)) path += ".html";
	const type = types[extname(path)];
	if (!type || path.includes("..")) return;
	try { return new Response(readFileSync(join(root, "public", path)), { headers: { ...policy, "content-type": type } }); } catch {}
}

const people = [{ ...ada, about: "sessions, projects, schedules and artifacts" }, { ...max, about: "a developer in one of Ada's projects" },
	{ ...jin, about: "a new account with an invitation" }, { name: "Nobody", about: "signed out", cookie: "" }];
const port = Number(process.env.PORT ?? 8787);
for (const [index, { name, about, cookie }] of people.entries()) {
	const asked = (request: IncomingMessage) => {
		const url = new URL(request.url!, `${request.headers["x-forwarded-proto"] ?? "http"}://${request.headers.host}`), app = webName(env, url) !== undefined;
		const headers = new Headers(Object.entries(request.headers).flatMap(([key, value]) => value === undefined ? [] : [[key, String(value)] as [string, string]]));
		if (!app) headers.set("cookie", cookie);
		const body = request.method === "GET" || request.method === "HEAD" ? undefined : Readable.toWeb(request) as ReadableStream;
		return { url, app, request: new Request(url, { method: request.method, headers, body, duplex: "half" } as RequestInit) };
	};
	const server = createServer(async (incoming, response) => {
		try {
			const { url, app, request } = asked(incoming);
			const answer = await worker.fetch(request, env, { waitUntil } as any);
			const sent = Object.fromEntries(answer.headers) as Record<string, string | string[]>;
			if (sent["set-cookie"]) sent["set-cookie"] = answer.headers.getSetCookie();
			response.writeHead(answer.status, sent);
			if (!answer.body) return void response.end();
			const stream = Readable.fromWeb(answer.body as any);
			response.on("close", () => stream.destroy());
			stream.on("error", () => response.destroy()).pipe(response);
		} catch (error) {
			console.error(error);
			response.writeHead(500).end();
		}
	}).on("upgrade", async (incoming: IncomingMessage, socket: Socket) => {
		const { app, request } = asked(incoming);
		const answer: any = app ? await worker.fetch(request, env, { waitUntil } as any) : undefined;
		if (answer?.status !== 101) return socket.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n");
		const { socket: other, head } = answer.webSocket as { socket: Socket; head: Buffer };
		socket.write(`HTTP/1.1 101 Switching Protocols\r\nconnection: upgrade\r\n${[...answer.headers].map(([key, value]) => `${key}: ${value}\r\n`).join("")}\r\n`);
		if (head.length) socket.write(head);
		socket.pipe(other).pipe(socket);
		for (const [one, two] of [[socket, other], [other, socket]]) one.on("error", () => two.destroy()).on("close", () => two.destroy());
	}).listen(port && port + index, () => {
		const { port } = server.address() as { port: number };
		if (!index) env.PREVIEW_DOMAIN = process.env.PREVIEW_DOMAIN ?? `previews.localhost:${port}`;
		// To the browser, the page and a web preview are two sites, as when they are deployed. Only browsers know these names.
		console.log(`http://tiny.localhost:${port}  ${name}: ${about}`);
	});
}
