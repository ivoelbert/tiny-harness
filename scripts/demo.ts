// `npm run demo`: the web page to click through, with nothing to sign in to. It runs the real Worker on the saved
// sessions of the apps' demo (macos/Fixtures), so a new route works here without being written twice. Only the machines
// and the agent are stand-ins, and nothing reaches the network. It prints an address for each person, and PORT moves
// them. Everything is kept in memory, so restart it to start over. Files in public/ are read on each request: reload
// the page to see a change there, and restart after one in src/.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { Readable } from "node:stream";
import { storage } from "./worker.ts";

const { default: worker, Accounts, Artifact, Registry, Session, Slack, Spending } = await import("../src/index.ts");
const { seal } = await import("../src/vault.ts");
const root = join(import.meta.dirname, "..");
const saved = (name: string) => readFileSync(join(root, "macos/Fixtures", name));
const fixture = (name: string) => JSON.parse(saved(name).toString());
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

globalThis.fetch = async input => { throw new Error(`The demo has no network: ${input instanceof Request ? input.url : input}`); };

// ---- The platform ----

// A session's machine. Every command succeeds and prints nothing.
class Machine {
	running = false;
	images = { base: "demo" };
	start() { this.running = true; }
	async destroy() { this.running = false; }
	async setInactivityTimeout() {}
	async interceptOutboundHttp() {}
	async interceptOutboundHttps() {}
	monitor() { return new Promise(() => {}); }
	async snapshotContainer() { return { id: "demo" }; }
	async exec() { return { stdout: new Response("").body, output: async () => ({ exitCode: 0, stdout: Buffer.alloc(0) }) }; }
}

const waitUntil = (task: Promise<unknown>) => { task.catch(error => console.error(error)); };
const exports = new Proxy({}, { get: () => () => ({}) });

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
	return { get, getByName: get, idFromString: String, idFromName: String, newUniqueId: () => crypto.randomUUID() };
}

// ---- The agent ----

const long = Array.from({ length: 8 }, (_, i) => `Paragraph ${i + 1}. ${Array(6).fill("The quick brown fox jumps over the lazy dog.").join(" ")}`).join("\n\n");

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

	launch({ key }: { key: string }, _choice: unknown, text: string) {
		const run = { log: "", done: false, stopped: false, error: undefined as string | undefined };
		this.runs.set(key, run);
		waitUntil(this.play(run, text.trim().split("\n").at(-1)!));
	}

	private async play(run: { log: string; done: boolean; stopped: boolean; error?: string }, text: string) {
		const emit = (event: object) => { run.log += JSON.stringify(event) + "\n"; };
		const say = (type: string, content: object) => emit({ type, timestamp: new Date().toISOString(), message: { role: type, content: [content] } });
		const id = `toolu_${crypto.randomUUID()}`, start = Date.now();
		emit({ type: "system", subtype: "init", session_id: crypto.randomUUID() });
		say("assistant", { type: "tool_use", id, name: "Bash", input: { command: "ls -la", description: "List the workspace" } });
		await wait(350);
		while (text.includes("slow") && !run.stopped) await wait(100);
		if (!run.stopped) {
			say("user", { type: "tool_result", tool_use_id: id, content: "README.md\nsrc\ntest" });
			emit({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } });
			const reply = text.includes("long reply") ? long : `This is the demo, so nothing ran. You wrote: ${text}`;
			for (const word of reply.split(" ")) {
				if (run.stopped) break;
				emit({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: word + " " } } });
				await wait(12);
			}
			if (!run.stopped) {
				say("assistant", { type: "text", text: reply });
				if (text.includes("fail")) run.error = "The demo failed, as you asked.";
				else emit({ type: "result", duration_ms: Date.now() - start, num_turns: 2 });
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

const env: any = { MCP_KEY: "ab".repeat(32) };
for (const provider of ["GOOGLE", "GITHUB"]) Object.assign(env, { [`SIGNIN_${provider}_CLIENT_ID`]: "demo", [`SIGNIN_${provider}_CLIENT_SECRET`]: "demo" });
Object.assign(env, {
	ACCOUNTS: objects(ctx => new Accounts(ctx, env)), REGISTRY: objects(ctx => new Registry(ctx, env)), SESSION: objects(ctx => new Session(ctx, env)),
	ARTIFACT: objects(ctx => new Artifact(ctx, env)), SLACK: objects(ctx => new Slack(ctx, env)), SPENDING: objects(ctx => new Spending(ctx, env)),
	CLAUDE: objects(() => new Agent(true)), GEMINI: objects(() => new Agent(false)), CODEX: objects(() => new Agent(false)),
	ASSETS: { fetch: async () => file("/index.html")! },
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
const artifacts = fixture("artifacts.json");
// The page opens an artifact's address only when it holds a UUID, so each gets one, the same every time.
artifacts.forEach((artifact: any, index: number) => { artifact.uuid = `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`; });
const sessions = fixture("sessions.json");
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

// As on Cloudflare, a file in public/ answers before the Worker does.
function file(path: string) {
	const type = types[extname(path)];
	if (!type || path.includes("..")) return;
	try { return new Response(readFileSync(join(root, "public", path)), { headers: { ...policy, "content-type": type } }); } catch {}
}

const people = [{ ...ada, about: "sessions, projects, schedules and artifacts" }, { ...max, about: "a developer in one of Ada's projects" },
	{ ...jin, about: "a new account with an invitation" }, { name: "Nobody", about: "signed out", cookie: "" }];
const port = Number(process.env.PORT ?? 8787);
for (const [index, { name, about, cookie }] of people.entries()) {
	const server = createServer(async (request, response) => {
		try {
			const url = new URL(request.url!, `http://${request.headers.host}`);
			const headers = new Headers(Object.entries(request.headers).flatMap(([key, value]) => value === undefined ? [] : [[key, String(value)] as [string, string]]));
			headers.set("cookie", cookie);
			const body = request.method === "GET" || request.method === "HEAD" ? undefined : Readable.toWeb(request) as ReadableStream;
			const answer = file(url.pathname === "/" ? "/index.html" : url.pathname)
				?? await worker.fetch(new Request(url, { method: request.method, headers, body, duplex: "half" } as RequestInit), env, { waitUntil } as any);
			response.writeHead(answer.status, Object.fromEntries(answer.headers));
			if (!answer.body) return void response.end();
			const stream = Readable.fromWeb(answer.body as any);
			response.on("close", () => stream.destroy());
			stream.on("error", () => response.destroy()).pipe(response);
		} catch (error) {
			console.error(error);
			response.writeHead(500).end();
		}
	}).listen(port && port + index, () => console.log(`http://localhost:${(server.address() as { port: number }).port}  ${name}: ${about}`));
}
