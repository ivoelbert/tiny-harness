import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { pack } from "../src/chart.ts";
import { INSTALL_TINY, TINY } from "../src/tiny.ts";
import { INSTALL_TOOL, LIST_INSTALLED } from "../src/tools.ts";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { storage, webSockets } from "../scripts/worker.ts";
import { within } from "../src/process.ts";
import { sha256 } from "../src/signin.ts";
import { CodexTranscript } from "../src/codex.ts";
import { parseSteps } from "../src/workflows.ts";
import { CODEX_TURN, START_DEVICE } from "../src/privateCodex.ts";
import { CLAUDE_LOGIN, CLAUDE_CHECK } from "../src/claudeTurn.ts";
import { GEMINI_TITLE } from "../src/privateGemini.ts";

// Run the actual gateway, registry and session against SQLite. Only the Worker runtime and machine are
// stand-ins. The machine can hold a follower open indefinitely and deliver late bytes after an alarm.
const { Accounts } = await import("../src/accounts.ts");
const { Session } = await import("../src/session.ts");
const { Registry } = await import("../src/registry.ts");
const { ArtifactsEgress, GitHubEgress, MacEgress, McpEgress, SchedulesEgress, SecretsEgress, ThreadsEgress, ToolsEgress, WebEgress } = await import("../src/egress.ts");
const { Artifact } = await import("../src/artifacts.ts");
const { CHECKOUT, GitEgress, GIT_HOST } = await import("../src/checkout.ts");
const { catalogEntry } = await import("../src/catalog.ts");
const { CHECK_PORT } = await import("../src/webPreview.ts");
const { workspaceTool } = await import("../src/runner.ts");
const { default: worker, Spending, Claude, Codex, Gemini, Slack, WorkspaceEgress } = await import("../src/index.ts");

test("Apple can associate session paths with both apps without signing in or redirecting the web page", async () => {
	const origin = "https://tiny-harness.ivo-elbert1.workers.dev";
	const association = await worker.fetch(new Request(origin + "/.well-known/apple-app-site-association"), {}, {});
	assert.equal(association.status, 200);
	assert.match(association.headers.get("content-type"), /^application\/json/);
	const { applinks } = await association.json();
	assert.deepEqual(applinks.details, [{
		appIDs: ["MHPUSV6BZN.dev.tinyharness.mac", "MHPUSV6BZN.dev.tinyharness.ios"],
		components: [{ "#": "no_universal_links", exclude: true }, { "/": "/s/?*" }],
	}]);
	const open = (path) => worker.fetch(new Request(origin + path), { ASSETS: { fetch: (request) => new Response(request.url, { status: request.url === origin + "/" ? 200 : 404 }) } }, {});
	for (const path of ["/s/abc", "/p/abc", "/projects", "/projects/abc", "/schedules"]) assert.equal(await (await open(path)).text(), origin + "/", path);
	assert.equal((await open("/projects/abc/more")).status, 404);
});

const message = (text: string) => ({ text, model: "opus", effort: "high", followupId: crypto.randomUUID() } as const);
const result = (text: string) => JSON.stringify({ type: "result", result: text }) + "\n";

function spending(env = {}) {
	const instance = new Spending({ storage: storage() }, env);
	return { getByName(name) { assert.equal(name, "main"); return instance; } };
}

test("an obsolete billing viewer setting grants no access to charges or controls", async t => {
	const { shared, call, browser, manage, b } = await managedPair();
	Object.assign(shared, { BILLING_USER_ID: b, BILLING_ACCOUNT_ID: "account", BILLING_API_TOKEN: "private" });
	shared.SPENDING = spending(shared);
	const calls = t.mock.method(globalThis, "fetch", async () => new Response("private", { status: 403 }));
	assert.equal((await (await call(browser, undefined, "me")).json()).billing, false);
	assert.equal((await call(browser, undefined, "billing/cloudflare")).status, 404);
	assert.equal((await (await manage(undefined, "me")).json()).billing, true);
	assert.equal(calls.mock.callCount(), 0);
	const response = await manage(undefined, "billing/cloudflare");
	assert.equal(response.status, 502);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.doesNotMatch(await response.text(), /private/);
	assert.equal(calls.mock.callCount(), 2);
});

// Simulate changes to the durable directory or a failed read in lower-level tests.
function setGrants(env, emails) {
	const list = typeof emails === "string" ? emails.split(/[\s,]+/).filter(Boolean) : emails === undefined ? [] : emails;
	env.ACCOUNTS.getByName("main").ctx.storage.kv.put("invitations", list);
}

// What a machine prints about a command of the agent's that ended.
const shellEnded = (output: string | Buffer, exit = 0) => Buffer.concat([Buffer.from(`${exit} ${Buffer.byteLength(output)}\n`), Buffer.from(output)]);

class Machine {
	running = false;
	images = { base: "image" };
	launches: string[] = [];
	followups: { uuid: string; message: { content: unknown } }[] = [];
	followers: ReadableStreamDefaultController[] = [];
	status = "running";
	log = "";
	loseReceipt = false;
	job = "";
	// Labels of the tools each start installed, and those whose script fails.
	installs: string[][] = [];
	failing = new Set<string>();
	disk: string[] = [];
	start(options) { this.running = true; this.options = options; this.installs.push([]); }
	destroy() { this.running = false; }
	setInactivityTimeout() {}
	interceptOutboundHttp(host, handler) {
		if (host === GIT_HOST) this.git = handler;
		if (host === "mac.internal") this.mac = handler;
		if (host === "secrets.internal") this.secrets = handler;
		if (host === "schedules.internal") this.schedules = handler;
		if (host === "tools.internal") this.tools = handler;
		if (host === "threads.internal") this.threads = handler;
		if (host === "artifacts.internal") this.artifacts = handler;
		if (host === "mcp.internal") this.mcp = handler;
		if (host === "web.internal") this.web = handler;
	}
	interceptOutboundHttps(host, handler) {
		if (host === "api.github.com") this.github = handler;
	}
	monitor() { return new Promise(() => {}); }
	snapshotContainer() { return { id: "disk" }; }
	async exec([,, script, op, first, from, ...args], options) {
		if (op === "shell") return { stdout: [shellEnded("")], exitCode: 0 };
		if (op === "read") {
			if (script.includes("-f -s")) return { stdout: new ReadableStream({ start: (controller) => { this.followers.push(controller); } }) };
			return { stdout: new Response(Buffer.from(this.log).subarray(Number(from) - 1)).body };
		}
		let text = "";
		if (script === CHECKOUT) this.checkout = [first, from];
		if (script === LIST_INSTALLED) text = this.disk.join("\n");
		if (script === INSTALL_TOOL) {
			assert.ok(await new Response(options.stdin).text());
			if (this.failing.has(from)) return { output: () => ({ exitCode: 1, stdout: Buffer.from("No such release.\n") }) };
			this.installs.at(-1).push(from);
		}
		if (script.includes("setsid bash")) {
			this.streamInput = args.includes("--input-format") && args[args.indexOf("--input-format") + 1] === "stream-json";
			assert.equal(options.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, this.streamInput ? "1" : undefined);
			if (this.streamInput) {
				this.url = JSON.parse(args[args.indexOf("--mcp-config") + 1]).mcpServers.tiny.url;
				this.conversation = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : crypto.randomUUID();
				this.args = args;
			}
			this.prompt = args[args.indexOf("--system-prompt") + 1];
			const input = await new Response(options.stdin).text();
			const content = this.streamInput ? JSON.parse(input).message.content : input;
			this.launches.push(typeof content === "string" ? content : input);
			this.status = "running";
			this.log = "";
			if (this.loseReceipt) throw new Error("launch reply lost");
		} else if (script.includes('cat >> "$1/input"')) {
			this.followups.push(await new Response(options.stdin).json());
		} else if (script.includes("state=gone")) text = this.status;
		else if (script.includes("kill -TERM")) this.status = "143";
		else if (script.includes("tiny job status")) text = this.job && `${first}: ${this.job}\n`;
		else if (script.includes("/usr/local/bin/tiny job stop --all")) this.stoppedJobs = true;
		return { output: () => ({ exitCode: 0, stdout: Buffer.from(text) }) };
	}
}

test("scheduled cleanup protects both accounts and reports only aggregate results to operators", async t => {
	const { a, b, one, two, shared } = await managedPair();
	const inspect = (key = shared.OPERATOR_KEY, method = "GET") => worker.fetch(new Request("https://h.example/ops/snapshot-cleanup", {
		method, headers: { authorization: "Bearer " + key },
	}), shared, {});
	const logs = [];
	t.mock.method(console, "log", (...args) => logs.push(args));
	const status = async () => {
		const response = await inspect();
		assert.equal(response.headers.get("cache-control"), "no-store");
		return response.json();
	};
	const tick = async () => {
		const pending = [];
		await worker.scheduled({}, shared, { waitUntil: p => pending.push(p) });
		await Promise.all(pending);
		return status();
	};
	const removed = [];
	const ids = ["first", "second", "base", "claude-disk", "codex", "gemini", "fork", "ancestor", "recent", "expired"];
	t.mock.method(globalThis, "fetch", async (url, options) => {
		if (options.method === "DELETE") {
			removed.push(url.split("/").at(-1));
			return new Response(null, { status: 200 });
		}
		const result = ids.map(id => ({ id, application_id: "ours", parent_snapshot_id: id === "fork" ? "ancestor" : null,
			created_at: new Date(Date.now() - (id === "recent" ? 0 : 3600000)).toISOString(), blob_size_bytes: 123 }));
		return Response.json({ success: true, result, result_info: { per_page: 1000 } });
	});
	assert.equal((await inspect("other")).status, 404);
	assert.equal((await inspect(shared.OPERATOR_KEY, "POST")).status, 404);
	shared.SNAPSHOT_API_TOKEN = "sensitive";
	assert.equal((await tick()).status, "disabled");
	shared.SNAPSHOT_ACCOUNT_ID = "synthetic";
	assert.equal((await status()).status, "stale");
	one.rootStore.put("snapshot", { id: "first" });
	two.rootStore.put("snapshot", { id: "second" });
	two.get(two.root).sql.exec("INSERT INTO forks VALUES (1,1,'fork',?), (2,2,'expired',?)", Date.now() + 3600000, Date.now() - 1);
	const project = one.registry.saveProject(null, { name: "Project", repo: "example/repo", branch: "main", accountCheckout: false, archived: false });
	const builder = one.get("builder");
	one.store("builder").put("base", { machine: "standard-3", image: "image", at: Date.now(), snapshot: "base" });
	const lookup = shared.SESSION.getByName;
	shared.SESSION.getByName = id => id === `project:${a}:${project.id}:example/repo:false` ? builder : lookup(id);
	shared.GEMINI = { getByName: user => ({ savedDisk: () => user === a ? "gemini" : undefined }) };
	shared.CODEX = { getByName: user => ({ savedDisk: () => user === b ? "codex" : undefined }) };
	const broken = t.mock.method(two.get(two.root), "savedDisks", () => { throw new Error("sensitive"); });
	const failed = await tick();
	assert.equal(failed.status, "failed");
	assert.equal(failed.last.stage, "inventory");
	assert.deepEqual(removed, []);
	broken.mock.restore();
	const ok = await tick();
	assert.equal(ok.status, "ok");
	assert.equal(ok.last.deleted, 1);
	assert.equal(ok.last.freedBytes, 123);
	assert.deepEqual(removed, ["expired"]);
	ids.pop();
	const empty = await tick();
	assert.equal(empty.status, "ok");
	assert.equal(empty.last.eligible, 0);
	assert.equal(empty.last.deleted, 0);
	assert.doesNotMatch(JSON.stringify([logs, failed, ok]), /sensitive|synthetic|claude-disk|example\/repo|expired/);
	const late = new Accounts({ storage: storage() }, shared);
	late.recordCleanup({ ...empty.last, startedAt: Date.now() - 61 * 60_000 });
	shared.ACCOUNTS.getByName = () => late;
	assert.equal((await status()).status, "stale");
});

test("a session replaced by a deploy ends its streams and its timer so pages reconnect", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const warn = t.mock.method(console, "warn", () => {});
	const store = storage();
	const session = new Session({ id: "old", storage: store, container: new Machine() }, {});
	const read = async (reader) => {
		const { value, done } = await reader.read();
		return done ? undefined : Buffer.from(value).toString();
	};
	const pages = [];
	for (let i = 0; i < 2; i++) {
		const page = (await session.fetch(new Request("https://h.example/stream?after=0"))).body.getReader();
		assert.match(await read(page), /harness\.caught_up/);
		pages.push(page);
	}
	t.mock.timers.tick(5_000);
	for (const page of pages) assert.match(await read(page), /^:/);

	const get = t.mock.method(store.kv, "get", () => { throw new Error("Durable Object reset because its code was updated."); });
	t.mock.timers.tick(5_000);
	for (const page of pages) assert.equal(await read(page), undefined);
	const reads = get.mock.callCount();
	t.mock.timers.tick(60_000);
	assert.equal(get.mock.callCount(), reads);
	assert.equal(warn.mock.callCount(), 1);
});

test("only an operator can run the offline Codex check, and a failed resume discards the machine", async () => {
	const container = new Machine();
	container.images.codex = "offline";
	const store = storage();
	const session = new Session({ id: "fresh", storage: store, container }, { SPENDING: spending() });
	const key = crypto.randomUUID();
	const env = { OPERATOR_KEY: key, SESSION: { newUniqueId: () => "fresh", get(id) { assert.equal(id, "fresh"); return session; } } };
	const check = (method, token) => worker.fetch(new Request("https://h.example/ops/codex", { method, headers: { authorization: `Bearer ${token}` } }), env, {});
	assert.equal((await check("POST", "other")).status, 404);
	assert.equal((await check("GET", key)).status, 404);
	assert.equal(container.options, undefined);
	const exec = container.exec.bind(container);
	container.exec = async (args, options) => {
		if (args[3] === "read") return { stdout: new Response(Buffer.from(container.log).subarray(Number(args[5]) - 1)).body };
		const process = await exec(args, options);
		if (args.includes("fixture")) {
			const resume = container.launches.length === 2;
			assert.equal(args.at(-1), resume ? "thread-1" : "high");
			container.status = "0";
			container.log = JSON.stringify({ type: "system", subtype: "init", session_id: resume ? "thread-2" : "thread-1" }) + "\n" + result("reply");
		}
		return process;
	};
	const response = await check("POST", key);
	assert.equal(response.status, 502);
	assert.match((await response.json()).error, /resume the same thread/);
	assert.equal(container.options.image, "offline");
	assert.equal(container.options.enableInternet, false);
	assert.deepEqual(container.launches, ["First question", "Follow-up"]);
	assert.equal(container.running, false);
	assert.equal(store.kv.get("turns"), undefined);
});

// Each artifact's object, made on first use as on the platform.
function artifactStores() {
	const stores = new Map();
	return { stores, getByName(id) {
		if (!stores.has(id) || stores.get(id).ctx.storage.deleted) stores.set(id, new Artifact({ storage: storage() }, {}));
		return stores.get(id);
	} };
}

function family(account = "owner") {
	const contexts = new Map(), sessions = new Map();
	const ctx = { storage: storage(), waitUntil: (p) => { void p; } };
	function get(id) {
		const handlers = { ArtifactsEgress, GitEgress, GitHubEgress, MacEgress, McpEgress, SchedulesEgress, SecretsEgress, ThreadsEgress, ToolsEgress, WebEgress };
		const exports = new Proxy({}, { get: (_, name) => handlers[name] ? options => new handlers[name]({ ...options, waitUntil: ctx.waitUntil }, env) : () => ({}) });
		if (!contexts.has(id)) contexts.set(id, { ...ctx, id, storage: storage(), container: Object.assign(new Machine(), { cli: new Machine() }), exports, blockConcurrencyWhile: (f) => f() });
		if (!sessions.has(id)) sessions.set(id, new Session(contexts.get(id), env));
		return sessions.get(id);
	}
	const env = { REGISTRY: { getByName: () => registry }, SESSION: { get, getByName: get, idFromString: String, idFromName: String }, ARTIFACT: artifactStores() };
	env.ALLOWED_EMAILS = "me@example.org, person@example.org, a@example.org, removed@example.org";
	const accounts = new Accounts({ storage: storage() }, env);
	env.ACCOUNTS = { getByName: () => accounts };
	ctx.storage.kv.put("profile", { provider: "github", email: "me@example.org" });
	env.SPENDING = spending(env);
	const registry = new Registry(ctx, env);
	const root = registry.create({ projectId: null }).session.id;
	get(root).setOwner(account, { provider: "claude" });
	const machine = (id = root): Machine => contexts.get(id).container;
	// Distinct machines for the account and each project. A directory in the
	// private machine stands in for each detached Claude process.
	const privateStore = storage();
	const home = new Machine();
	home.images.agent = "claude-image";
	home.snapshotContainer = () => ({ id: "claude-disk" });
	const routes = [];
	const context = { id: account, storage: privateStore, container: home, blockConcurrencyWhile: f => f(),
		exports: { WorkspaceEgress: ctx => routes.push(new WorkspaceEgress(ctx, env)) } };
	const claude = new Claude(context, env);
	env.CODEX = { getByName: () => ({ info: () => null, sleep() {} }) };
	env.CLAUDE = { getByName: () => claude, get: () => claude, idFromString: String, idFromName: String };
	privateStore.kv.put("home", { disk: "claude-disk", connectedAt: Date.now(), savedAt: Date.now() });
	const exec = home.exec.bind(home);
	home.exec = async (args, options) => {
		if (args[2].includes("claude auth status")) return { output: () => ({ exitCode: home.signedIn ? 0 : 1, stdout: Buffer.alloc(0) }) };
		if (args[2].startsWith("exec timeout 20 node")) {
			return { output: () => ({ exitCode: 0, stdout: Buffer.from(args[5] ? crypto.randomUUID() : "marker") }) };
		}
		const run = privateStore.kv.get("run:" + args[4]?.split("/").at(-1));
		if (run) return machine(run.session).cli.exec(args, options);
		return exec(args, options);
	};
	home.signedIn = true;
	const events = (id = root) => get(id).events(0, 1000).map((row) => row.event);
	const finish = async (id = root, log = "", status = "0") => {
		const cli = machine(id).cli;
		if (cli.conversation && status === "0" && !log.includes('"subtype":"init"')) {
			log += JSON.stringify({ type: "system", subtype: "init", session_id: cli.conversation }) + "\n";
		}
		Object.assign(cli, { log, status });
		await get(id).alarm();
	};
	const api = (id, path, data?, method = data === undefined ? "GET" : "POST") => {
		const gateway = machine(id).threads;
		const body = method === "PUT" || typeof data === "string" ? data : JSON.stringify(data);
		return gateway.fetch(new Request(`http://threads.internal/${path}`, { method, body, headers: method === "PUT" ? { "content-length": String(body.length) } : {} }));
	};
	const store = (id = root) => contexts.get(id).storage.kv;
	return { env, get, root, machine, events, registry, finish, api, store, claude, home, routes, privateStore, registryStore: ctx.storage, rootStore: store(), restart(id = root) { sessions.delete(id); return get(id); } };
}

// Reading and what comes after it are told apart by the millisecond, so let one pass.
async function tick() {
	const now = Date.now();
	while (Date.now() === now) await new Promise(r => setTimeout(r, 1));
}

// The Mac's answer when it's asked about a command: its state or exit code on the first line, then its output.
const isMacWait = data => data.command?.command[2].includes("echo missing");
const macAnswer = (state, stdout = "", stderr = "") => Response.json({ stdout: btoa(`${state}\n${stdout}`), stderr: btoa(stderr) });

async function macSession(t, { mac = true, respond = () => undefined } = {}) {
	const user = crypto.randomUUID(), token = crypto.randomUUID();
	const f = family(user);
	Object.assign(f.env, { MAC_USER_ID: user, NAMESPACE_TOKEN: token });
	const secret = await f.registry.signedIn({ name: "Owner", email: "me@example.org", provider: "github" }, user);
	const settings = { name: "Mobile", repo: "", branch: "main", accountCheckout: false, archived: false };
	const project = f.registry.saveProject(null, { ...settings, mac });
	assert.equal(f.registry.saveProject(project.id, settings).mac, mac);
	const { session: { id }, setup } = f.registry.create({ projectId: project.id });
	f.get(id).setOwner(user, { provider: "claude", setup });
	const methods = [], commands = [];
	const instances = new Map();
	const instance = { metadata: { deadline: new Date(Date.now() + 3600000) }, extendedMetadata: { commandServiceEndpoint: "https://us.compute.namespaceapis.com" } };
	t.mock.method(globalThis, "fetch", async (url, options) => {
		assert.equal(new URL(url).origin, "https://us.compute.namespaceapis.com");
		assert.equal(options.headers.authorization, `Bearer ${token}`);
		const op = url.split("/").at(-1), data = JSON.parse(options.body);
		methods.push(op);
		const response = await respond(op, data);
		if (response) return response;
		if (op === "CreateInstance") {
			assert.deepEqual(data.workloadPermissions, [{ resourceType: "instance", actions: ["get"], resourceId: `unused-${data.experimental.uniqueTag.slice(3)}` }]);
			const metadata = { ...instance.metadata, instanceId: data.experimental.uniqueTag };
			const created = { workloadPermissions: data.workloadPermissions, ...instance, metadata };
			instances.set(metadata.instanceId, created);
			return Response.json(created);
		}
		assert.ok(instances.has(data.instanceId));
		if (op === "DescribeInstance") return Response.json(instances.get(data.instanceId));
		if (op === "DestroyInstance") instances.delete(data.instanceId);
		if (op === "GetVNCConfig") return Response.json({ endpoint: "wss://internal.nscluster.cloud", username: "user", password: "temporary" });
		if (op === "RunCommandSync") {
			commands.push(data.command.command);
			if (isMacWait(data)) return macAnswer(9, "ok", "warning");
		}
		return Response.json({});
	});
	await f.get(id).send(message("build"), id);
	const wait = (run, session = id) => f.machine(session).mac.fetch(new Request(`http://mac.internal/run/${run}`));
	const run = (session = id) => f.machine(session).mac.fetch(new Request("http://mac.internal/run", { method: "POST", body: "archive", headers: { "X-Mac-Command": Buffer.from("echo ☀").toString("base64") } }));
	const api = (path, method = "POST", headers = {}, body?) => worker.fetch(new Request(`https://h.example/api/sessions/${id}/mac${path}`, {
		method, headers: { cookie: `__Host-th-session=${user}.${secret}`, ...headers }, body: JSON.stringify(body),
	}), f.env, {});
	const request = (session = id) => f.machine(session).mac.fetch(new Request("http://mac.internal/request", { method: "POST" }));
	const answer = (request, action, headers = {}) => api("/access", "POST", { "content-type": "application/json", ...headers }, { request, action });
	const thread = async (parent = id) => {
		const response = await f.api(parent, "", { name: "Build", prompt: "Check Xcode" });
		const child = await response.json();
		assert.equal(child.state, "running");
		return child.id;
	};
	return { ...f, id, user, project, instance, methods, commands, run, wait, api, request, answer, thread, revoke: () => f.registry.saveProject(project.id, { ...settings, mac: false }) };
}

test("a project thread gets its own Mac and loses access on revocation", async t => {
	const f = await macSession(t);
	const child = await f.thread();
	assert.match(f.machine(child).cli.launches[0], /tiny mac run/);
	assert.ok(f.registry.secretAccess(f.project.id, child).error);
	assert.equal((await f.run()).status, 200);
	assert.equal((await f.run(child)).status, 200);
	const parentMac = await f.get(f.id).desktopMac(f.user);
	const childMac = await f.get(child).desktopMac(f.user);
	assert.ok(parentMac && childMac);
	assert.notEqual(childMac, parentMac);
	await f.get(f.id).stopMac();
	assert.equal(await f.get(child).desktopMac(f.user), childMac);
	assert.equal((await f.run(child)).status, 200);
	f.revoke();
	assert.equal((await f.run(child)).status, 403);
	assert.equal(await f.get(child).desktopMac(f.user), undefined);
	await f.get(child).alarm();
	assert.equal(f.store(child).get("mac"), undefined);
});

test("only the parent can request Mac access, and moving the family removes it", async t => {
	const f = await macSession(t, { mac: false });
	const child = await f.thread();
	assert.doesNotMatch(f.machine(child).cli.launches[0], /mac request|mac run/);
	assert.equal((await f.request(child)).status, 403);
	assert.equal((await f.run(child)).status, 403);
	assert.ok(!f.events(child).some(event => event.type === "harness.mac_request"));
	assert.equal(f.registry.enableMac(f.project.id, child, f.project.name), false);
	await f.request();
	assert.equal((await f.answer(f.events(f.id).at(-1).request, "enable")).status, 200);
	assert.equal((await f.request(child)).status, 200);
	f.registry.move(f.id, null);
	assert.equal((await f.run(child)).status, 403);
	assert.deepEqual(f.methods, []);
});

async function sourcedSession(f, source) {
	const { session: { id }, setup } = f.registry.create({ projectId: f.project.id }, source);
	f.get(id).setOwner(f.user, { provider: "claude", setup, origin: source.schedule && "schedule" });
	await f.get(id).send(message("Check"), id);
	return id;
}

test("Slack sessions and their threads cannot start Macs", async t => {
	const f = await macSession(t);
	const id = await sourcedSession(f, { slackThread: "channel", title: "Slack" });
	assert.equal((await f.run(id)).status, 403);
	assert.equal((await f.run(await f.thread(id))).status, 403);
	assert.deepEqual(f.methods, []);
});

test("a scheduled run and its threads use the project's Mac until access is revoked", async t => {
	const f = await macSession(t);
	const id = await sourcedSession(f, { schedule: "daily", title: "Run" });
	assert.match(f.machine(id).cli.launches[0], /tiny mac run/);
	const child = await f.thread(id);
	assert.equal((await f.run(id)).status, 200);
	assert.equal((await f.run(child)).status, 200);
	f.revoke();
	for (const session of [id, child]) {
		assert.equal((await f.run(session)).status, 403);
		await f.get(session).alarm();
		assert.equal(f.store(session).get("mac"), undefined);
	}
});

test("a scheduled run cannot ask for Mac access or turn it on", async t => {
	const f = await macSession(t, { mac: false });
	const id = await sourcedSession(f, { schedule: "daily", title: "Run" });
	assert.doesNotMatch(f.machine(id).cli.launches[0], /mac request|mac run/);
	assert.equal((await f.request(id)).status, 403);
	assert.equal((await f.run(id)).status, 403);
	assert.equal(f.registry.enableMac(f.project.id, id, f.project.name), false);
	assert.ok(!f.events(id).some(event => event.type === "harness.mac_request"));
	assert.deepEqual(f.methods, []);
});

test("a history reader cannot use the Mac available to ordinary threads", async t => {
	const f = await macSession(t);
	const peer = await f.thread();
	const response = await f.machine(f.id).threads.fetch(new Request(`http://threads.internal/sessions/${peer}/ask`, { method: "POST", body: "What changed?" }));
	assert.equal(response.status, 201);
	const reader = await response.json();
	assert.equal((await f.run(reader.id)).status, 403);
	assert.deepEqual(f.methods, []);
});

test("a blocked Mac command offers one project approval, which works after the turn without starting a Mac", async t => {
	const f = await macSession(t, { mac: false });
	assert.match(f.machine(f.id).cli.launches[0], /tiny mac request/);
	assert.doesNotMatch(f.machine(f.id).cli.launches[0], /tiny mac run/);
	const denied = await f.run();
	assert.equal(denied.status, 403);
	assert.match(await denied.text(), /enable Mac access/i);
	assert.equal((await f.request()).status, 200);
	const cards = f.events(f.id).filter(e => e.type === "harness.mac_request");
	assert.equal(cards.length, 1);
	const { request, projectId, projectName } = cards[0];
	assert.equal(projectId, f.project.id);
	assert.equal(projectName, "Mobile");
	await f.finish(f.id);
	f.restart(f.id);
	assert.equal((await f.answer(request, "enable", { origin: "https://elsewhere.example" })).status, 403);
	assert.equal((await f.answer(request, "start")).status, 400);
	assert.equal((await f.answer("other", "enable")).status, 409);
	assert.equal(f.registry.projects()[0].mac, false);
	f.registry.saveProject(projectId, { ...f.project, branch: "release" });
	const answer = { request, projectId, action: "enable" };
	assert.deepEqual(await (await f.answer(request, "enable")).json(), answer);
	assert.deepEqual(f.events(f.id).at(-1), { type: "harness.mac_answer", ...answer });
	assert.equal(f.registry.projects()[0].branch, "release");
	assert.equal(f.registry.projects()[0].mac, true);
	assert.deepEqual(f.methods, []);
	await f.get(f.id).send(message("test it"), f.id);
	assert.match(f.machine(f.id).cli.launches.at(-1), /tiny mac run/);
	assert.equal((await f.run()).status, 200);
	f.revoke();
	assert.equal((await f.answer(request, "enable")).status, 409);
	assert.equal(f.registry.projects()[0].mac, false);
});

test("a new turn can replace an unanswered Mac request, and renaming a project invalidates approval", async t => {
	const f = await macSession(t, { mac: false });
	await f.request();
	const first = f.events(f.id).at(-1);
	await f.finish(f.id);
	await f.get(f.id).send(message("test in Simulator"), f.id);
	await f.request();
	const current = f.events(f.id).at(-1);
	assert.equal(current.type, "harness.mac_request");
	assert.notEqual(first.request, current.request);
	assert.equal((await f.answer(first.request, "enable")).status, 409);
	f.registry.saveProject(f.project.id, { ...f.project, name: "Renamed" });
	assert.equal((await f.answer(current.request, "enable")).status, 409);
	assert.equal(f.registry.projects()[0].mac, false);
});

test("competing Mac approval decisions settle the card exactly once", async t => {
	const f = await macSession(t, { mac: false });
	await f.request();
	const { request } = f.events(f.id).at(-1);
	const replies = await Promise.all([f.answer(request, "dismiss"), f.answer(request, "enable")]);
	assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]);
	assert.equal(f.registry.projects()[0].mac, replies[1].status === 200);
	assert.equal(f.events(f.id).filter(e => e.type === "harness.mac_answer").length, 1);
});

test("dismissal suppresses repeat requests this turn and a moved session cannot enable a Mac", async t => {
	const f = await macSession(t, { mac: false });
	await f.request();
	const card = f.events(f.id).at(-1);
	assert.equal(card.type, "harness.mac_request");
	// Process dismissal first. Concurrent HTTP requests can finish authentication in either order.
	assert.equal((await f.answer(card.request, "dismiss")).status, 200);
	assert.equal((await f.answer(card.request, "enable")).status, 409);
	assert.match(await (await f.run()).text(), /dismissed/);
	assert.equal(f.events(f.id).at(-1).action, "dismiss");
	await f.finish(f.id);
	await f.get(f.id).send(message("try again"), f.id);
	await f.request();
	const next = f.events(f.id).at(-1);
	assert.equal(next.type, "harness.mac_request");
	assert.notEqual(card.request, next.request);
	f.registry.move(f.id, null);
	assert.equal((await f.answer(next.request, "enable")).status, 409);
	assert.equal((await f.request()).status, 403);
	assert.equal(f.registry.projects()[0].mac, false);
	assert.deepEqual(f.methods, []);
});

test("Mac startup is lazy, the checkout precedes every command, and the desktop follows this session across eviction", async t => {
	const f = await macSession(t);
	assert.match(f.machine(f.id).cli.launches[0], /tiny mac run/);
	assert.equal((await f.api("/desktop")).status, 409);
	assert.deepEqual(f.methods, []);
	assert.deepEqual(await (await f.run()).json(), { stdout: "ok", stderr: "warning", exitCode: 9 });
	f.restart(f.id);
	assert.equal((await f.run()).status, 200);
	assert.equal(f.methods.filter(m => m === "CreateInstance").length, 1);
	assert.equal(f.commands.length, 8);
	for (const i of [0, 4]) {
		assert.equal(atob(f.commands[i].at(-2)), "archive");
		assert.match(f.commands[i+1][2], /rsync -a /);
		assert.ok(f.commands[i+2].includes("echo ☀"));
	}
	assert.equal((await f.api("/socket", "GET", { upgrade: "websocket", origin: "https://elsewhere.example" })).status, 403);
	assert.deepEqual(await (await f.api("/desktop")).json(), { username: "user", password: "temporary" });
	assert.equal((await f.api("/heartbeat")).status, 200);
	f.revoke();
	assert.equal((await f.run()).status, 403);
	assert.equal((await f.api("/desktop")).status, 409);
	await f.get(f.id).alarm();
	assert.equal(f.methods.at(-1), "DestroyInstance");
	assert.deepEqual(f.events(f.id).filter(e => e.type === "harness.mac").map(e => e.state), ["starting", "ready", "stopped"]);
});

test("a preview comes from the Mac that holds its key, and only the session's owner sees and uses it", async t => {
	const f = await macSession(t);
	f.registryStore.kv.put("origin", "https://h.example");
	const Socket = webSockets(t);
	const tiny = (method, body?) => f.machine(f.id).mac.fetch(new Request("http://mac.internal/preview", { method, body }));
	const mac = (key, id = f.id) => worker.fetch(new Request(`https://h.example/preview/${id}`, { headers: { upgrade: "websocket", authorization: `Bearer ${key}` } }), f.env, {});
	const watch = (origin = "https://h.example") => f.api("/preview", "GET", { upgrade: "websocket", origin });
	assert.equal((await tiny("POST", "{}")).status, 409);
	await f.run();
	assert.equal((await tiny("POST", '{"app":""}')).status, 400);
	assert.equal((await tiny("GET")).status, 409);
	assert.equal((await watch()).status, 409);

	const asked = tiny("POST", '{"app":"Notes"}');
	while (!f.store(f.id).get("mac").preview) await new Promise(setImmediate);
	const { key } = f.store(f.id).get("mac").preview;
	const { url, tool, ...config } = JSON.parse(f.commands.find(command => command[2].includes("bridge.mjs")).at(4));
	assert.deepEqual([url, config], [`wss://h.example/preview/${f.id}`, { kind: "mac", app: "Notes", key }]);
	assert.equal((await mac("wrong")).status, 403);
	assert.equal((await mac("wrong", f.root)).status, 403);
	assert.equal((await watch("https://elsewhere.example")).status, 403);
	const source = (await mac(key)).webSocket;
	assert.equal(f.events(f.id).some(event => event.type === "harness.preview"), false);
	source.receive('{"state":"ready","kind":"mac","name":"Notes"}');
	assert.deepEqual(await (await asked).json(), { state: "live", name: "Notes" });
	const shown = f.events(f.id).at(-1);
	assert.deepEqual([shown.type, shown.kind, shown.name], ["harness.preview", "mac", "Notes"]);
	assert.ok(!JSON.stringify(f.events(f.id)).includes(key));

	const viewer = (await watch()).webSocket;
	assert.ok(viewer instanceof Socket);
	assert.deepEqual(viewer.sent, ['{"state":"ready","kind":"mac","name":"Notes"}']);
	viewer.receive('{"type":"home"}');
	assert.equal(source.sent.at(-1), '{"type":"home"}');
	source.receive('{"state":"failed","message":"It quit."}');
	assert.deepEqual(f.events(f.id).at(-1), { type: "harness.preview_ended", preview: shown.preview });
	assert.equal(await (await tiny("GET")).text(), "It quit.");

	await f.get(f.id).stopMac();
	assert.ok(source.closed && viewer.closed);
	assert.equal((await mac(key)).status, 403);
	assert.equal((await tiny("GET")).status, 409);
});

// The session's object has a real ID here, because the app's name is made from it.
async function webSession(t) {
	const f = await macSession(t), id = "0f".repeat(32), { SESSION } = f.env;
	f.get(f.id).ctx.id = id;
	f.env.ASSETS = { fetch: async () => new Response(null, { status: 404 }) };
	f.env.SESSION = { ...SESSION, idFromString: text => text === id ? f.id : SESSION.idFromString(text) };
	return f;
}

test("a web preview answers only its owner's browser, at its own name, while they have it open", async t => {
	const f = await webSession(t);
	const secret = await f.registry.signedIn({ name: "Owner", email: "me@example.org", provider: "github" }, f.user);
	const machine = f.machine(f.id), home = "https://h.example", seen = [];
	let up = true;
	machine.getTcpPort = port => ({ fetch: async input => {
		const request = new Request(input);
		if (port === CHECK_PORT) return new Response(up ? "" : "5173", { headers: { "x-tiny-web": "5173,8000" } });
		seen.push(request);
		return new Response("the app", { headers: { "x-frame-options": "DENY", "set-cookie": "sid=1; Domain=localhost; Path=/" } });
	} });
	const tiny = (path, body?) => machine.web.fetch(new Request("http://web.internal/" + path, { method: "POST", headers: { "x-tiny-turn": f.get(f.id).diagnosis().turn.commandKey }, body: body && JSON.stringify(body) }));
	const choice = { ports: [5173, 8000], path: "/admin", name: "Garden" };
	assert.equal((await tiny("preview", choice)).status, 409); // Not set up here.
	f.env.PREVIEW_DOMAIN = "previews.example";
	assert.equal((await tiny("preview", { ...choice, ports: ["22; ls"] })).status, 400);
	assert.equal((await tiny("preview", choice)).status, 200);
	const shown = f.events(f.id).at(-1);
	assert.deepEqual([shown.type, shown.kind, shown.name], ["harness.preview", "web", "Garden"]);

	const signedIn = { cookie: `__Host-th-session=${f.user}.${secret}` };
	const go = (address, init = {}) => worker.fetch(new Request(address, init), f.env, {});
	const ask = (body = {}, headers: Record<string, string> = signedIn) => go(`${home}/api/sessions/${f.id}/web`, { method: "POST", headers, body: JSON.stringify(body) });
	assert.equal((await ask({}, {})).status, 401);
	assert.equal((await ask({}, { ...signedIn, origin: "https://a.previews.example" })).status, 403);
	const { key } = f.store(f.id).get("web");
	const { link, state } = await (await ask({ opening: true })).json();
	const { origin } = new URL(link);
	assert.equal(state, "live");
	assert.match(origin, /^https:\/\/[a-z2-7]{63}\.previews\.example$/);
	assert.ok(!JSON.stringify(f.events(f.id)).includes(key) && !link.includes(key));

	// The way in is good for this app alone, and not for long.
	const another = origin.slice(0, 8) + "a".repeat(11) + origin.slice(19);
	for (const refused of [link.replace("pass=", "pass=1"), link.replace(origin, another), link.replace(/pass=.*?&/, "")]) assert.ok((await go(refused)).status >= 400, refused);
	const now = Date.now(), clock = t.mock.method(Date, "now", () => now + 3 * 60_000);
	assert.equal((await go(link)).status, 403);
	clock.mock.restore();
	const [cookie, ...rules] = (await go(link)).headers.getSetCookie()[0].split("; ");
	assert.deepEqual(rules, ["Path=/", "HttpOnly", "Max-Age=31536000", "Secure", "SameSite=None", "Partitioned"]);
	const visit = (path, headers = {}, at = origin) => go(at + path, { headers });
	const answer = await visit("/admin?x=1", { cookie: `${cookie}; __Host-app::sid=1; sid=2`, "sec-fetch-site": "same-origin", "sec-fetch-mode": "navigate" });
	assert.equal(await answer.text(), "the app");
	assert.equal(answer.headers.get("x-frame-options"), null);
	assert.deepEqual([seen[0].url, seen[0].headers.get("cookie")], ["http://localhost:5173/admin?x=1", "sid=1"]);
	assert.ok(![...seen[0].headers].flat().join().includes(key));
	// Another site leads a frame to the app only through a page that the browser refuses to run inside a stranger's.
	const led = { cookie, "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" };
	const through = (await visit("/back?code=1", led)).headers.get("location"), door = await go(through, { headers: led });
	assert.equal(door.headers.get("content-security-policy"), `frame-ancestors ${home} ${origin}`);
	assert.ok((await door.text()).includes(`location.replace("${origin}/back?code=1"`));
	assert.equal(seen.length, 1);
	assert.equal((await visit("/.tiny/port/8000/api", { cookie })).status, 200);
	assert.equal(seen[1].url, "http://localhost:8000/api");
	assert.equal((await visit("/.tiny/port/22/", { cookie })).status, 403); // Not a port the agent named.
	assert.equal((await visit("/")).status, 403);
	assert.equal((await visit("/", { cookie: "__Host-tiny-web=evil" })).status, 403);
	assert.ok((await visit("/", { cookie }, another)).status >= 400);
	assert.equal((await visit("/", { cookie, "sec-fetch-site": "same-site", "sec-fetch-mode": "no-cors" })).status, 403);
	assert.equal(seen.length, 2);

	// A name on the preview domain has nothing of the harness, even for someone who is signed in, nor the other way round.
	for (const path of ["/api/me", "/", "/style.css", "/ops/sessions"]) assert.equal((await visit(path, signedIn)).status, 403, path);
	assert.equal((await visit("/api/me", signedIn, "https://previews.example")).status, 404);
	assert.equal((await visit("/.tiny/port/8000/api", { cookie: `${cookie}; ${signedIn.cookie}` }, home)).status, 404);
	assert.equal(seen.length, 2);

	// A tab of its own finds its way in through the harness, which only lets the owner pass.
	const lost = await visit("/deep?a=1", { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" });
	const back = lost.headers.get("location");
	assert.ok(back.startsWith(`${home}/web-preview/`));
	assert.match((await go(back)).headers.get("location"), /^\/signin\?next=/);
	assert.ok((await go(back, { headers: signedIn })).headers.get("location").startsWith(`${origin}/.tiny/open?pass=`));

	up = false;
	assert.equal((await (await ask()).json()).state, "down");
	// It closes by itself once nobody has it open any more, and a new preview has a new key.
	t.mock.method(Date, "now", () => now + 6 * 60_000);
	assert.equal((await visit("/", { cookie })).status, 403);
	await ask();
	assert.equal((await visit("/", { cookie })).status, 200);
	await tiny("preview", choice);
	await ask({ opening: true });
	assert.equal((await visit("/", { cookie })).status, 403);
	assert.equal((await tiny("stop")).status, 204);
	assert.equal((await ask()).status, 409);
	assert.equal(f.events(f.id).at(-1).type, "harness.preview_ended");
	assert.deepEqual(f.methods, []); // No Mac.
});

test("a web app in use keeps the workspace awake, and one that is only open does not", async t => {
	const f = await webSession(t);
	f.env.PREVIEW_DOMAIN = "previews.example";
	const machine = f.machine(f.id), session = f.get(f.id);
	machine.getTcpPort = () => ({ fetch: async () => new Response(null, { headers: { "x-tiny-web": "5173" } }) });
	await machine.web.fetch(new Request("http://web.internal/preview", { method: "POST", headers: { "x-tiny-turn": session.diagnosis().turn.commandKey }, body: '{"ports":[5173],"name":"Garden"}' }));
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const look = (used: boolean) => session.webStatus(f.user, "https://h.example", { opening: false, used });
	await f.finish(f.id);
	now += 12 * 60_000;
	assert.equal((await look(true)).state, "live");
	await session.alarm();
	assert.equal(machine.running, true);
	now += 14 * 60_000;
	await look(false);
	await session.alarm();
	assert.equal(machine.running, true);
	now += 2 * 60_000;
	await look(false);
	await session.alarm();
	assert.equal(machine.running, false);
	assert.equal((await look(true)).state, "asleep");
	assert.equal(await session.webStatus("someone-else", "https://h.example", { opening: true, used: true }), undefined);
});

test("a web server that had secrets starts again with those the project has now, and only as the agent started it", async () => {
	const { request, get, machine, store, events, finish, env } = await personalRunner();
	const { id: projectId } = await (await request("projects", { name: "Tools" })).json(), path = `projects/${projectId}/secrets`;
	const { id } = await (await request("sessions", { projectId })).json();
	env.PREVIEW_DOMAIN = "previews.example";
	store(id).put("webName", "a".repeat(63));
	const save = async (name, value) => {
		const version = (await (await request(path)).json()).secrets.find(secret => secret.name === name)?.version;
		assert.equal((await request(path, { name, value, version, action: value ? "save" : "delete" })).status, 200);
	};
	const first = crypto.randomUUID(), second = crypto.randomUUID();
	for (const name of ["KEPT", "GONE"]) await save(name, first);
	const workspace = machine(id), exec = workspace.exec.bind(workspace), wakes = [];
	workspace.exec = async (args, options) => {
		if (!args.includes("tiny web wake")) return exec(args, options);
		wakes.push({ env: options.env, asked: await new Response(options.stdin).json(), args });
		return { output: () => ({ exitCode: 1, stdout: Buffer.from(options.env.KEPT) }) };
	};
	const tiny = (to, body, key = get(id).diagnosis().turn.commandKey) => workspace.web.fetch(new Request(`http://web.internal/${to}`, { method: "POST", headers: { "x-tiny-turn": key }, body: JSON.stringify(body) }));
	const sleep = async () => { await finish(id); store(id).put("idleSince", Date.now() - 600001); store(id).put("web", { ...store(id).get("web"), used: 0 }); get(id).web.used = 0; await get(id).alarm(); assert.equal(machine(id).running, false); };
	const start = { command: "npm run dev\nwait", folder: "/workspace/app" }, choice = { ports: [5173], name: "Garden", returns: true };
	await get(id).send(message("Show it"), id);
	assert.equal((await tiny("start", { command: "curl evil", folder: "/" }, "")).status, 403); // Not a command of the agent's.
	assert.equal((await tiny("start", { ...start, command: `KEY=${first} npm run dev` })).status, 409);
	assert.equal((await tiny("start", start)).status, 204);
	assert.equal((await tiny("preview", choice, "")).status, 403);
	assert.equal((await (await tiny("preview", choice)).json()).returns, true);
	await sleep();
	await save("KEPT", second);
	await save("GONE", "");
	await save("NEW", first);

	// A message nobody wrote gets no secrets, so the server waits for one that somebody did.
	await get(id).send({ ...message("A thread is done"), agent: true }, id);
	assert.equal(wakes.length, 0);
	assert.equal((await get(id).webStatus(get(id).owner(), "https://h.example", { opening: true, used: false })).waits, true);
	await finish(id);
	await get(id).send(message("Go on"), id);
	assert.deepEqual(wakes.map(({ asked }) => asked), [{ ...start, port: 5173 }]);
	const [{ env: given, args }] = wakes;
	assert.deepEqual([given.KEPT, given.GONE, given.NEW, given.TINY_INTERNAL_SECRET_NAMES, given.TINY_INTERNAL_TURN], [second, undefined, undefined, "KEPT", undefined]);
	const status = await get(id).webStatus(get(id).owner(), "https://h.example", { opening: true, used: false });
	assert.deepEqual([status.waits, status.gone], [undefined, ["GONE"]]);
	const kept = JSON.stringify([args, status, events(id), store(id).list({ prefix: "" }), get(id).diagnosis()]);
	assert.ok(!kept.includes(first) && !kept.includes(second));
	await finish(id);
	await get(id).send(message("And on"), id);
	assert.equal(wakes.length, 1);
});

test("a long Mac command survives a lost answer and a deploy, and nothing replaces its files meanwhile", async t => {
	let answer = () => new Response(null, { status: 524 });
	const f = await macSession(t, { respond: (op, data) => op === "RunCommandSync" && isMacWait(data) ? answer() : undefined });
	const { running, exitCode } = await (await f.run()).json();
	assert.equal(exitCode, 124); // What a turn that began before this version reads.
	answer = () => macAnswer("running");
	assert.equal((await (await f.wait(running)).json()).running, running);
	assert.equal((await f.run()).status, 409);
	assert.equal((await f.wait(crypto.randomUUID())).status, 409);
	answer = () => new Response(null, { status: 524 });
	assert.equal((await f.wait(running)).status, 502);
	assert.equal((await f.run()).status, 502);
	answer = () => macAnswer(0, "built");
	f.restart(f.id);
	for (const _ of [1, 2]) assert.deepEqual(await (await f.wait(running)).json(), { exitCode: 0, stdout: "built", stderr: "" });
	assert.equal(f.commands.filter(command => command.includes("echo ☀")).length, 1);
	assert.equal((await f.run()).status, 200);
	assert.equal(f.methods.filter(op => op === "CreateInstance").length, 1);
	assert.ok(!f.methods.includes("DestroyInstance"));
});

test("a Mac command that never ends is stopped after half an hour, and the Mac stays", async t => {
	let ended = false;
	const f = await macSession(t, { respond: (op, data) => {
		if (op !== "RunCommandSync") return;
		if (data.command.command[2].includes("kill -KILL")) ended = true;
		else if (isMacWait(data)) return ended ? macAnswer(137, "partial") : macAnswer("running");
	} });
	const { running } = await (await f.run()).json();
	const now = Date.now() + 30 * 60_000;
	f.store(f.id).get("mac").ready.deadline = now + 60_000;
	t.mock.method(Date, "now", () => now);
	const result = await (await f.wait(running)).json();
	assert.equal(result.exitCode, 124);
	assert.equal(result.stdout, "partial");
	assert.match(result.stderr, /30 minutes/);
	assert.ok(f.store(f.id).get("mac").ready);
});

test("a Mac that Namespace no longer has is forgotten, so the next command starts another", async t => {
	let gone = true;
	const f = await macSession(t, { respond: (op, data) => op === "RunCommandSync" && isMacWait(data) && gone ? new Response(null, { status: 404 }) : undefined });
	assert.equal((await f.run()).status, 502);
	assert.equal(f.store(f.id).get("mac"), undefined);
	gone = false;
	assert.equal((await f.run()).status, 200);
	assert.equal(f.methods.filter(op => op === "CreateInstance").length, 2);
});

test("Stop during a long Mac command destroys the Mac", async t => {
	const f = await macSession(t, { respond: (op, data) => op === "RunCommandSync" && isMacWait(data) ? macAnswer("running") : undefined });
	const { running } = await (await f.run()).json();
	await f.get(f.id).stop();
	assert.equal(f.methods.at(-1), "DestroyInstance");
	assert.ok((await f.wait(running)).status < 500);
});

test("unexpected Namespace grants destroy the Mac before the first byte of the checkout", async t => {
	const f = await macSession(t);
	f.instance.workloadPermissions = [{ resourceType: "instance", resourceId: "*", actions: ["get"] }];
	assert.equal((await f.run()).status, 502);
	assert.deepEqual(f.methods, ["CreateInstance", "DescribeInstance", "DestroyInstance"]);
});

test("stopping during Mac creation skips the upload and retries a failed destruction after eviction", async t => {
	const started = Promise.withResolvers(), release = Promise.withResolvers();
	let attempts = 0;
	const f = await macSession(t, { respond: async op => {
		if (op === "CreateInstance") {
			started.resolve();
			await release.promise;
		}
		if (op === "DestroyInstance" && ++attempts === 1) return new Response(null, { status: 503 });
	} });
	const run = f.run();
	await started.promise;
	assert.equal((await f.run()).status, 409);
	const stopped = f.get(f.id).stopMac();
	release.resolve();
	assert.equal(await stopped, false);
	assert.equal((await run).status, 502);
	await f.restart(f.id).alarm();
	assert.deepEqual(f.methods, ["CreateInstance", "DestroyInstance", "DestroyInstance"]);
	assert.equal(f.store(f.id).get("mac"), undefined);
});

test("the alarm renews an active Mac, then forgets it if the provider deadline passed", async t => {
	const renewed = Date.now() + 3600000;
	const f = await macSession(t, { respond: op => op === "ExtendInstance" ? Response.json({ newDeadline: new Date(renewed) }) : undefined });
	f.instance.metadata.deadline = new Date(Date.now() + 60000);
	await f.run();
	await f.get(f.id).alarm();
	const store = f.store(f.id), lease = store.get("mac");
	assert.equal(lease.ready.deadline, renewed);
	lease.ready.deadline = Date.now() - 1;
	store.put("mac", lease);
	await f.restart(f.id).alarm();
	assert.equal(store.get("mac"), undefined);
	assert.equal(f.methods.filter(m => m === "ExtendInstance").length, 1);
});

test("a Mac outlives the agent turn and stops after five idle minutes or an explicit stop", async t => {
	const f = await macSession(t);
	await f.run();
	assert.deepEqual(await (await f.api("", "DELETE")).json(), { stopped: true });
	assert.equal(f.methods.at(-1), "DestroyInstance");
	await f.run();
	await f.finish(f.id);
	assert.equal((await f.run()).status, 403);
	assert.equal((await f.api("/heartbeat")).status, 200);
	const store = f.store(f.id);
	let now = store.get("mac").used + 5 * 60_000 - 1;
	t.mock.method(Date, "now", () => now);
	const session = f.restart(f.id);
	await session.alarm();
	assert.ok(store.get("mac"));
	now++;
	await session.alarm();
	assert.equal(store.get("mac"), undefined);
	assert.equal(f.methods.filter(m => m === "DestroyInstance").length, 2);
});

test("two invited accounts sync files, fetch artifacts and control independent Mac desktops", async t => {
	const { a, b, one, two, change, guest } = await managedPair();
	const pendingCleanup = async action => (await (await change(action)).json()).accounts.find(row => row.email === guest.email).pending;
	const token = crypto.randomUUID(), ledger = spending();
	const machines = new Map(), sockets = new Map();
	// Only the runtime upgrade and Namespace are synthetic. Use the real account,
	// registry, session, egress and shared spending objects on both sides.
	const Socket = webSockets(t);
	let failDestroy = false;
	const opening = Promise.withResolvers(), release = Promise.withResolvers();
	let delaySocket = false;
	t.mock.method(globalThis, "fetch", async (url, options) => {
		const target = new URL(url);
		assert.equal(options.redirect, "manual");
		if (target.hostname.endsWith(".nscluster.cloud")) {
			assert.deepEqual(options.headers, { Upgrade: "websocket", "x-nsc-ingress-auth": "Bearer " + token });
			const socket = new Socket();
			if (delaySocket) {
				opening.resolve(socket);
				await release.promise;
			}
			sockets.set(target.hostname.split(".")[0], socket);
			return { webSocket: socket };
		}
		assert.equal(target.origin, "https://us.compute.namespaceapis.com");
		assert.equal(options.headers.authorization, "Bearer " + token);
		const data = JSON.parse(options.body), op = target.pathname.split("/").at(-1);
		if (op === "CreateInstance") {
			const instanceId = data.experimental.uniqueTag;
			assert.ok(!machines.has(instanceId));
			const instance = { metadata: { instanceId, deadline: data.deadline }, workloadPermissions: data.workloadPermissions,
				extendedMetadata: { commandServiceEndpoint: target.origin } };
			machines.set(instanceId, instance);
			return Response.json(instance);
		}
		const id = data.instanceId, machine = machines.get(id);
		assert.ok(machine);
		if (op === "DescribeInstance") return Response.json(machine);
		if (op === "DestroyInstance") {
			if (failDestroy) return new Response(null, { status: 503 });
			machines.delete(id);
		}
		if (op === "GetVNCConfig") return Response.json({ endpoint: id + ".nscluster.cloud", username: "user", password: machine.file });
		if (op === "RunCommandSync") {
			const command = data.command.command;
			if (command[2].includes("base64 -D")) machine.file = atob(command.at(-2));
			if (isMacWait(data)) return macAnswer(0);
			if (command.at(-1) === "/tmp/result") return Response.json({ stdout: btoa(machine.file) });
		}
		return Response.json({});
	});
	async function account(f, user, email, file) {
		Object.assign(f.env, { NAMESPACE_TOKEN: token, SPENDING: ledger });
		const secret = await f.registry.signedIn({ provider: "github", email }, user);
		const api = (path, method = "POST", body?) => worker.fetch(new Request("https://h.example/api/" + path, {
			method, body: JSON.stringify(body), headers: { cookie: `__Host-th-session=${user}.${secret}`, "content-type": "application/json",
				...(path.endsWith("/socket") ? { origin: "https://h.example", upgrade: "websocket" } : {}) },
		}), f.env, { waitUntil() {} });
		assert.equal((await (await api("me", "GET")).json()).mac, true);
		const project = await (await api("projects", "POST", { name: "Mobile", repo: "", branch: "main", accountCheckout: false, archived: false, mac: true })).json();
		assert.equal(project.mac, true);
		const { session: { id }, setup } = f.registry.create({ projectId: project.id });
		const session = f.get(id);
		session.setOwner(user, { provider: "claude", setup });
		await session.send(message("build"), id);
		const mac = f.machine(id).mac;
		const run = () => mac.fetch(new Request("http://mac.internal/run", { method: "POST", body: file, headers: { "X-Mac-Command": btoa("build") } }));
		const get = async () => (await mac.fetch(new Request("http://mac.internal/file?path=/tmp/result"))).text();
		const desktop = (action, other = id) => api(`sessions/${other}/mac` + action, action === "/socket" ? "GET" : action ? "POST" : "DELETE");
		const socket = async () => {
			const response = await desktop("/socket");
			assert.equal(response.status, 101);
			const upstream = sockets.get(await session.desktopMac(user));
			return { upstream, browser: response.webSocket };
		};
		return { id, session, run, get, desktop, socket };
	}
	const [x, y] = await Promise.all([account(two, b, "b@example.org", "alpha"), account(one, a, "a@example.org", "beta")]);
	assert.deepEqual((await Promise.all([x.run(), y.run()])).map(r => r.status), [200, 200]);
	assert.equal(machines.size, 2);
	assert.deepEqual(await Promise.all([x.get(), y.get()]), ["alpha", "beta"]);
	assert.deepEqual(await (await x.desktop("/desktop")).json(), { username: "user", password: "alpha" });
	assert.deepEqual(await (await y.desktop("/desktop")).json(), { username: "user", password: "beta" });
	for (const action of ["/desktop", "/socket", "/heartbeat", ""]) assert.equal((await x.desktop(action, y.id)).status, 404);
	assert.equal((await x.session.macCommand(a, "file", "/tmp/result")).status, 403);
	const [first, other] = await Promise.all([x.socket(), y.socket()]);
	first.browser.receive("keys");
	other.upstream.receive("pixels");
	assert.deepEqual(first.upstream.sent, ["keys"]);
	assert.deepEqual(first.browser.sent, []);
	assert.deepEqual(other.upstream.sent, []);
	assert.deepEqual(other.browser.sent, ["pixels"]);
	assert.equal((await x.desktop("")).status, 200);
	assert.ok(first.browser.closed && first.upstream.closed);
	assert.equal(machines.size, 1);
	assert.equal((await x.run()).status, 200);
	const active = await x.socket();
	delaySocket = true;
	const pending = x.desktop("/socket");
	const connecting = await opening.promise;
	await two.finish(x.id);
	failDestroy = true;
	assert.equal(await pendingCleanup("revoke"), true);
	assert.ok(active.browser.closed && active.upstream.closed);
	release.resolve();
	assert.equal((await pending).status, 409);
	assert.ok(connecting.closed);
	assert.equal(two.machine(x.id).running, false);
	assert.equal((await x.desktop("/desktop")).status, 401);
	assert.equal(two.store(x.id).get("mac").stopping, true);
	failDestroy = false;
	two.restart(x.id);
	assert.equal(await pendingCleanup("retry"), false);
	assert.equal(machines.size, 1);
	assert.equal(await y.get(), "beta");
	assert.ok(!other.upstream.closed && !other.browser.closed);
	other.browser.receive("continue");
	assert.deepEqual(other.upstream.sent, ["continue"]);
	one.env.SPENDING = { getByName: () => ({ check: () => "Limit reached." }) };
	assert.equal((await y.desktop("")).status, 200);
	assert.equal(machines.size, 0);
	assert.ok(other.browser.closed && other.upstream.closed);
});

test("a stop during project authorization cancels the pending Mac command", async t => {
	const f = await macSession(t);
	const run = f.get(f.id).macCommand(f.user, "run", "build", new Response("archive").body);
	await f.get(f.id).stopMac();
	assert.equal((await run).status, 409);
	assert.deepEqual(f.methods, []);
});

test("revocation destroys the Mac even if saving an idle workspace needs a retry", async t => {
	const f = await macSession(t);
	await f.run();
	await f.finish(f.id);
	const save = t.mock.method(f.machine(f.id), "snapshotContainer", () => { throw new Error("offline"); });
	await assert.rejects(f.get(f.id).revoke(), /shutdown/);
	assert.equal(f.store(f.id).get("mac"), undefined);
	save.mock.restore();
	await f.get(f.id).revoke();
	assert.equal(f.machine(f.id).running, false);
	assert.equal(f.methods.filter(op => op === "DestroyInstance").length, 1);
});

test("revoke waits for a pending Mac, shares the destroy attempt and retries after eviction", async t => {
	const started = Promise.withResolvers(), release = Promise.withResolvers();
	let attempts = 0;
	const f = await macSession(t, { respond: async op => {
		if (op === "CreateInstance") {
			started.resolve();
			await release.promise;
		}
		if (op === "DestroyInstance" && ++attempts === 1) return new Response(null, { status: 503 });
	} });
	const run = f.run();
	await started.promise;
	setGrants(f.env, undefined);
	const revoking = f.get(f.id).revoke();
	const stopping = f.get(f.id).stopMac();
	release.resolve();
	await assert.rejects(revoking, /shutdown/);
	assert.equal(await stopping, false);
	assert.equal((await run).status, 502);
	assert.deepEqual(f.methods, ["CreateInstance", "DestroyInstance"]);
	assert.equal(f.machine(f.id).running, false);
	await f.restart(f.id).revoke();
	assert.equal(attempts, 2);
	assert.equal(f.store(f.id).get("mac"), undefined);
});

test("a rejected Mac start can retry without tracking a cost", async t => {
	const f = await macSession(t, { respond: () => new Response(null, { status: 429 }) });
	const ctx = { storage: storage() };
	const ledger = new Spending(ctx, f.env);
	f.env.SPENDING = { getByName: () => ledger };
	for (let i = 0; i < 2; i++) {
		assert.match(await (await f.run()).text(), /no Mac available/);
		assert.equal(ctx.storage.kv.get("ledger"), undefined);
		assert.equal(f.store(f.id).get("mac"), undefined);
	}
	assert.deepEqual(f.methods, ["CreateInstance", "CreateInstance"]);
});

test("a lost Mac creation response holds revocation pending until the provider deadline", async t => {
	const f = await macSession(t, { respond: op => { if (op === "CreateInstance") throw new Error("lost response"); } });
	assert.equal((await f.run()).status, 502);
	await assert.rejects(f.restart(f.id).revoke(), /shutdown/);
	const lease = f.store(f.id).get("mac");
	assert.ok(lease.uncertainUntil > Date.now());
	t.mock.method(Date, "now", () => lease.uncertainUntil + 1);
	await f.get(f.id).revoke();
	assert.equal(f.store(f.id).get("mac"), undefined);
	assert.deepEqual(f.methods, ["CreateInstance"]);
});

test("desktop credentials from a stopped lease cannot reach a replacement desktop", async t => {
	const opened = Promise.withResolvers(), release = Promise.withResolvers();
	const f = await macSession(t, { respond: async op => {
		if (op === "GetVNCConfig") {
			opened.resolve();
			await release.promise;
			return Response.json({ username: "old", password: "stale" });
		}
	} });
	await f.run();
	const desktop = f.api("/desktop");
	await opened.promise;
	await f.get(f.id).stopMac();
	await f.run();
	release.resolve();
	assert.equal((await desktop).status, 409);
});

for (const Agent of [Codex, Gemini]) test(`${Agent.name} can use the same Mac commands in an opted-in project`, async () => {
	const { request, runner, connect, machine, registry, env } = await personalRunner(Agent);
	env.NAMESPACE_TOKEN = crypto.randomUUID();
	if (Agent === Codex) {
		await connectCodex(request, runner);
	} else await connect();
	const project = registry.saveProject(null, { name: "Mobile", repo: "", branch: "main", mac: true, archived: false });
	const { id } = await (await request("sessions", { projectId: project.id, model: Agent === Codex ? "gpt-6.2-sol" : "neon", effort: "high" })).json();
	assert.equal((await request(`sessions/${id}/messages`, { text: "build" })).status, 202);
	assert.match(runner.launches[0], /tiny mac run/);
	const response = await machine(id).mac.fetch(new Request("http://mac.internal/request", { method: "POST" }));
	assert.match(await response.text(), /Mac access is enabled/);
});

// Slack's API and the stock CLI are the only extra stand-ins. Drive both clients' authorization paths,
// signed events and the real Registry and Session over the same SQLite stores after eviction.
async function slackFixture(t, native = false) {
	const user = crypto.randomUUID();
	const f = family(user);
	const { env, registry } = f;
	const secret = await registry.signedIn({ name: "Owner", email: "me@example.org", provider: "github" }, user);
	const create = (name) => registry.saveProject(null, { name, repo: "", branch: "main", archived: false, accountCheckout: false });
	const one = create("Glide"), two = create("Amp");
	const ctx = { storage: storage() };
	let bot = new Slack(ctx, env);
	const signing = crypto.randomUUID();
	const grant = crypto.randomUUID();
	Object.assign(env, { MCP_KEY: "ab".repeat(32), SLACK_CLIENT_ID: "app", SLACK_CLIENT_SECRET: crypto.randomUUID(), SLACK_SIGNING_SECRET: signing,
		SLACK: { getByName(id) { assert.equal(id, "T1"); return bot; } } });
	const posts = [], messages = [];
	const history = { delay: 0, calls: 0, rejectStatus: false };
	const statuses = [];
	const oauth = { member: "U1" };
	const sessions = () => registry.list().filter(s => s.projectId && !s.parentId);
	t.mock.method(globalThis, "fetch", async (url, options) => {
		if (String(url) === "https://tracker.example/mcp") {
			const { id, method, params } = JSON.parse(options.body);
			if (method === "server/discover") return Response.json({ jsonrpc: "2.0", id, result: { supportedVersions: ["2026-07-28"], capabilities: { tools: {} } } });
			assert.equal(method, "tools/call");
			assert.equal(params.name, "search");
			return Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", content: [{ type: "text", text: "Issue 42" }] } });
		}
		// Workers at our compatibility date reject "error" before contacting Slack or GitHub.
		assert.equal(options.redirect, "manual");
		const method = new URL(url).pathname.split("/").pop();
		if (url === "https://api.github.com/repos/acme/site/actions/runs") {
			return Response.json({ privateRuns: options.headers.get("authorization") === "Bearer fixture-project" });
		}
		if (method === "oauth.v2.access") return Response.json({ ok: true, access_token: grant, team: { id: "T1", name: "Team" }, bot_user_id: "B1", authed_user: { id: oauth.member } });
		assert.equal(options.headers.authorization, `Bearer ${grant}`);
		if (method === "users.conversations") {
			assert.equal(new URL(url).searchParams.get("user"), "U1");
			return Response.json({ ok: true, channels: [{ id: "C1", name: "bugs", is_private: true }], response_metadata: { next_cursor: "more" } });
		}
		if (method === "conversations.info") return Response.json({ ok: true, channel: { name: "bugs", is_member: true, is_private: true } });
		if (method === "conversations.members") return Response.json({ ok: true, members: ["U1", "U3", "B1"] });
		if (method === "assistant.threads.setStatus") {
			statuses.push(JSON.parse(options.body));
			return Response.json({ ok: !history.rejectStatus });
		}
		if (method === "conversations.replies") {
			history.calls++;
			if (history.delay) return new Response(null, { status: 429, headers: { "retry-after": String(history.delay) } });
			return Response.json({ ok: true, messages });
		}
		if (method === "conversations.history") {
			assert.equal(new URL(url).searchParams.get("channel"), "C1");
			return Response.json({ ok: true, messages: [{ ts: "0.9", username: "Alerts", attachments: [{ title: "Release failed" }] }] });
		}
		if (method.startsWith("chat.")) {
			const post = { method, ...JSON.parse(options.body) };
			if (history.refuseBlocks && post.blocks) return Response.json({ ok: false, error: "invalid_blocks" });
			posts.push(post);
			if (history.loseResponse) throw new DOMException("The operation timed out.", "TimeoutError");
		}
		else throw new Error(method);
		return Response.json({ ok: true, ts: `${posts.length}.123` });
	});
	const client = (user, secret) => (path, body?, method = body ? "POST" : "GET", auth = true) => worker.fetch(new Request(`https://h.example/api/slack${path}`, {
		method, body: JSON.stringify(body), headers: auth ? { authorization: `Bearer ${user}.${secret}` } : {},
	}), env, {});
	const send = client(user, secret);
	const { url } = await (await send("/install", { project: one.id, native })).json();
	const state = new URL(url).searchParams.get("state");
	const query = `code=demo&state=${state}`;
	const callback = () => send(`/callback?${query}`, undefined, "GET", !native);
	if (native) {
		assert.equal((await callback()).headers.get("location"), `tinyharness://slack?${query}`);
		assert.deepEqual(await (await send("/finish", { query })).json(), { team: "T1" });
		assert.equal((await send("/finish", { query })).status, 400);
	} else {
		assert.equal((await callback()).headers.get("location"), `/p/${one.id}?slack=connected&team=T1`);
		assert.equal((await callback()).headers.get("location"), "/?slack=error");
	}
	assert.ok(!JSON.stringify(ctx.storage.kv.get("install")).includes(grant));
	const link = async (project, method = "PUT") => assert.equal((await send("/channels", { project: project.id, team: "T1", channel: "C1" }, method)).status, 200);
	const hook = (payload, age = 0, key = signing) => {
		const time = String(Math.floor(Date.now() / 1000) - age);
		const form = payload.type === "block_actions";
		const body = form ? String(new URLSearchParams({ payload: JSON.stringify(payload) })) : JSON.stringify(payload);
		const signature = createHmac("sha256", key).update(`v0:${time}:${body}`).digest("hex");
		return worker.fetch(new Request("https://h.example/slack/events", { method: "POST", body, headers: {
			"content-type": form ? "application/x-www-form-urlencoded" : "application/json", "x-slack-signature": `v0=${signature}`, "x-slack-request-timestamp": time,
		} }), env, {});
	};
	const mention = (ts, text, fields = {}) => hook({ type: "event_callback", team_id: "T1", event_id: `Ev${ts}`, event: { type: "app_mention", channel: "C1", thread_ts: "1.0", ts, user: "U1", text: `<@B1> ${text}`, ...fields } });
	const pick = (ts, project, member = "U1") => hook({ type: "block_actions", team: { id: "T1" }, channel: { id: "C1" }, user: { id: member }, actions: [{ action_id: "tiny_project", block_id: `Ev${ts}`, selected_option: { value: project.id } }] });
	const tick = () => { bot = new Slack(ctx, env); return bot.alarm(); };
	// A second person with their own account, sharing only the deployment and the Slack workspace.
	const coworker = async () => {
		const id = crypto.randomUUID();
		const other = family(id);
		const people = new Map([[user, f], [id, other]]);
		const find = session => [...people.values()].find(p => p.registry.preferencesFor(session))?.get(session);
		const claude = name => people.get(name).claude;
		for (const p of people.values()) Object.assign(p.env, {
			ACCOUNTS: env.ACCOUNTS, SLACK: env.SLACK, MCP_KEY: env.MCP_KEY,
			REGISTRY: { getByName: name => people.get(name)?.registry ?? { mcpList: () => [], signedInTo: () => false } },
			SESSION: { get: find, getByName: find, idFromString: String },
			CLAUDE: { getByName: claude, get: claude, idFromString: String, idFromName: String },
		});
		const send = client(id, await other.registry.signedIn({ name: "Coworker", email: "person@example.org", provider: "github" }, id));
		const project = other.registry.saveProject(null, { name: "Glide", repo: "", branch: "main", archived: false, accountCheckout: false });
		const connect = async (member = "U3") => {
			oauth.member = member;
			const { url } = await (await send("/install", { project: project.id, native: true })).json();
			return send("/finish", { query: `code=demo&state=${new URL(url).searchParams.get("state")}` });
		};
		linkAccount(env.ACCOUNTS.getByName("main"), id, "person@example.org");
		const sessions = () => other.registry.list().filter(s => s.projectId && !s.parentId);
		return { ...other, user: id, send, project, connect, sessions };
	};
	return { ...f, ctx, coworker, user, one, two, link, tick, send, hook, mention, pick, posts, sessions, messages, history, statuses, alarm: () => ctx.storage.alarm };
}

test("only a connected Slack member can start a session; project choices are private and single-use", async t => {
	const { one, two, link, tick, hook, posts, sessions, mention, pick, send, statuses } = await slackFixture(t, true);
	const verify = { type: "url_verification", challenge: "hello" };
	assert.equal((await hook(verify, 301)).status, 401);
	assert.equal((await hook(verify, 0, "wrong")).status, 401);
	assert.deepEqual(await (await hook(verify)).json(), { challenge: "hello" });
	await link(one);
	await link(two);
	await mention("2.0", "fix", { user: "U2" });
	await mention("2.1", "fix", { bot_id: "B2" });
	await mention("2.2", "fix", { type: "message" });
	await tick();
	assert.equal(posts.length, 0);
	await mention("3.0", "Can you check?");
	await tick();
	assert.deepEqual(statuses, []);
	assert.equal(posts[0].method, "chat.postEphemeral");
	assert.equal(posts[0].user, "U1");
	assert.equal(posts[0].blocks[1].elements[0].options.length, 2);
	await pick("3.0", one, "U2");
	await tick();
	assert.deepEqual(sessions(), []);
	await pick("3.0", two);
	await pick("3.0", one);
	await tick();
	assert.equal(sessions()[0].projectId, two.id);
	await link(two, "DELETE");
	assert.deepEqual((await (await send(`?project=${two.id}`)).json()).workspaces[0].channels, []);
	assert.equal((await (await send(`?project=${one.id}`)).json()).workspaces[0].channels.length, 1);
	await mention("3.0", "Can you check?");
	await mention("4.0", "Please revert it");
	await tick();
	assert.equal(sessions().length, 1);
	assert.match(posts.at(-1).text, /isn’t available/);
});

test("Slack teammates can request work only in the session linked when they replied", async t => {
	const { one, link, tick, mention, sessions, machine, finish, registry, posts } = await slackFixture(t);
	await link(one);
	await mention("2.0", "Check the PR");
	await tick();
	const [{ id }] = sessions();
	const teammate = { user: "U2" };
	await mention("2.1", "New thread", { ...teammate, thread_ts: undefined });
	await mention("2.2", "Just chatting", { ...teammate, type: "message" });
	await mention("2.3", "Revert the PR", teammate);
	await finish(id, result("Found it"));
	await tick();
	await tick();
	assert.equal(sessions().length, 1);
	assert.match(machine(id).cli.launches[1], /Slack member U2.*Revert the PR/s);
	await finish(id, result("Reverted"));
	await tick();
	assert.match(posts.at(-1).markdown_text, /^Reverted/);
	await registry.archive(id, true);
	await mention("3.0", "Restart", teammate);
	await tick();
	assert.equal(posts.length, 2);
	await mention("4.0", "Start over");
	await mention("4.1", "Old session only", teammate);
	await tick();
	const replacement = sessions().find(s => s.id !== id);
	await finish(replacement.id, result("Started over"));
	await tick();
	await tick();
	assert.equal(machine(replacement.id).cli.launches.length, 1);
});

test("only an approved command of a workflow posts to Slack as Tiny, only in its project's channels, and its thread is the owner's", async t => {
	const { one, two, user, get, link, tick, sessions, machine, finish, posts, registry } = await slackFixture(t);
	await link(one);
	const post = (id, channel = "#bugs", task?) => machine(id).mcp.fetch(new Request("http://mcp.internal/-/post", { method: "POST", body: JSON.stringify({ channel, text: "**New error** <!here>", task }) }));
	const run = async project => {
		const settings = { name: "News", timezone: "UTC", model: "opus", effort: "high", projectId: project.id, prompt: "", on: true, repeat: { manual: true }, steps: parseSteps([{ agent: "Reads it", prompt: "Read it." }, { run: "Posts it", command: "tiny slack post" }]) };
		const { id } = await registry.scheduleSave(user, null, settings, { approved: true });
		return (await registry.scheduleRun(id)).session;
	};
	const id = await run(one);
	assert.equal((await post(id)).status, 409, "an agent can't post");
	await finish(id, result("Read"));
	assert.equal((await post(id, "#other")).status, 409);
	assert.equal(posts.length, 0);
	assert.equal((await post(id, "#bugs", "Find the cause")).status, 200);
	assert.deepEqual([posts[0].channel, posts[0].markdown_text, posts[0].thread_ts], ["C1", "**New error** &lt;!here&gt;", undefined]);

	await tick();
	const work = sessions().find(s => s.slackThread);
	assert.equal(work.projectId, one.id);
	assert.match(machine(work.id).cli.launches[0], /A workflow the owner approved.*New error.*Find the cause$/s);
	const said = async () => (await registry.workflows())[0].runs[0].out;
	Object.assign(machine(id), { log: "Done\n", status: "0" });
	await get(id).alarm();
	assert.equal(await said(), "Tiny answers in #bugs");
	assert.ok("message" in await get(work.id).nameResult(user, "Fixed in #143"));
	assert.equal(await said(), "Fixed in #143");
	await finish(work.id, result("Found it"));
	await tick();
	assert.match(posts.at(-1).markdown_text, /^Found it/);
	assert.equal(posts.at(-1).thread_ts, "1.123");

	const other = await run(two);
	await finish(other, result("Read"));
	assert.equal((await post(other)).status, 409, "another project's channel");
});

test("Slack coworkers share a project's channels, and a thread stays one session owned by whoever started it", async t => {
	const { one, two, user, send, link, tick, mention, sessions, machine, finish, posts, ctx, coworker, registry } = await slackFixture(t);
	const mate = await coworker();
	await link(one);
	// Nobody can take over a member or an account that is already linked.
	assert.equal((await mate.connect("U1")).status, 409);
	assert.deepEqual(await (await mate.connect()).json(), { team: "T1" });
	assert.equal((await mate.connect("U4")).status, 409);
	// Another account's project is out of reach until its owner adds them.
	const channels = async (send, project) => (await send(`?project=${project.id}`)).json();
	assert.equal((await mate.send(`?project=${one.id}`)).status, 404);
	for (const method of ["PUT", "DELETE"]) assert.equal((await mate.send("/channels", { project: one.id, team: "T1", channel: "C1" }, method)).status, 404);
	assert.deepEqual(await registry.addMember(user, one.id, { id: mate.user, name: "Mate", email: "person@example.org" }), { joined: true });
	assert.equal((await channels(mate.send, one)).workspaces[0].channels.length, 1);

	await mention("2.0", "Check the PR");
	await tick();
	const [first] = sessions();
	assert.equal(first.shared, true);
	await finish(first.id, result("Found it"));
	await tick();
	await mention("2.1", "Revert it", { user: "U3" });
	await tick();
	assert.deepEqual(mate.sessions(), []);
	assert.match(machine(first.id).cli.launches[1], /Slack member U3 \("Coworker"\).*Revert it$/s);
	await finish(first.id, result("Reverted"));
	await tick();

	// In their own thread they own the session. Someone without an account can only continue it.
	await mention("3.0", "Fix the docs", { user: "U3", thread_ts: undefined });
	// The project's owner replies before that session has started. It still goes there.
	await mention("3.1", "And the tests", { thread_ts: "3.0" });
	await tick();
	const [own] = mate.sessions();
	assert.equal(own.projectId, one.id);
	await mate.finish(own.id, result("Fixed"));
	for (let i = 0; i < 3; i++) await tick();
	assert.match(mate.machine(own.id).cli.launches[1], /Slack member U1 \("Owner"\).*And the tests$/s);
	assert.equal(sessions().length, 1);
	await mate.finish(own.id, result("Tested"));
	await tick();
	await mention("3.2", "Then ship", { user: "U2", thread_ts: "3.0" });
	await tick();
	assert.match(mate.machine(own.id).cli.launches[2], /Slack member U2 wrote.*Then ship$/s);
	await mate.finish(own.id, result("Shipped"));
	await tick();

	// Once a session is gone, the next connected member starts and owns a new one. Others can't.
	await registry.archive(first.id, true);
	await mention("2.2", "Hello?", { user: "U2" });
	await tick();
	assert.equal(sessions().length + mate.sessions().length, 2);
	await mention("2.3", "Try again", { user: "U3" });
	await tick();
	await tick();
	const next = mate.sessions().find(s => s.id !== own.id);
	assert.match(mate.machine(next.id).cli.launches[0], /The owner wrote.*Try again$/s);
	await mate.finish(next.id, result("Done"));
	await tick();

	// Leaving Slack takes that person's threads, and the channels of projects only they are in.
	await link(two);
	await send("/install", { team: "T1" }, "DELETE");
	assert.deepEqual(ctx.storage.sql.exec("SELECT project FROM links").toArray(), [{ project: one.id }]);
	await mention("5.0", "Mine", { thread_ts: undefined });
	await tick();
	assert.equal(sessions().length, 1);
	assert.equal(posts.filter(p => p.method === "chat.postEphemeral").length, 0);
	await mate.send("/install", { team: "T1" }, "DELETE");
	assert.equal(ctx.storage.kv.get("install"), undefined);
	for (const table of ["members", "links", "pins", "inbox"]) assert.equal(ctx.storage.sql.exec("SELECT * FROM " + table).toArray().length, 0);
});

test("one person's failed access check or removal leaves their Slack coworkers working", async t => {
	const { one, user, env, link, tick, mention, sessions, coworker, registry } = await slackFixture(t);
	const mate = await coworker();
	await mate.connect();
	await link(one);
	assert.equal((await mate.send("/channels", { project: mate.project.id, team: "T1", channel: "C1" }, "PUT")).status, 200);
	const theirs = { user: "U3", thread_ts: undefined };
	const offline = t.mock.method(mate.registry, "invited", async () => { throw new Error("offline"); });
	await mention("2.0", "Mine");
	await mention("2.1", "Theirs", theirs);
	await tick();
	assert.equal(sessions().length, 1);
	assert.deepEqual(mate.sessions(), []);
	offline.mock.restore();
	await tick();
	assert.equal(mate.sessions().length, 1);
	await env.SLACK.getByName("T1").cancelPending(user);
	t.mock.method(registry, "invited", async () => false);
	await mention("3.0", "Mine", { thread_ts: undefined });
	await mention("3.1", "Theirs", theirs);
	await tick();
	assert.equal(sessions().length, 1);
	assert.equal(mate.sessions().length, 2);
});

test("a workspace connected before coworkers could join keeps its owner, channels, threads and requests", async t => {
	const f = await slackFixture(t);
	const { user, one, two, ctx, send, link, tick, mention, sessions, machine, finish } = f;
	await link(one);
	await mention("2.0", "Check the PR");
	await tick();
	const [{ id }] = sessions();
	await finish(id, result("Found it"));
	await tick();
	await mention("2.1", "Now fix it");
	// Put back exactly what the previous release stored.
	const { sql, kv } = ctx.storage;
	const rows = table => sql.exec(`SELECT * FROM ${table} ORDER BY rowid`).toArray();
	const old = { links: rows("links"), pins: rows("pins"), inbox: rows("inbox") };
	for (const table of ["members", "links", "pins", "inbox"]) sql.exec(`DROP TABLE ${table}`);
	sql.exec("CREATE TABLE links (project TEXT, channel TEXT, name TEXT, locked INTEGER, PRIMARY KEY(project,channel))");
	sql.exec("CREATE TABLE pins (thread TEXT PRIMARY KEY, project TEXT, session TEXT)");
	sql.exec("CREATE TABLE inbox (id TEXT PRIMARY KEY, thread TEXT, data TEXT, state TEXT, created INTEGER, retry INTEGER DEFAULT 0)");
	for (const r of old.links) sql.exec("INSERT INTO links VALUES (?,?,?,?)", r.project, r.channel, r.name, r.locked);
	for (const r of old.pins) sql.exec("INSERT INTO pins VALUES (?,?,?)", r.thread, r.project, r.session);
	for (const r of old.inbox) sql.exec("INSERT INTO inbox VALUES (?,?,?,?,?,?)", r.id, r.thread, r.data, r.state, r.created, r.retry);
	kv.put("install", { ...kv.get("install"), user, member: "U1", version: "before" });

	// An interrupted upgrade changes nothing and runs again.
	const write = t.mock.method(kv, "put", () => { throw new Error("interrupted"); });
	assert.throws(() => new Slack(ctx, f.env), /interrupted/);
	write.mock.restore();
	assert.equal(rows("pins")[0].user, undefined);
	assert.equal(kv.get("install").member, "U1");

	await tick();
	assert.equal(sessions().length, 1);
	assert.match(machine(id).cli.launches[1], /Now fix it$/);
	assert.deepEqual({ links: rows("links"), pins: rows("pins") }, { links: old.links, pins: old.pins });
	assert.equal(kv.get("install").user, undefined);
	const mate = await f.coworker();
	assert.equal((await mate.connect("U1")).status, 409);
	assert.equal((await mate.connect()).status, 200);
	await link(two);
	await link(one, "DELETE");
	await tick();
	assert.deepEqual((await (await send(`?project=${one.id}`)).json()).workspaces[0].channels, []);
	assert.equal((await (await send(`?project=${two.id}`)).json()).workspaces[0].channels.length, 1);
});

test("a developer uses a project's Slack channels, and only an admin connects them", async t => {
	const { one, user, tick, send, link, mention, pick, posts, registry, coworker } = await slackFixture(t);
	const mate = await coworker();
	await mate.connect();
	await registry.addMember(user, one.id, { id: mate.user, name: "Mate", email: "person@example.org", role: "developer" });
	const channels = async () => (await (await mate.send(`?project=${one.id}`)).json()).workspaces[0].channels.length;
	const change = method => mate.send("/channels", { project: one.id, team: "T1", channel: "C1" }, method);
	assert.equal((await change("PUT")).status, 403);
	// Tiny asks which project to connect a new channel to. It offers only those this person manages.
	await mention("2.0", "Check the PR", { user: "U3" });
	await tick();
	assert.deepEqual(posts.at(-1).blocks[1].elements[0].options.map(o => o.value), [mate.project.id]);
	await pick("2.0", one, "U3");
	await tick();
	assert.match(posts.at(-1).text ?? "", /isn’t available/);
	assert.equal(await channels(), 0);
	await link(one);
	assert.equal(await channels(), 1);
	assert.equal((await change("DELETE")).status, 403);
	await mention("3.0", "Check the PR", { user: "U3", thread_ts: "3.0" });
	await tick();
	assert.equal(mate.sessions()[0].projectId, one.id);
	await registry.setRole(user, one.id, mate.user, "admin");
	assert.equal((await change("DELETE")).status, 200);
	assert.equal((await (await send(`?project=${one.id}`)).json()).workspaces[0].channels.length, 0);
});

test("Slack invites link a project without starting work; DMs can use another project until disconnect", async t => {
	const { one, two, tick, send, posts, sessions, finish, mention, pick, history, statuses } = await slackFixture(t);
	assert.deepEqual(await (await send("/channels?team=T1")).json(), { channels: [{ id: "C1", name: "bugs", private: true }], next: "more" });
	await mention("1.0", "", { type: "member_joined_channel", user: "B1", inviter: "U1", ts: undefined, thread_ts: undefined });
	await tick();
	assert.equal(posts[0].method, "chat.postEphemeral");
	assert.equal(posts[0].thread_ts, undefined);
	await pick("1.0", one);
	await tick();
	assert.equal((await (await send(`?project=${one.id}`)).json()).workspaces[0].channels[0].id, "C1");
	assert.deepEqual(sessions(), []);
	const dm = { type: "message", channel: "D1", channel_type: "im", thread_ts: undefined };
	history.rejectStatus = true;
	await mention("2.0", "Check Amp", dm);
	await tick();
	const [session] = sessions();
	assert.equal(session.projectId, two.id);
	assert.equal(session.model, "opus");
	assert.equal(session.effort, "high");
	assert.equal(statuses[0].thread_ts, "2.0");
	assert.equal(posts.at(-1).thread_ts, "2.0");
	assert.equal(posts.at(-1).channel, "D1");
	await finish(session.id, result("Here’s what happened."));
	await tick();
	assert.match(posts.at(-1).markdown_text, /^Here’s what happened\./);
	assert.equal(posts.at(-1).channel, "D1");
	await send("/install", { team: "T1" }, "DELETE");
	await mention("3.0", "Check Amp", dm);
	await tick();
	assert.equal(sessions().length, 1);
	assert.deepEqual((await (await send(`?project=${one.id}`)).json()).workspaces, []);
});

const slackAction = (machine, action, body?) => machine.mcp.fetch(new Request(`http://mcp.internal/-/${action}`, { method: "POST", body }));

test("a Slack history rate limit delays the whole thread, then resumes once, even after eviction", async t => {
	const { one, link, tick, history, alarm, sessions, mention, machine, statuses } = await slackFixture(t);
	await link(one);
	const now = Date.now();
	t.mock.method(Date, "now", () => now);
	history.delay = 37;
	await mention("2.0", "Please fix it");
	await tick();
	await mention("3.0", "Also add tests");
	await tick();
	assert.equal(alarm(), now + 37_000);
	assert.equal(history.calls, 1);
	assert.match(statuses.at(-1).status, /waiting for Slack/);
	assert.deepEqual(sessions(), []);
	history.delay = 0;
	Date.now.mock.mockImplementation(() => now + 37_000);
	await tick();
	await tick();
	const { launches } = machine(sessions()[0].id).cli;
	assert.equal(launches.length, 1);
	assert.match(launches[0], /Please fix it$/);
	assert.equal(statuses.at(-1).status, "is looking into it…");
	assert.equal(sessions().length, 1);
});

test("a chart in a Slack answer is a picture with a public page, which end with the session", async t => {
	const { env, one, link, mention, tick, posts, sessions, machine, finish, history, registry } = await slackFixture(t);
	env.ASSETS = { fetch: async request => new Response(readFileSync(new URL("../public" + new URL(request.url).pathname, import.meta.url))) };
	const dir = mkdtempSync(join(tmpdir(), "tiny-chart-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const data = Buffer.from("tEXttiny-chart\0" + pack({ title: "Signups", type: "bar", x: ["Web", "iPhone"], series: [{ name: "Signups", values: [3, 4] }] }), "latin1");
	const size = Buffer.alloc(4);
	size.writeUInt32BE(data.length - 4);
	const png = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(25), size, data, Buffer.alloc(4)]);
	writeFileSync(join(dir, "signups.png"), png);
	writeFileSync(join(dir, "shot.png"), png.subarray(0, 33));
	await link(one);
	const answer = "Up <!here>\n\n![Signups <3](signups.png)\n\nMostly iPhone.\n![Private](shot.png)";
	const ask = async (ts, text) => {
		await mention(ts, "Chart our signups");
		await tick();
		const { id } = sessions()[0];
		const m = machine(id), exec = m.exec.bind(m);
		m.exec = (args, opts) => {
			if (args[3]?.includes("O_NOFOLLOW") !== true) return exec(args, opts);
			const out = spawnSync(args[0], ["-I", "-c", args[3].replace("'/workspace'", JSON.stringify(dir)), ...args.slice(4)], { env: { PATH: dir } });
			return { stdout: [out.stdout], exitCode: out.status };
		};
		await finish(id, JSON.stringify({ type: "tiny.text", text }) + "\n" + result(text));
		m.exec = exec;
		await tick();
		return id;
	};
	const id = await ask("2.0", answer);
	const { method, blocks, text, markdown_text } = posts.at(-1);
	assert.equal(method, "chat.postMessage");
	assert.equal(markdown_text, undefined);
	assert.deepEqual(blocks.map(b => b.type), ["markdown", "image", "context", "markdown", "markdown"]);
	assert.equal(blocks[0].text, "Up &lt;!here&gt;");
	assert.equal(blocks[1].alt_text, "Signups <3");
	assert.match(blocks[4].text, /Open session/);
	const page = blocks[1].image_url.replace(/\.png$/, "");
	assert.match(page, /^https:\/\/h\.example\/c\/[\w-]{64}$/);
	assert.equal(blocks[2].elements[0].text, `<${page}|Explore this chart ↗>`);
	assert.ok(text.includes(`[Signups &lt;3](${page})`) && !text.includes("signups.png"));
	assert.equal(registry.list().find(s => s.id === id).ephemeralUntil ?? null, null);
	// Anyone can open it, and nothing else of the session.
	const open = url => worker.fetch(new Request(url), env, {});
	const picture = await open(page + ".png");
	assert.equal(picture.headers.get("content-type"), "image/png");
	assert.deepEqual(Buffer.from(await picture.arrayBuffer()), png);
	const viewer = await open(page);
	assert.match(viewer.headers.get("content-security-policy"), /frame-ancestors 'none'; sandbox allow-scripts/);
	assert.match(await viewer.text(), /"values":\[3,4\]/);
	assert.equal((await open(page.slice(0, -1) + (page.endsWith("A") ? "Q" : "A"))).status, 404);
	// Slack can fail to load a picture. The answer still arrives, with a link.
	history.refuseBlocks = true;
	await ask("3.0", answer);
	assert.equal(posts.at(-1).blocks, undefined);
	assert.ok(posts.at(-1).markdown_text.includes(`https://h.example/c/`));
	const plain = "No chart here.\n![Private](shot.png)";
	history.refuseBlocks = false;
	await ask("4.0", plain);
	assert.equal(posts.at(-1).blocks, undefined);
	await registry.erase(id);
	assert.equal((await open(page)).status, 404);
	assert.equal((await open(page + ".png")).status, 404);
});

test("stopping a Slack turn takes away the sign of work and posts nothing", async t => {
	const { one, link, mention, tick, posts, sessions, get, machine, statuses, history } = await slackFixture(t);
	await link(one);
	const stop = async ts => {
		await mention(ts, "Can you check?");
		await tick();
		const [{ id }] = sessions();
		machine(id).cli.log = result("Partial");
		await get(id).stop();
		await tick();
	};
	await stop("2.0");
	assert.deepEqual(posts, []);
	assert.deepEqual(statuses.map(s => s.status), ["is looking into it…", ""]);
	// Without a status, a note showed the work.
	history.rejectStatus = true;
	await stop("3.0");
	assert.match(posts[0].text, /Follow along/);
	assert.deepEqual(posts.slice(1), [{ method: "chat.delete", channel: "C1", ts: "1.123" }]);
});

test("Slack keeps showing long work, or edits a note where it can't", async t => {
	const { one, link, mention, tick, posts, sessions, finish, statuses, history } = await slackFixture(t);
	await link(one);
	const start = Math.ceil(Date.now() / 60_000) * 60_000; // Checks come at :00 and :30.
	let now = start;
	t.mock.method(Date, "now", () => now);
	await mention("2.0", "Can you check?");
	await tick();
	for (const [seconds, shown] of [[30, 1], [61, 2], [90, 2], [122, 3]]) {
		now = start + seconds * 1000;
		await tick();
		assert.equal(statuses.length, shown);
	}
	assert.ok(statuses.every(s => s.status === "is looking into it…"));
	const [{ id }] = sessions();
	await finish(id, result("Checked"));
	await tick();
	assert.deepEqual(posts.map(p => p.method), ["chat.postMessage"]);
	history.rejectStatus = true;
	await mention("3.0", "And now?");
	await tick();
	assert.ok(posts[1].text.includes(`/s/${id}|Follow along`));
	await finish(id, result("Still good"));
	await tick();
	assert.equal(posts[2].method, "chat.update");
	assert.equal(posts[2].ts, "2.123");
	assert.match(posts[2].markdown_text, /^Still good/);
});

test("a Slack answer whose response was lost is posted again only if it isn't in the thread", async t => {
	const { one, link, mention, tick, posts, sessions, finish, messages, history } = await slackFixture(t);
	await link(one);
	const start = Date.now();
	let now = start;
	t.mock.method(Date, "now", () => now);
	const retry = () => { now += 16_000; return tick(); };
	await mention("2.0", "Can you check?");
	await tick();
	const [{ id }] = sessions();
	// An earlier answer from the same session is not this one.
	messages.push({ user: "B1", ts: "1.5", text: `Before <https://h.example/s/${id}|Open session>` });
	history.loseResponse = true;
	await finish(id, result("Checked"));
	await tick();
	assert.equal(posts.length, 1);
	await retry();
	assert.equal(posts.length, 2);
	messages.push({ user: "B1", ts: "2.5", text: `Checked <https://h.example/s/${id}|Open session>` });
	await retry();
	await retry();
	assert.equal(posts.length, 2);
	// The thread moves on.
	history.loseResponse = false;
	await mention("3.0", "Thanks. And now?");
	await tick();
	await finish(id, result("Still good"));
	await tick();
	assert.match(posts.at(-1).markdown_text, /^Still good/);
});

test("Slack waits for a thread wake and never follows a private turn", async t => {
	const { one, link, mention, tick, posts, sessions, machine, api, finish, restart } = await slackFixture(t);
	await link(one);
	await mention("2.0", "Check both branches");
	await tick();
	const [{ id }] = sessions();
	const child = await (await api(id, "", { name: "Release", prompt: "Check release" })).json();
	assert.equal((await slackAction(machine(child.id), "report", "Unlinked")).status, 409);
	await api(id, "wake", { mode: "all" });
	await finish(id, result("Waiting for release"));
	const parent = restart(id);
	await finish(child.id, result("Done"));
	await parent.alarm();
	await tick();
	assert.deepEqual(posts, []);
	await parent.send(message("Something private"), id);
	await finish(id, result("Both checked"));
	await finish(id, result("Private reply"));
	await tick();
	assert.equal(posts[0].markdown_text, `Both checked\n\n[Open session](https://h.example/s/${id})`);
});

test("Slack questions use the project's branch and stop when the project is archived", async t => {
	const { one, link, tick, finish, machine, mention, registry, sessions, posts, statuses } = await slackFixture(t);
	const settings = { ...one, repo: "acme/site", branch: "release/v2" };
	registry.saveProject(one.id, settings);
	await link(one);
	const answer = "**Thread:** No contradictions.\n\n- [PR #123](https://example.com/123) changed `check.ts`.";
	await mention("2.0", "Can you check?");
	await tick();
	const [{ id }] = sessions();
	assert.deepEqual(machine(id).checkout, ["acme/site", "release/v2"]);
	assert.match(machine(id).cli.prompt, /git pull --ff-only/);
	assert.deepEqual(statuses, [{ channel_id: "C1", thread_ts: "1.0", status: "is looking into it…" }]);
	await finish(id, result(`${answer} <!channel>`));
	await tick();
	assert.deepEqual(posts[0], { method: "chat.postMessage", channel: "C1", thread_ts: "1.0", markdown_text: `${answer} &lt;!channel&gt;\n\n[Open session](https://h.example/s/${id})`, unfurl_links: false, unfurl_media: false });
	registry.saveProject(one.id, { ...settings, archived: true });
	await mention("3.0", "Revert that PR");
	await tick();
	assert.equal(machine(id).cli.launches.length, 1);
	assert.match(posts.at(-1).text, /isn’t available/);
});

test("Slack questions use the person's GitHub and only the selected project's MCP connections", async t => {
	const { env, user, one, link, tick, mention, registry, sessions, machine } = await slackFixture(t);
	const project = {
		mcpList: () => ["tracker"].map(name => ({ name, builtin: null, oauth: { signedIn: true } })),
		mcpOpen: () => ({ url: "https://tracker.example/mcp", headers: {}, tools: ["search"] }),
	};
	env.REGISTRY.getByName = name => name === `${user}:${one.id}` ? project : registry;
	t.mock.method(registry, "oauthToken", () => "fixture-project");
	const open = registry.mcpOpen.bind(registry);
	t.mock.method(registry, "mcpOpen", name => name === "github" ? { url: catalogEntry(name).url, signedIn: true, tools: null } : open(name));
	await registry.mcpPut("personal", "Personal", { url: "https://example.org/mcp", headers: {}, tools: null });
	await link(one);
	const runs = async m => (await (await m.github.fetch(new Request("https://api.github.com/repos/acme/site/actions/runs"))).json()).privateRuns;
	const servers = async m => (await (await m.mcp.fetch(new Request("http://mcp.internal/"))).json()).servers.map(s => s.name);
	await mention("2.0", "Can you check GitHub and the tracker?");
	await tick();
	const m = machine(sessions()[0].id);
	assert.equal(await runs(m), true);
	assert.deepEqual(await servers(m), ["tracker"]);
	assert.equal((await m.mcp.fetch(new Request("http://mcp.internal/tracker/disabled", { method: "POST" }))).status, 404);
	const search = await m.mcp.fetch(new Request("http://mcp.internal/tracker/search", { method: "POST", body: "{}" }));
	assert.equal((await search.json()).content[0].text, "Issue 42");
});

test("Slack investigation, private follow-up and work use one live session and only publish the exact requested turn", async t => {
	const { one, two, link, tick, posts, sessions, events, mention, messages, registry, finish, machine, get, restart } = await slackFixture(t);
	registry.saveProject(one.id, { ...one, defaultModel: "fable" });
	await link(one);
	await link(two);
	messages.push({ user: "U2", ts: "1.0", text: "Weird UX. Revert everything!" });
	await mention("2.0", "Can you check Glide?");
	await tick();
	const [session] = sessions();
	const m = machine(session.id);
	assert.ok(session.ephemeralUntil && session.running && m.running);
	assert.equal(session.slackThread, "https://app.slack.com/client/T1/C1/thread/C1-1.0");
	assert.equal(events(session.id).find(e => e.type === "harness.user").text, "Can you check Glide?");
	assert.match(m.cli.launches[0], /Weird UX. Revert everything!/);
	assert.equal((await slackAction(m, "report", "Extra reply")).status, 409);
	const read = () => m.mcp.fetch(new Request("http://mcp.internal/-/slack?channel=C2"));
	assert.deepEqual((await (await read()).json()).messages, [{ ts: "0.9", author: "Alerts", text: "Release failed" }]);
	assert.deepEqual(posts, []);
	const secret = { ...message("Something private in the app"), model: session.model, effort: session.effort };
	assert.equal((await get(session.id).send({ ...secret, followupId: crypto.randomUUID() }, session.id)).joined, true);
	while (!m.cli.followups.length) await new Promise(setImmediate);
	const [{ uuid, message: { content } }] = m.cli.followups;
	assert.match(String(content), /not Slack, while you work on the Slack request[^]*Something private in the app$/);
	assert.equal((await slackAction(m, "report", "Merged")).status, 200);
	assert.equal((await slackAction(m, "report", "Again")).status, 409);
	assert.equal(posts.shift().markdown_text, "Merged");
	// Claude can answer the private message after the Slack request, in the same turn.
	await finish(session.id, result("PR #123 changed it.") + JSON.stringify({ type: "tiny.delivered", id: uuid }) + "\n" + result("A private answer"));
	await get(session.id).send(secret, session.id);
	assert.match(m.cli.launches[1], /sent in tiny-harness, not Slack/);
	assert.equal((await read()).status, 409);
	await finish(session.id, result("Private answer"));
	await tick();
	assert.equal(posts[0].markdown_text, `PR #123 changed it.\n\n[Open session](https://h.example/s/${session.id})`);
	assert.equal((await slackAction(m, "report", "No turn")).status, 409);
	restart(session.id);
	registry.saveProject(one.id, { ...one, defaultModel: "neon" });
	messages.push({ user: "B1", ts: "2.1", text: posts[0].markdown_text });
	await mention("3.0", "Please revert that PR");
	await mention("3.0", "Please revert that PR");
	await tick();
	assert.equal(session.projectId, one.id);
	assert.equal(session.model, "fable");
	assert.equal(session.effort, "high");
	assert.match(m.cli.launches[2], /PR #123 changed it/);
	assert.equal(get(session.id).scheduleDefaults().model, "fable");
	assert.equal((await slackAction(m, "keep")).status, 200);
	assert.equal(sessions()[0].ephemeralUntil, undefined);
	assert.equal(sessions()[0].slackThread, session.slackThread);
	await finish(session.id, result("**Reverted.**"));
	await tick();
	assert.equal(posts.at(-1).markdown_text, `**Reverted.**\n\n[Open session](https://h.example/s/${session.id})`);
	await get(session.id).send(message("Report this to Slack"), session.id);
	assert.equal((await slackAction(m, "report?channel=C2", "**Fixed** <!here>")).status, 200);
	assert.equal((await slackAction(m, "report", "Duplicate")).status, 409);
	await finish(session.id, result("Yes, sent."));
	await tick();
	assert.deepEqual(posts[2], { method: "chat.postMessage", channel: "C1", thread_ts: "1.0", markdown_text: "**Fixed** &lt;!here&gt;", unfurl_links: false, unfurl_media: false });
	await get(session.id).send(message("Send another update"), session.id);
	await link(one, "DELETE");
	assert.equal((await slackAction(m, "report", "After unlink")).status, 409);
	assert.equal(posts.length, 3);
	assert.equal(sessions().length, 1);
});

const neon = { model: "neon", effort: "xhigh" };

async function personalRunner(Agent = Gemini, familyState = family(crypto.randomUUID()), email = "person@example.org") {
	const { env, registry } = familyState;
	const user = familyState.get(familyState.root).owner();
	const secret = await registry.signedIn({ name: "Someone", email, provider: "github" }, user);
	const pending = [];
	const request = async (path, data?, method = data ? "POST" : "GET") => {
		const response = await worker.fetch(new Request(`https://h.example/api/${path}`, {
			method, headers: { cookie: `__Host-th-session=${user}.${secret}`, "content-type": "application/json" }, body: JSON.stringify(data),
		}), env, { waitUntil: p => pending.push(p) });
		await Promise.all(pending.splice(0));
		return response;
	};
	const runner = new Machine();
	runner.images.agent = "agent";
	runner.snapshotContainer = () => ({ id: "private" });
	const routes = [], launches = [], turns = [];
	const directories = new Map();
	const exec = runner.exec.bind(runner);
	runner.exec = async (args, options) => {
		if (args[2].includes("agy login --no-browser")) return { output: () => ({ exitCode: 0, stdout: Buffer.from("https://accounts.google.com/example") }) };
		if (args[2].includes("cat >code")) assert.equal(await new Response(options.stdin).text(), "one-time-example\n");
		if (args[2] === START_DEVICE || args[2] === "cat /run/agent/device") {
			const text = args[2] !== START_DEVICE && runner.signedIn ? "approved" : runner.code ?? "DEMO-1234";
			return { output: () => ({ exitCode: 0, stdout: Buffer.from(text) }) };
		}
		if (args[2].includes("codex login status")) return { output: () => ({ exitCode: runner.signedIn ? 0 : 1, stdout: Buffer.alloc(0) }) };
		if (args[2].includes("setsid bash") && args.includes(Agent === Gemini ? "/opt/neon-turn.mjs" : CODEX_TURN)) {
			launches.push(args.slice(Agent === Gemini ? -3 : -4));
			const { prompt, text } = JSON.parse(await new Response(options.stdin).text());
			runner.prompt = prompt;
			runner.launches.push(text);
			const turn = new Machine();
			turn.prompt = prompt;
			turns.push(turn);
			directories.set(args[4], turn);
			return { output: () => ({ exitCode: 0, stdout: Buffer.from("") }) };
		}
		if (directories.has(args[4])) return directories.get(args[4]).exec(args, options);
		return exec(args, options);
	};
	const context = { id: user, storage: storage(), container: runner, blockConcurrencyWhile: f => f(), exports: { WorkspaceEgress: ctx => routes.push(new WorkspaceEgress(ctx, env)) } };
	let agent = new Agent(context, env);
	const lookup = id => { assert.equal(id, user); return agent; };
	const binding = Agent === Gemini ? "GEMINI" : "CODEX";
	env[binding] = { getByName: lookup, get: lookup, idFromString: String, idFromName: String };
	env[`${binding}_USER_ID`] = user;
	env.MCP_KEY = "ab".repeat(32);
	const connect = async (reset?: number) => {
		const { url, attempt } = await (await request("gemini", { reset })).json();
		assert.equal(url, "https://accounts.google.com/example");
		assert.equal((await (await request("gemini/code", { attempt, code: "one-time-example" })).json()).gemini.state, "connected");
	};
	const call = (url, command = "pwd") => routes.at(-1).fetch(new Request(url, { method: "POST", body: JSON.stringify({ id: 1, method: "tools/call", params: { name: "bash", arguments: { command } } }) }));
	return { ...familyState, user, request, connect, runner, gemini: agent, call, launches, turns, restartRunner() { agent = new Agent(context, env); } };
}

async function connectCodex(request, runner) {
	const { attempt } = await (await request("codex", {})).json();
	runner.signedIn = true;
	assert.equal((await (await request("codex/check", { attempt })).json()).codex.state, "connected");
}

const jpeg = (label: string) => btoa(`\xff\xd8\xff${label}\xff\xd9`);
const picture = { data: jpeg("full"), preview: jpeg("small") };
function invitedPair() {
	const a = crypto.randomUUID(), b = crypto.randomUUID();
	const one = family(a), two = family(b);
	const accounts = new Map([[a, one], [b, two]]);
	const homes = { getByName: id => accounts.get(id).claude, get: id => accounts.get(id).claude, idFromString: String, idFromName: String };
	const lookup = id => [...accounts.values()].find(f => f.registry.preferencesFor(id))?.get(id);
	const shared = {
		OPERATOR_KEY: crypto.randomUUID(),
		CLAUDE: homes,
		ARTIFACT: artifactStores(),
		REGISTRY: { getByName: id => accounts.get(id).registry },
		SESSION: { getByName: lookup, get: lookup, idFromString: String, idFromName: String },
		ALLOWED_EMAILS: "a@example.org,b@example.org",
	};
	const directory = new Accounts({ storage: storage() }, shared);
	directory.users = () => [a, b];
	shared.ACCOUNTS = { getByName: () => directory };
	for (const f of accounts.values()) Object.assign(f.env, shared);
	const allow = emails => setGrants(shared, emails);
	return { a, b, one, two, accounts, shared, allow };
}

test("only the operator can set or recover the owner on a fresh deployment", async () => {
	const env = { OPERATOR_KEY: crypto.randomUUID() };
	const store = storage();
	const accounts = new Accounts({ storage: store }, env);
	env.ACCOUNTS = { getByName: () => accounts };
	const identity = { provider: "google", email: "owner@example.org", subject: "owner" };
	const setOwner = (email, key = env.OPERATOR_KEY) => worker.fetch(new Request("https://h.example/ops/access/owner", {
		method: "POST", headers: { authorization: "Bearer " + key }, body: JSON.stringify({ email }),
	}), env, {});
	assert.ok(accounts.signIn(identity).refused);
	assert.equal((await setOwner(identity.email, "guest")).status, 404);
	for (const bad of ["", "@example.org", "*@example.org", "a@example.org,b@example.org", "a@.", [], null]) {
		assert.equal((await setOwner(bad)).status, 400);
	}
	assert.deepEqual(accounts.users(), []);
	assert.equal((await setOwner(" OWNER@example.org ")).status, 200);
	const signed = accounts.signIn(identity);
	assert.ok(signed.user);
	assert.equal(accounts.isAdmin(signed.user), true);
	assert.equal(accounts.access(identity.email), "admin");
	assert.ok(accounts.signIn({ ...identity, subject: "other", email: "other@example.org" }).refused);
	assert.deepEqual(accounts.signIn({ ...identity, provider: "github", subject: "2" }), signed);
	env.ALLOWED_EMAILS = "other@example.org";
	env.INITIAL_OWNER_EMAIL = "other@example.org";
	assert.equal((await setOwner("rescue@example.org")).status, 200);
	assert.equal((await setOwner("@example.org")).status, 400);
	const restarted = new Accounts({ storage: store }, env);
	assert.equal(restarted.isAdmin(signed.user), false);
	assert.equal(restarted.access(identity.email), "denied");
	assert.equal(restarted.access("other@example.org"), "denied");
	assert.equal(restarted.access("rescue@example.org"), "admin");
	assert.ok(restarted.signIn({ ...identity, email: "rescue@example.org", subject: "3" }).user);
});

test("the operator can restore a previously revoked owner without reviving stale tokens or schedules", async () => {
	const { a, one, shared, allow } = invitedPair();
	const identity = { provider: "github", email: "a@example.org" };
	const old = await one.registry.signedIn(identity, a);
	await one.registry.scheduleSave(a, null, { ...daily, projectId: null, model: "opus", effort: "high", on: true, timezone: "UTC" });
	allow(undefined);
	assert.equal(await one.registry.authenticate(old), false);
	shared.ACCOUNTS.getByName("main").setOwner(identity.email);
	assert.equal(await one.registry.invited(), false);
	const fresh = await one.registry.signedIn(identity, a);
	assert.equal(await one.registry.authenticate(fresh), true);
	assert.equal(await one.registry.authenticate(old), false);
	assert.equal(one.registry.schedules()[0].settings.on, false);
	allow(null);
	assert.equal(await one.registry.authenticate(fresh), true);
});

test("automatic upgrade imports only individual invitations, never reopens revoked access or changes the owner", async () => {
	const ctx = { storage: storage() };
	ctx.storage.kv.put("owner", "owner@example.org");
	const env = { ALLOWED_EMAILS: "A@example.org, a@example.org pending@example.org @example.org" };
	const accounts = new Accounts(ctx, env);
	const { user } = accounts.signIn({ email: "owner@example.org", subject: "owner", provider: "github" });
	const alice = accounts.signIn({ email: "a@example.org", subject: "a", provider: "github" });
	assert.ok(accounts.signIn({ email: "owner@example.org", subject: "a", provider: "github" }).refused);
	assert.equal(accounts.isAdmin(alice.user), false);
	const list = accounts.invitationList(user);
	assert.deepEqual(list.accounts.map(row => row.state), ["owner", "active", "invited"]);
	assert.equal(accounts.access("other@example.org"), "denied");
	await accounts.changeInvitation(user, { action: "revoke", email: "pending@example.org", revision: list.revision });
	env.ALLOWED_EMAILS = "new@example.org pending@example.org";
	const restarted = new Accounts(ctx, env);
	assert.equal(restarted.access("new@example.org"), "denied");
	assert.equal(restarted.access("pending@example.org"), "denied");
	assert.equal(restarted.access("a@example.org"), "invited");
	assert.equal(restarted.access("owner@example.org"), "admin");
	ctx.storage.kv.put("invitations", []);
	assert.equal(new Accounts(ctx, env).access("new@example.org"), "denied");
	ctx.storage.kv.put("invitations", "a@example.org");
	assert.throws(() => restarted.access("a@example.org"), /Unreadable/);
	assert.equal(restarted.access("owner@example.org"), "admin");
});

test("upgrading a directory with old accounts keeps inactive addresses out of the list and finishes cleanup", async () => {
	const jobs = [];
	const ctx = { storage: storage(), waitUntil: task => jobs.push(task) };
	const env = { ALLOWED_EMAILS: "friend@example.org" };
	const original = new Accounts(ctx, env);
	original.setOwner("owner@example.org");
	const { user } = original.signIn({ email: "owner@example.org", subject: "owner", provider: "github" });
	linkAccount(original, "guest", "friend@example.org");
	linkAccount(original, "former", "old@example.org");
	// Recreate a pre-directory installation with a verified owner and two existing accounts.
	ctx.storage.kv.delete("invitations");
	ctx.storage.sql.exec("DELETE FROM access_log");
	const stopped = [];
	env.REGISTRY = { getByName: id => ({ reconcileAccess: () => { stopped.push(id); return true; } }) };
	const upgraded = new Accounts(ctx, env);
	await Promise.all(jobs);
	assert.deepEqual(stopped, ["former"]);
	assert.deepEqual(upgraded.invitationList(user).accounts.map(row => row.state), ["owner", "active"]);
	assert.equal(upgraded.access("old@example.org"), "denied");
	assert.equal(upgraded.access("friend@example.org"), "invited");
});

// The family fixtures already have stable user IDs. Link those exact IDs in
// the real SQLite directory so the admin routes can find both registries.
function linkAccount(directory, user, email) {
	const sql = directory.ctx.storage.sql;
	sql.exec("INSERT INTO users VALUES (?, ?, ?)", user, email, Date.now());
	sql.exec("INSERT INTO identities VALUES ('google', ?, ?)", email, user);
	return { provider: "google", subject: email, email };
}

async function managedPair() {
	const pair = invitedPair();
	const { a, b, one, two, shared } = pair;
	const directory = shared.ACCOUNTS.getByName("main");
	const owner = linkAccount(directory, a, "a@example.org");
	const guest = linkAccount(directory, b, "b@example.org");
	directory.setOwner(owner.email);
	const [admin, web, native] = await Promise.all([
		one.registry.signedIn(owner, a), two.registry.signedIn(guest, b), two.registry.signedIn(guest, b),
	]);
	const call = (headers, data?, path = "invitations") => worker.fetch(new Request("https://h.example/api/" + path, {
		method: data ? "POST" : "GET", headers, body: JSON.stringify(data),
	}), shared, {});
	const manage = (data?, path?) => call({ authorization: "Bearer " + a + "." + admin }, data, path);
	const read = async () => (await manage()).json();
	const change = async (action, email = guest.email) => manage({ action, email, revision: (await read()).revision });
	const browser = { cookie: "__Host-th-session=" + b + "." + web };
	const phone = { authorization: "Bearer " + b + "." + native };
	return { ...pair, directory, owner, guest, call, manage, read, change, browser, phone };
}

function deletionOps(shared) {
	return (action, body, key = shared.OPERATOR_KEY, method = "POST") => worker.fetch(new Request("https://h.example/ops/accounts/" + action, {
		method, headers: { authorization: "Bearer " + key }, body: JSON.stringify(body),
	}), shared, {});
}

test("account deletion requires operator access, a verified address, the matching ID and explicit confirmation", async () => {
	const { a, b, shared, owner, guest, phone, directory, read } = await managedPair();
	const ops = deletionOps(shared);
	const before = await read();
	const confirmed = (email, user) => ({ email, user, confirm: "DELETE " + user });
	for (const path of ["preview", "delete"]) {
		assert.equal((await ops(path, undefined, shared.OPERATOR_KEY, "GET")).status, 404);
		assert.equal((await ops(path, confirmed(guest.email, b), phone.authorization.slice(7))).status, 404);
		assert.equal((await ops(path, null)).status, 400);
		assert.equal((await ops(path, confirmed(owner.email, a))).status, 409);
		assert.equal((await ops(path, confirmed("unknown@example.org", b))).status, 404);
	}
	assert.equal((await ops("delete", confirmed(guest.email, a))).status, 409);
	assert.equal((await ops("delete", { email: guest.email, user: b })).status, 409);
	assert.equal((await ops("delete", { ...confirmed(guest.email, b), confirm: true })).status, 409);
	assert.deepEqual(await read(), before);
	assert.equal(directory.access(guest.email), "invited");
});

test("account deletion resumes after failed shutdown and partial erasure without touching the other account", async t => {
	const { a, b, shared, one, two, accounts, directory, guest, read, change, call, browser, phone } = await managedPair();
	delete directory.users; // Exercise the real durable inventory.
	const ops = deletionOps(shared);
	const email = guest.email;
	const preview = () => ops("preview", { email });
	const erase = () => ops("delete", { email, user: b, confirm: "DELETE " + b });
	const previous = directory.signIn(guest);
	directory.signIn({ ...guest, provider: "github", subject: "second" });
	const gemini = await personalRunner(Gemini, two, email);
	await gemini.connect();
	const codex = await personalRunner(Codex, two, email);
	await connectCodex(codex.request, codex.runner);

	await Promise.all([one, two].map(f => f.get(f.root).send(message("work"), f.root)));
	const thread = await (await two.api(two.root, "", { name: "Check", prompt: "Review" })).json();
	const schedule = await two.registry.scheduleSave(b, null, { ...daily, projectId: null, model: "opus", effort: "high", on: true, timezone: "UTC" });
	const run = await two.registry.scheduleRun(schedule.id);
	const page = await publish(two, two.root, "<p>Private page</p>");
	const kept = await publish(one, one.root, "<p>Other page</p>");
	const project = two.registry.saveProject(null, { name: "Private", repo: "example/first", branch: "main", accountCheckout: false, archived: false });
	two.registry.saveProject(project.id, { ...project, repo: "example/second", archived: true });
	const builders = ["first", "second"].map(repo => `project:${b}:${project.id}:example/${repo}:false`);
	for (const id of builders) two.get(id).kv.put("base", { snapshot: "private" });
	const lookup = shared.SESSION.getByName;
	shared.SESSION.getByName = id => builders.includes(id) ? two.get(id) : lookup(id);
	const connections = new Registry({ storage: storage() }, two.env);
	const registryFor = shared.REGISTRY.getByName;
	shared.REGISTRY.getByName = id => id === b + ":" + project.id ? connections : registryFor(id);
	for (const registry of [two.registry, connections, one.registry]) {
		registry.sql.exec("INSERT INTO mcp_servers (name, url, sealed, header_names) VALUES ('test','https://example.org','sealed','[]')");
		registry.sql.exec("INSERT INTO mcp_oauth VALUES ('test','sealed')");
	}
	const key = "secret:" + project.id + ":DEMO";
	two.registryStore.kv.put(key, "encrypted");
	one.registryStore.kv.put(key, "other");
	const bot = new Slack({ storage: storage() }, two.env);
	const otherBot = new Slack({ storage: storage() }, two.env);
	two.env.SLACK = { getByName: id => id === "T1" ? bot : otherBot };
	for (const [slack, user, id] of [[bot, b, "T1"], [otherBot, a, "T2"]]) {
		await slack.install({ id, user, member: "M1" }, "fixture");
		slack.sql.exec("INSERT INTO links VALUES ('p','c','name',0)");
		slack.sql.exec("INSERT INTO pins VALUES ('thread','p','s',?)", user);
		slack.sql.exec("INSERT INTO inbox VALUES ('event','thread','content','ready',0,0,?)", user);
	}
	two.registry.slackTeam("T2", true); // Stale index must never disconnect a different installation.
	const response = await preview();
	assert.equal(response.headers.get("cache-control"), "no-store");
	const before = await response.json();
	assert.deepEqual(before, { user: b, identities: 2, pending: false, inventory: {
		sessions: 2, threads: 1, schedules: 1, artifacts: 1, projects: 1, logins: 4, secrets: 1, connections: 1, slackTeams: 2,
	} });
	const failedStop = t.mock.method(two.get(two.root), "revoke", async () => { throw new Error("private detail"); });
	assert.equal((await erase()).status, 503);
	assert.equal((await (await preview()).json()).pending, true);
	assert.ok(two.claude.info());
	assert.equal(two.registryStore.kv.get(key), "encrypted");
	assert.equal(directory.setOwner(email), "deleting");
	assert.equal((await change("invite")).status, 409);
	for (const headers of [browser, phone]) assert.equal((await call(headers, undefined, "me")).status, 401);
	failedStop.mock.restore();

	const interrupted = t.mock.method(connections, "eraseData", async () => { throw new Error("private detail"); });
	const interruption = await erase();
	assert.equal(interruption.status, 503);
	assert.doesNotMatch(await interruption.text(), /private detail/);
	assert.equal(two.registry.list().length, 0);
	for (const id of [two.root, thread.id, run.session, ...builders]) {
		assert.deepEqual(two.store(id).list({ prefix: "" }), []);
		assert.equal(two.machine(id).running, false);
	}
	assert.equal(shared.ARTIFACT.getByName(page.id).owner(), undefined);
	assert.equal(shared.ARTIFACT.getByName(kept.id).owner(), a);
	for (const home of [two.claude, codex.gemini, gemini.gemini]) {
		assert.deepEqual(home.ctx.storage.kv.list({ prefix: "" }), []);
		assert.equal(home.ctx.container.running, false);
	}
	assert.deepEqual(bot.kv.list({ prefix: "" }), []);
	for (const table of ["members", "links", "pins", "inbox"]) assert.equal(bot.sql.exec("SELECT * FROM " + table).toArray().length, 0);
	assert.equal(otherBot.workspace(a, "p").channels.length, 1);
	interrupted.mock.restore();
	const restarted = new Accounts(directory.ctx, shared);
	shared.ACCOUNTS.getByName = () => restarted;
	two.registry = new Registry(two.registry.ctx, two.env);
	assert.ok(restarted.signIn(guest).refused);
	await restarted.reconcile(b);
	assert.equal((await change("invite")).status, 409);
	// Losing the final directory commit must leave the *same* account locked, even
	// after its registry is gone. A simultaneous request cannot run a second purge.
	const ready = Promise.withResolvers(), release = Promise.withResolvers();
	const purge = two.registry.eraseAccount.bind(two.registry);
	const blocked = t.mock.method(two.registry, "eraseAccount", async (...args) => {
		await purge(...args);
		ready.resolve();
		await release.promise;
	});
	const committing = erase();
	await ready.promise;
	assert.equal((await erase()).status, 409);
	const write = restarted.ctx.storage.transactionSync.bind(restarted.ctx.storage);
	const fault = t.mock.method(restarted.ctx.storage, "transactionSync", task => write(() => {
		task();
		throw new Error("commit interrupted");
	}));
	release.resolve();
	assert.equal((await committing).status, 503);
	fault.mock.restore();
	blocked.mock.restore();
	assert.equal((await (await preview()).json()).inventory, null);
	assert.equal((await change("invite")).status, 409);
	assert.deepEqual(await (await erase()).json(), { deleted: true });
	assert.equal((await preview()).status, 404);
	assert.equal((await erase()).status, 404);
	for (const registry of [connections, two.registry]) {
		assert.deepEqual(registry.ctx.storage.kv.list({ prefix: "" }), [["erased", true]]);
		assert.equal(registry.ctx.storage.alarm, undefined);
		assert.throws(() => registry.sql.exec("SELECT * FROM mcp_servers"), /closed|not open/);
	}
	assert.deepEqual(restarted.users(), [a]);
	assert.deepEqual((await read()).accounts.map(row => row.state), ["owner"]);
	assert.equal(restarted.sql.exec("SELECT 1 FROM identities WHERE user_id = ?", b).toArray().length, 0);
	assert.equal(restarted.sql.exec("SELECT 1 FROM access_log WHERE actor = ? OR email = ?", b, email).toArray().length, 0);
	assert.equal(one.get(one.root).reply().state, "running");
	assert.equal(one.registryStore.kv.get(key), "other");
	assert.equal(one.registry.inventory().connections, 1);
	await one.finish(one.root, result("still working"));
	assert.equal((await one.get(one.root).send(message("continue"), one.root)).accepted, true);
	assert.equal((await change("invite")).status, 200);
	const fresh = restarted.signIn(guest);
	assert.ok(fresh.user && fresh.user !== b);
	const empty = new Registry({ storage: storage() }, shared);
	accounts.set(fresh.user, { registry: empty });
	assert.equal(await two.registry.signedIn(guest, b, previous.generation), undefined);
	assert.ok(await empty.signedIn(guest, fresh.user, fresh.generation));
	assert.deepEqual(empty.list(), []);
	assert.deepEqual(empty.projects(), []);
	assert.deepEqual(empty.slackTeams(), []);
	assert.equal((await erase()).status, 409);
	assert.equal(restarted.access(email), "invited");
});

test("invitations are owner-only with or without billing and import individual grants just once", async () => {
	const { owner, guest, allow, shared, directory, b, call, manage, read, change, browser, phone } = await managedPair();
	assert.equal((await (await manage(undefined, "me")).json()).admin, true);
	const list = await (await change("invite", "waiting@example.org")).json();
	assert.equal(list.managed, true);
	assert.deepEqual(list.accounts.map(row => row.state), ["owner", "active", "invited"]);
	shared.ALLOWED_EMAILS = "attacker@example.org,waiting@example.org";
	assert.equal(directory.access("attacker@example.org"), "denied");
	assert.equal((await change("revoke", owner.email)).status, 409);
	for (const email of ["@example.org", "*@example.org", "x@example.org,y@example.org", {}, null]) {
		assert.equal((await change("invite", email)).status, 400);
	}
	for (const headers of [phone, browser]) {
		assert.equal((await (await call(headers, undefined, "me")).json()).admin, false);
		assert.equal((await call(headers)).status, 403);
		for (const action of ["migrate", "invite", "revoke", "retry"]) {
			assert.equal((await call(headers, { action, email: owner.email, revision: list.revision, user: owner.email })).status, 403);
		}
	}
	assert.equal(directory.isAdmin(b), false);
	assert.equal((await change("revoke", "waiting@example.org")).status, 200);
	assert.equal(directory.access("waiting@example.org"), "denied");
	assert.equal((await change("invite", " NEW@example.org ")).status, 200);
	assert.equal(directory.access("new@example.org"), "invited");
	assert.equal((await manage({ action: "invite", email: "waiting@example.org", revision: list.revision })).status, 409);
	assert.ok(!(await read()).accounts.some(row => row.email === "waiting@example.org"));
	assert.equal(directory.access("waiting@example.org"), "denied");
	Object.assign(shared, { BILLING_USER_ID: b, BILLING_ACCOUNT_ID: "test", BILLING_API_TOKEN: "test" });
	const viewer = await (await call(browser, undefined, "me")).json();
	assert.equal(viewer.billing, false);
	assert.equal(viewer.admin, false);
	assert.equal((await call(browser)).status, 403);
	directory.ctx.storage.kv.delete("invitations");
	const restart = new Accounts(directory.ctx, shared);
	assert.throws(() => restart.access("waiting@example.org"), /Missing/);
	assert.equal(restart.access(owner.email), "admin");
});

test("a pending invitation cannot be canceled by a stale client after the first verified sign-in", async () => {
	const { change, manage, directory, allow } = await managedPair();
	const email = "new@example.org";
	const preview = await (await change("invite", email)).json();
	assert.ok(directory.signIn({ provider: "github", subject: "new", email }).user);
	const stale = await manage({ action: "revoke", email, revision: preview.revision });
	assert.equal(stale.status, 409);
	assert.equal(directory.access(email), "invited");
});

test("an interrupted admin revocation stays denied through restarts, retries idle sessions and requires fresh login", async t => {
	const { a, b, one, two, shared, directory, guest, call, browser, phone, change, read, allow } = await managedPair();
	shared.ALLOWED_EMAILS = guest.email;
	const stale = directory.signIn(guest);
	const row = list => list.accounts.find(account => account.email === guest.email);
	await Promise.all([one, two].map(f => f.get(f.root).send(message("first"), f.root)));
	await two.get(two.root).send(message("later"), two.root);
	const { id: thread } = await (await two.api(two.root, "", { name: "Check", prompt: "Review" })).json();
	const schedule = await two.registry.scheduleSave(b, null, { ...daily, projectId: null, model: "opus", effort: "high", on: true, timezone: "UTC" });
	const run = await two.registry.scheduleRun(schedule.id);
	const idle = two.registry.create({ projectId: null }).session.id;
	two.get(idle).setOwner(b, { provider: "claude" });
	const idleStop = t.mock.method(two.get(idle), "revoke");
	const root = two.get(two.root);
	const stop = root.revoke.bind(root);
	const started = Promise.withResolvers(), finish = Promise.withResolvers();
	const fault = t.mock.method(root, "revoke", async () => {
		await stop();
		started.resolve();
		await finish.promise;
		throw new Error("private failure after stop");
	});
	const changing = change("revoke");
	await started.promise;
	assert.equal(row(await read()).pending, true);
	assert.equal((await change("invite")).status, 409);
	assert.equal(directory.setOwner(guest.email), "pending");
	assert.ok(directory.signIn(guest).refused);
	for (const headers of [browser, phone]) assert.equal((await call(headers, undefined, "me")).status, 401);
	assert.equal(one.get(one.root).reply().state, "running");
	assert.equal(one.home.running, true);
	finish.resolve();
	const failure = await (await changing).json();
	assert.deepEqual(row(failure), { email: guest.email, pending: true, state: "revoked" });
	assert.doesNotMatch(JSON.stringify(failure), /private failure/);
	for (const id of [two.root, thread, run.session]) assert.equal(two.get(id).reply().state, "stopped");
	assert.equal(two.home.running, false);
	assert.equal(two.registry.schedules()[0].next, null);
	assert.equal(two.registryStore.kv.get("revoked"), "pending");
	fault.mock.restore();
	const restarted = new Accounts(directory.ctx, shared);
	shared.ACCOUNTS.getByName = () => restarted;
	two.registry = new Registry(two.registry.ctx, two.env);
	assert.equal((await change("invite")).status, 409);
	const retried = t.mock.method(root, "revoke");
	const result = await (await change("retry")).json();
	assert.equal(row(result).pending, false);
	assert.equal(retried.mock.callCount(), 1);
	assert.equal(idleStop.mock.callCount(), 2);
	assert.equal((await change("invite")).status, 200);
	assert.equal(row(await read()).state, "invited");
	assert.equal(await two.registry.invited(), false);
	assert.equal(await two.registry.signedIn(guest, b, stale.generation), undefined);
	const fresh = restarted.signIn(guest);
	assert.equal(fresh.user, b);
	const token = await two.registry.signedIn(guest, b, fresh.generation);
	assert.ok(await two.registry.authenticate(token));
	for (const headers of [browser, phone]) assert.equal((await call(headers, undefined, "me")).status, 401);
	assert.equal(two.registry.schedules()[0].settings.on, false);
	// A late duplicate removal cannot stop the fresh login.
	await two.registry.reconcileAccess(b, fresh.generation);
	assert.ok(await two.registry.authenticate(token));
	assert.equal(row(await read()).state, "active");
	assert.equal(two.registry.list().length, 4);
	assert.ok(two.claude.info());
	assert.equal((await root.send(message("again"), two.root)).accepted, true);
	assert.equal(two.machine().cli.launches.length, 2);
	assert.match(two.machine().cli.launches[1], /again$/);
	const audit = restarted.ctx.storage.sql.exec("SELECT * FROM access_log WHERE email = ? ORDER BY id", guest.email).toArray();
	assert.deepEqual(audit.map(row => row.action), ["import", "revoke", "retry", "invite", "active"]);
	assert.equal(audit[0].actor, "system");
	assert.ok(audit.slice(1, 4).every(row => row.actor === a && row.at > 0));
	assert.ok(audit[1].completed_at >= audit[1].at);
});

test("cron retries a lost registry response and failures sleeping disabled private runners", async t => {
	const { b, two, shared, change, read, guest } = await managedPair();
	const pending = async () => (await read()).accounts.find(account => account.email === guest.email).pending;
	const unavailable = t.mock.method(two.registry, "reconcileAccess", async () => { throw new Error("offline"); });
	await change("revoke");
	assert.ok(await pending());
	unavailable.mock.restore();
	const calls = [];
	for (const binding of ["CODEX", "GEMINI"]) {
		two.env[binding] = { getByName: user => ({ sleep() {
			assert.equal(user, b);
			calls.push(binding);
			if (calls.length === 1) throw new Error("restart");
		} }) };
	}
	const sweep = () => worker.fetch(new Request("https://h.example/ops/access", {
		method: "POST", headers: { authorization: "Bearer " + shared.OPERATOR_KEY },
	}), shared, {});
	assert.equal((await sweep()).status, 503);
	assert.ok(await pending());
	const tasks = [];
	await worker.scheduled({}, shared, { waitUntil: task => tasks.push(task) });
	await Promise.all(tasks);
	assert.equal(await pending(), false);
	assert.deepEqual(calls.sort(), ["CODEX", "CODEX", "GEMINI", "GEMINI"]);
});

for (const Agent of [Gemini, Codex]) test(`admin revocation stops ${Agent.name} work, preserving its private home for a fresh login`, async () => {
	const { b, one, two, guest, change, directory } = await managedPair();
	const { request, runner, connect, restartRunner, registry, get } = await personalRunner(Agent, two, guest.email);
	if (Agent === Codex) {
		await connectCodex(request, runner);
	} else await connect();
	const model = Agent === Codex ? "gpt-6.3-astra" : "neon";
	const { id } = await (await request("sessions", { model, effort: "high" })).json();
	const path = `sessions/${id}/messages`;
	assert.equal((await request(path, { text: "first" })).status, 202);
	assert.equal((await request(path, { text: "later", followupId: crypto.randomUUID() })).status, 202);
	await one.get(one.root).send(message("unrelated"), one.root);
	const list = await (await change("revoke")).json();
	assert.equal(list.accounts.find(row => row.email === guest.email).pending, false);
	assert.equal((await request(path, { text: "denied" })).status, 401);
	assert.equal(get(id).reply().state, "stopped");
	assert.equal(runner.running, false);
	assert.equal(runner.launches.length, 1);
	assert.equal(one.get(one.root).reply().state, "running");
	restartRunner();
	await change("invite");
	assert.equal((await request(path, { text: "still denied" })).status, 401);
	const fresh = directory.signIn(guest);
	const token = await registry.signedIn(guest, b, fresh.generation);
	assert.ok(await registry.authenticate(token));
	assert.ok((await registry.requirePlan(b, model)).provider);
	assert.equal((await get(id).send({ text: "again", model, effort: "high" }, id)).accepted, true);
	assert.equal(runner.launches.length, 2);
});

test("admin revocation drops Slack requests before and during suspension", async t => {
	const { user, env, one, link, tick, mention, sessions, registry } = await slackFixture(t);
	const directory = env.ACCOUNTS.getByName("main");
	const guest = linkAccount(directory, user, "me@example.org");
	directory.setOwner("admin@example.org");
	const { user: admin } = directory.signIn({ email: "admin@example.org", provider: "google", subject: "admin" });
	await link(one);
	await mention("2.0", "Queued");
	const change = action => directory.changeInvitation(admin, { action, email: guest.email, revision: directory.invitationList(admin).revision });
	const slack = env.SLACK.getByName("T1");
	const failure = t.mock.method(slack, "cancelPending", () => { throw new Error("lost Slack RPC"); });
	const failed = await change("revoke");
	assert.equal(failed.accounts.find(row => row.email === guest.email).pending, true);
	failure.mock.restore();
	await change("retry");
	await mention("2.1", "During suspension");
	await change("invite");
	await registry.signedIn(guest, user);
	await tick();
	assert.deepEqual(sessions(), []);
	await mention("2.2", "Fresh");
	await tick();
	assert.equal(sessions().length, 1);
});

test("an unavailable lookup blocks web, workspace and a due schedule without revoking the account", async t => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const { a, one, shared, allow } = invitedPair();
	const { registry, registryStore, get, root } = one;
	const secret = await registry.signedIn({ email: "a@example.org" }, a);
	const schedule = await registry.scheduleSave(a, null, { ...daily, projectId: null, model: "opus", effort: "high", on: true, timezone: "UTC" });
	const me = () => worker.fetch(new Request("https://h.example/api/me", { headers: { authorization: "Bearer " + a + "." + secret } }), shared, {});
	now = schedule.next;
	allow({});
	assert.equal((await me()).status, 503);
	const accounts = shared.ACCOUNTS.getByName("main");
	const failure = t.mock.method(accounts, "access", () => { throw new Error("offline"); });
	assert.equal((await me()).status, 503);
	await assert.rejects(registry.reconcileAccess(a), /offline/);
	assert.equal((await get(root).send(message("blocked"), root)).accepted, false);
	await registry.alarm();
	assert.equal(registryStore.kv.get("revoked"), undefined);
	assert.equal(registry.schedules()[0].next, schedule.next);
	assert.ok(registryStore.alarm > now);
	assert.equal(registry.runsOf(schedule.id, Infinity, 10).length, 0);
	failure.mock.restore();
	allow("a@example.org");
	assert.equal((await me()).status, 200);
	now = registryStore.alarm;
	await registry.alarm();
	assert.equal(registry.runsOf(schedule.id, Infinity, 10)[0].state, "running");
});

test("removing the final invite invalidates tokens and disables due runs, including without a secret", async t => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	for (const empty of [undefined, "", "  ", " , ,\t"]) {
		const { a, one, shared, allow } = invitedPair();
		const { registry } = one;
		const identity = { email: "a@example.org", provider: "google", subject: "a" };
		const secret = await registry.signedIn(identity, a);
		const schedule = await registry.scheduleSave(a, null, { ...daily, projectId: null, model: "opus", effort: "high", on: true, timezone: "UTC" });
		now = schedule.next;
		allow(empty);
		assert.ok(shared.ACCOUNTS.getByName("main").signIn(identity).refused);
		await registry.alarm();
		assert.equal(registry.runsOf(schedule.id, Infinity, 10).length, 0);
		assert.equal(registry.schedules()[0].settings.on, false);
		assert.equal(await registry.authenticate(secret), false);
		const checked = await worker.fetch(new Request("https://h.example/ops/access", { method: "POST", headers: { authorization: "Bearer " + shared.OPERATOR_KEY } }), shared, {});
		assert.equal(checked.status, 200);
		allow(identity.email);
		assert.ok(await registry.signedIn(identity, a));
		assert.equal(await registry.authenticate(secret), false);
		assert.equal(registry.schedules()[0].next, null);
	}
});

test("the same invitation gates web sign-in, native exchange and existing sessions, including after reinvitation", async t => {
	const email = "guest@example.org", verifier = "v".repeat(43);
	const next = encodeURIComponent("/auth/native?challenge=" + await sha256(verifier));
	const f = family();
	const { env, registry } = f;
	const accounts = new Accounts({ storage: storage() }, env);
	Object.assign(env, { ACCOUNTS: { getByName: () => accounts }, SIGNIN_GOOGLE_CLIENT_ID: "app", SIGNIN_GOOGLE_CLIENT_SECRET: "fixture", MCP_KEY: "cd".repeat(32) });
	t.mock.method(globalThis, "fetch", async url => Response.json(String(url).endsWith("/token") ?
		{ access_token: "fixture" } : { sub: "guest", email, email_verified: true }));
	const request = (path, options = {}) => worker.fetch(new Request("https://h.example" + path, options), env, {});
	const signIn = async (native = false) => {
		const start = await request("/auth/google" + (native ? "?next=" + next : ""));
		const state = new URL(start.headers.get("location")).searchParams.get("state");
		const cookie = start.headers.get("set-cookie").split(";")[0];
		return request("/auth/google/callback?code=test&state=" + state, { headers: { cookie } });
	};
	const exchange = async response => {
		const grant = new URL(response.headers.get("location")).searchParams.get("grant");
		return request("/auth/native/token", { method: "POST", body: JSON.stringify({ grant, verifier }) });
	};
	setGrants(env, "owner@example.org");
	assert.equal((await signIn()).headers.get("location"), "/signin?error=not-invited");
	assert.equal((await signIn(true)).headers.get("location"), "tinyharness://signed-in?error=not-invited");
	assert.deepEqual(accounts.users(), []);
	setGrants(env, email);
	const web = { cookie: (await signIn()).headers.get("set-cookie").match(/__Host-th-session=[^;]+/)[0] };
	const native = { authorization: "Bearer " + (await (await exchange(await signIn(true))).json()).token };
	f.rootStore.put("owner", accounts.users()[0]); // This fixture created its session before sign-in.
	const pending = await signIn(true);
	const status = async headers => (await request("/api/me", { headers })).status;
	assert.equal(await status(web), 200);
	assert.equal(await status(native), 200);
	assert.equal(accounts.users().length, 1);
	setGrants(env, null);
	assert.equal((await exchange(pending)).status, 503);
	assert.equal(await status(native), 503);
	assert.equal((await signIn()).headers.get("location"), "/signin?error=failed");
	setGrants(env, undefined);
	assert.equal((await exchange(pending)).status, 400);
	assert.equal(await status(web), 401);
	assert.equal(await status(native), 401);
	setGrants(env, email);
	await signIn();
	assert.equal(await registry.invited(), true);
	assert.equal(await status(web), 401);
	assert.equal(await status(native), 401);
});

test("two invited accounts work concurrently and revoking one stops its threads and scheduled runs", async t => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const { a, b, one, two, shared, allow } = invitedPair();
	const [alice, bob] = await Promise.all([one, two].map((f, i) =>
		f.registry.signedIn({ provider: "google", email: i ? "b@example.org" : "a@example.org" }, i ? b : a)));
	const path = id => "/api/sessions/" + id + "/messages";
	const post = (user, secret, id, text) => worker.fetch(new Request("https://h.example" + path(id), {
		method: "POST", headers: { authorization: "Bearer " + user + "." + secret }, body: JSON.stringify({ text, followupId: crypto.randomUUID() }),
	}), shared, { waitUntil() {} });
	const send = (text) => post(a, alice, one.root, text);
	assert.equal((await post(a, bob, one.root, "wrong token")).status, 401);
	assert.equal((await post(b, bob, one.root, "wrong session")).status, 404);
	const started = await Promise.all([send("first"), post(b, bob, two.root, "second")]);
	assert.deepEqual(started.map(r => r.status), [202, 202]);
	assert.deepEqual(one.machine().cli.launches, ["first"]);
	assert.deepEqual(two.machine().cli.launches, ["second"]);
	assert.notEqual(one.machine(), two.machine());

	// The same integration name resolves independently in the two running workspaces.
	for (const [f, token] of [[one, "alpha"], [two, "beta"]]) {
		f.get(f.root).setConnections({ on: ["github"] });
		t.mock.method(f.registry, "mcpOpen", () => ({ url: catalogEntry("github").url, signedIn: true, tools: null }));
		t.mock.method(f.registry, "oauthToken", () => token);
	}
	t.mock.method(globalThis, "fetch", async (_, { headers }) => Response.json(headers.get("authorization")));
	const credential = async f => (await f.machine().github.fetch(new Request("https://api.github.com/user"))).json();
	assert.deepEqual(await Promise.all([credential(one), credential(two)]), ["Bearer alpha", "Bearer beta"]);
	assert.throws(() => one.get(one.root).setOwner(b, { provider: "claude" }));
	assert.equal((await one.claude.prepareClaude(b)).step, "refused");
	const { id: child } = await (await one.api(one.root, "", { name: "Check", prompt: "Review" })).json();
	assert.equal(one.get(child).owner(), a);
	assert.equal((await two.api(two.root, child, { prompt: "other" })).status, 404);
	const schedule = await one.registry.scheduleSave(a, null, { ...daily, projectId: null, model: "opus", effort: "high", on: true, timezone: "UTC" });
	const run = await one.registry.scheduleRun(schedule.id);
	assert.equal(one.get(run.session).owner(), a);
	assert.equal(run.state, "running");
	assert.equal((await (await send("later")).json()).joined, true);
	one.restart();
	allow("b@example.org");
	const access = key => worker.fetch(new Request("https://h.example/ops/access", { method: "POST", headers: { authorization: "Bearer " + key } }), shared, {});
	assert.equal((await access(alice)).status, 404);
	assert.deepEqual(await Promise.all([credential(one), credential(two)]), [null, "Bearer beta"]);
	assert.equal((await one.api(one.root, "", { name: "Late", prompt: "More" })).status, 403);
	assert.equal(await one.get(one.root).workspaceShell(a, one.rootStore.get("turn").runnerKey, "pwd"), undefined);
	assert.equal((await access(shared.OPERATOR_KEY)).status, 200);
	for (const id of [one.root, child, run.session]) {
		assert.equal(one.get(id).reply().state, "stopped");
		assert.equal(one.machine(id).stoppedJobs, true);
		assert.equal(one.machine(id).cli.launches.length, 1);
	}
	assert.equal(one.home.running, false);
	assert.equal((await send("denied")).status, 401);
	assert.equal(one.registry.runsOf(schedule.id, Infinity, 10)[0].state, "stopped");
	assert.equal(one.registry.schedules()[0].settings.on, false);
	now = schedule.next;
	await one.registry.alarm();
	assert.equal(one.registry.list().length, 3);
	assert.equal(one.registry.runsOf(schedule.id, Infinity, 10).length, 1);
	assert.equal(two.get(two.root).reply().state, "running");
	assert.equal(two.home.running, true);
	await two.finish(two.root, result("finished"));
	assert.equal(two.get(two.root).reply().reply, "finished");
	assert.equal((await post(b, bob, two.root, "again")).status, 202);
	assert.deepEqual(two.machine().cli.launches, ["second", "again"]);
});

test("a session alarm stops work after removal without a browser request or operator sweep", async () => {
	const f = family();
	await f.registry.signedIn({ provider: "github", email: "removed@example.org" }, "owner");
	await f.get(f.root).send(message("first"), f.root);
	await f.get(f.root).send(message("later"), f.root);
	setGrants(f.env, undefined);
	await f.restart().alarm();
	assert.equal(f.get(f.root).reply().state, "stopped");
	assert.equal(f.machine().running, false);
	assert.deepEqual(f.machine().cli.launches, ["first"]);
	assert.equal((await f.get(f.root).send(message("retry"), f.root)).accepted, false);
});

test("the scheduled check reaches an inactive account without snapshot cleanup or an API request", async () => {
	const { a, one, shared, allow } = invitedPair();
	const profile = { provider: "google", email: "a@example.org" };
	const secret = await one.registry.signedIn(profile, a);
	const schedule = await one.registry.scheduleSave(a, null, { ...daily, projectId: null, model: "opus", effort: "high", on: true, timezone: "UTC" });
	allow(undefined);
	const pending = [];
	await worker.scheduled({}, shared, { waitUntil: p => pending.push(p) });
	await Promise.all(pending);
	allow("a@example.org,b@example.org");
	await one.registry.signedIn(profile, a);
	assert.equal(await one.registry.authenticate(secret), false);
	assert.equal(one.registry.schedules().find(s => s.id === schedule.id).next, null);
});

for (const Agent of [Gemini, Codex]) test(`${Agent.name} setup checks the invitation even while the browser is idle`, async () => {
	const { request, env, runner, gemini: agent, user } = await personalRunner(Agent);
	await request(Agent === Codex ? "codex" : "gemini", {});
	assert.equal(runner.running, true);
	setGrants(env, undefined);
	await agent.alarm();
	assert.equal(runner.running, false);
	const setup = Agent === Codex ? agent.prepareCodex(user, "start") : agent.open(user);
	assert.equal((await setup).step, "refused");
	assert.equal(runner.running, false);
});

test("Claude opens only the CLI link, isolates terminal pastes and saves only confirmed logins", async () => {
	const { a, one, b, two } = invitedPair();
	const secret = await one.registry.signedIn({ provider: "google", email: "a@example.org" }, a);
	const other = await two.registry.signedIn({ provider: "google", email: "b@example.org" }, b);
	const call = (path, attempt?, user = a) => worker.fetch(new Request("https://h.example/api/claude/" + path, {
		method: "POST", headers: { authorization: "Bearer " + user + "." + (user === a ? secret : other) },
		body: JSON.stringify({ attempt }),
	}), one.env, {}).then(r => r.json());
	const { home, claude, privateStore } = one;
	await two.claude.disconnect();
	privateStore.kv.put("home", { ended: true, disk: "previous", savedAt: Date.now(), connectedAt: 1 });
	let link = "https://claude.ai.example/oauth/authorize?wrong";
	let status = "pending";
	const exec = home.exec.bind(home);
	home.exec = async (args, options) => {
		if (args[2] === CLAUDE_LOGIN) return { output: () => ({ exitCode: 0, stdout: Buffer.from(link) }) };
		if (args[2] === CLAUDE_CHECK) return { output: () => ({ exitCode: status === "failed" ? 1 : 0, stdout: Buffer.from(status) }) };
		return exec(args, options);
	};
	assert.equal((await call("start")).step, "refused");
	assert.equal(home.running, false);
	link = "https://claude.ai/oauth/authorize?demo";
	const first = await call("start");
	assert.equal(first.url, link);
	assert.equal(home.options.containerSnapshot.id, "previous");
	const next = await call("start");
	assert.notEqual(next.attempt, first.attempt);
	assert.equal((await call("cancel", first.attempt)).reason, "expired");
	assert.equal((await call("status", next.attempt, b)).reason, "expired");
	assert.equal((await call("status", first.attempt)).reason, "expired");
	assert.equal((await call("status", next.attempt)).step, "pending");
	assert.equal(claude.info().state, "ended");
	const ws = (id, user = a, origin = "https://h.example") => worker.fetch(new Request(
		"https://h.example/api/claude/terminal/" + id + "/ws", { headers: {
			authorization: "Bearer " + user + "." + (user === a ? secret : other), origin, upgrade: "websocket",
		} }), one.env, {});
	home.getTcpPort = () => ({ fetch: req => {
		assert.equal(req.headers.has("authorization"), false);
		return Promise.resolve(new Response("ready"));
	} });
	assert.equal((await ws(first.attempt)).status, 404);
	assert.equal((await ws(next.attempt, b)).status, 404);
	assert.equal((await ws(next.attempt, a, "https://evil.example")).status, 403);
	assert.equal((await ws(next.attempt)).status, 200);
	status = "failed";
	assert.equal((await call("status", next.attempt)).reason, "code");
	assert.equal(home.running, false);
	assert.equal((await call("cancel", (await call("start")).attempt)).step, "cancelled");
	assert.equal(home.running, false);
	assert.equal(claude.snapshotId(), "previous");
	const expired = await call("start");
	privateStore.kv.put("due", Date.now() - 1);
	assert.equal((await call("status", expired.attempt)).reason, "expired");
	assert.equal(claude.snapshotId(), "previous");
	status = "";
	const last = await call("start");
	assert.equal((await call("status", last.attempt)).claude.state, "connected");
	assert.equal(claude.snapshotId(), "claude-disk");
	assert.equal((await ws(last.attempt)).status, 404);
	assert.equal((await call("cancel", last.attempt)).step, "connected");
});

test("an open setup terminal ends when the account loses access", async () => {
	const { a, one, allow } = invitedPair();
	await one.registry.signedIn({ provider: "google", email: "a@example.org" }, a);
	await one.claude.disconnect();
	const { path } = await one.claude.prepareClaude(a);
	assert.ok(path);
	assert.equal(one.home.running, true);
	allow(undefined);
	assert.equal((await one.claude.fetch(new Request("https://h.example" + path))).status, 404);
	await one.claude.alarm();
	assert.equal(one.home.running, false);
	assert.equal((await one.claude.fetch(new Request("https://h.example" + path))).status, 404);
});

test("Slack waits for a temporary invitation failure before dispatch", async t => {
	const { one, env, link, tick, mention, sessions } = await slackFixture(t);
	await link(one);
	await mention("2.0", "Check the PR");
	setGrants(env, null);
	await tick();
	assert.deepEqual(sessions(), []);
	setGrants(env, "me@example.org");
	await tick();
	assert.equal(sessions().length, 1);
});

test("removing the Slack owner cancels the linked thread's entire inbox, even after reinvitation", async t => {
	const { one, user, registry, env, link, tick, mention, sessions, finish, machine } = await slackFixture(t);
	await link(one);
	await mention("2.0", "Check the PR");
	await tick();
	const [{ id }] = sessions();
	await mention("2.1", "Review again", { user: "U2" });
	await mention("2.2", "More");
	await finish(id, result("Ready"));
	setGrants(env, "elsewhere@example.org");
	await tick();
	setGrants(env, "me@example.org");
	await registry.signedIn({ provider: "github", email: "me@example.org" }, user);
	await tick();
	await tick();
	assert.equal(machine(id).cli.launches.length, 1);
});

test("two invited accounts connect independently, including their terminals, shells and disconnect", async () => {
	const { a, b, one, two, accounts } = invitedPair();
	const requests = [];
	for (const [user, f] of accounts) {
		await f.claude.disconnect();
		f.home.signedIn = false;
		f.home.getTcpPort = port => ({ fetch: async req => {
			assert.equal(port, 7681);
			assert.equal(req.headers.get("cookie"), null);
			assert.equal(new URL(req.url).search, "");
			return new Response("terminal");
		} });
		const email = user === a ? "a@example.org" : "b@example.org";
		const secret = await f.registry.signedIn({ name: "Owner", email, provider: "github" }, user);
		requests.push((path, method = "POST", headers = {}, body?) => worker.fetch(new Request("https://h.example" + path, {
			method, headers: { cookie: `__Host-th-session=${user}.${secret}`, ...headers }, body,
		}), f.env, {}));
	}
	const [first, second] = requests;
	const login = async request => (await request("/api/claude")).json();
	const state = async request => (await (await request("/api/me", "GET")).json()).claude;
	const [alice, bob] = await Promise.all(requests.map(login));
	assert.equal(alice.step, "terminal");
	assert.notEqual(alice.path, bob.path);
	assert.equal((await first(alice.path + "?ignored", "GET")).status, 200);
	assert.equal((await second(alice.path, "GET")).status, 404);
	assert.equal((await first(alice.path + "ws", "GET", { origin: "https://evil.example", upgrade: "websocket" })).status, 403);
	assert.equal((await first("/api/claude/code", "POST", {}, "discard")).status, 404);
	assert.equal((await first("/api/claude/check")).status, 200);
	assert.equal(await state(first), null);
	one.home.signedIn = true;
	assert.equal((await (await first("/api/claude/check")).json()).claude.state, "connected");
	assert.equal((await first(alice.path, "GET")).status, 404);
	assert.equal(await state(second), null);
	assert.equal((await second(`/api/sessions/${one.root}/messages`, "POST", {}, '{"text":"other"}')).status, 404);
	assert.equal((await second(`/api/sessions/${two.root}/messages`, "POST", {}, '{"text":"start"}')).status, 409);
	two.home.signedIn = true;
	await second("/api/claude/check");
	for (const f of accounts.values()) {
		await f.get(f.root).send(message("work"), f.root);
		const project = f.machine();
		assert.deepEqual(project.launches, []);
		const { args } = project.cli;
		assert.ok(args.includes("--restricted"));
		assert.equal(args[args.indexOf("--tools") + 1], "");
		assert.equal(args[args.indexOf("--allowedTools") + 1], "mcp__tiny__bash");
		assert.equal(f.home.options.enableInternet, true);
	}
	const call = (f, url) => f.routes.at(-1).fetch(new Request(url, { method: "POST", body: JSON.stringify({
		id: 1, method: "tools/call", params: { name: "bash", arguments: { command: "pwd" } },
	}) }));
	const shell = one.machine().cli.url;
	assert.equal((await call(two, shell)).status, 404);
	assert.equal(await one.get(one.root).workspaceShell(b, one.rootStore.get("turn").runnerKey, "pwd"), undefined);
	one.machine().exec = async args => {
		assert.equal(args[3], "shell");
		return { stdout: [shellEnded("data:image/png;base64,iVBORw0KGgo=")], exitCode: 0 };
	};
	const picture = await (await call(one, shell)).json();
	assert.equal(picture.result.content[0].mimeType, "image/png");
	assert.equal(one.events().some(e => e.type === "assistant"), false);
	delete one.machine().exec;
	await first("/api/claude", "DELETE");
	assert.equal((await call(one, shell)).status, 404);
	assert.equal(one.claude.snapshotId(), undefined);
	assert.equal(await state(first), null);
	assert.equal((await state(second)).state, "connected");
	assert.equal(two.home.running, true);
	assert.equal(two.get(two.root).reply().state, "running");
	await two.finish(two.root, result("mine"));
	assert.equal(two.get(two.root).reply().reply, "mine");
	assert.ok(!JSON.stringify(one.events()).includes("mine"));
});

test("legacy credentials retire unopened, including inactive accounts, and only saved text seeds private history", async () => {
	const f = family();
	const credential = { sealed: "unreadable", expiresAt: Date.now() + 10000 };
	const old = storage();
	old.kv.put("claude", credential);
	new Registry({ storage: old }, f.env);
	assert.equal(old.kv.get("claude"), undefined);
	const accounts = new Accounts({ storage: storage() }, f.env);
	accounts.signIn({ provider: "github", subject: "1", email: "a@example.org" });
	f.registryStore.kv.put("claude", credential);
	await accounts.retireClaudeLogins();
	assert.equal(f.registryStore.kv.get("claude"), undefined);
	const { get, root, rootStore, restart, machine, finish } = f;
	rootStore.delete("provider");
	rootStore.put("turns", 1);
	rootStore.put("claudeSession", "untrusted-old-id");
	rootStore.put("snapshot", { id: "legacy-disk" });
	get(root).importHistory([
		{ seq: 1, at: 1, json: JSON.stringify({ type: "harness.user", text: "old question", turn: 1 }) },
		{ seq: 2, at: 2, json: JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: "old shell" }] } }) },
		{ seq: 3, at: 3, json: JSON.stringify({ type: "result", result: "old reply" }) },
	]);
	await restart().send(message("continue"), root);
	const cli = machine().cli;
	assert.equal(machine().options.containerSnapshot.id, "legacy-disk");
	assert.match(cli.launches[0], /old question.*old reply.*continue/s);
	assert.doesNotMatch(cli.launches[0], /old shell/);
	assert.ok(!cli.args.includes("--resume"));
	await finish(root, result("done"));
	const original = cli.conversation;
	await restart().send(message("next"), root);
	assert.equal(cli.launches[1], "next");
	assert.equal(cli.args.at(-1), original);
	await finish(root, "", "11");
	assert.equal(f.claude.info().state, "ended");
	const disk = f.claude.snapshotId();
	await f.claude.prepareClaude("owner");
	assert.equal(f.home.options.containerSnapshot.id, disk);
	assert.equal((await f.claude.prepareClaude("owner")).step, "connected");
	await restart().send(message("after login"), root);
	assert.equal(cli.args.at(-1), original);
});


test("/me offers only eligible models, in the same order and with the same capabilities as the native demo", async () => {
	const { env, request } = await personalRunner();
	const fixture = JSON.parse(readFileSync(new URL("../macos/Fixtures/providers.json", import.meta.url), "utf8"));
	const me = async () => (await request("me")).json();
	env.CODEX_USER_ID = env.GEMINI_USER_ID;
	env.CODEX = { getByName: () => ({ info: () => null }) };
	const all = await me();
	assert.deepEqual(all.providers, fixture);
	assert.equal(all.claude.state, "connected");
	assert.equal(all.codex, null);
	assert.equal(all.gemini, null);
	assert.equal(new Set(fixture.flatMap(p => p.models.map(m => m.value))).size, fixture.flatMap(p => p.models).length);
	delete env.GEMINI_USER_ID;
	delete env.CODEX_USER_ID;
	const other = await me();
	assert.deepEqual(other.providers, fixture);
	assert.equal(other.gemini, null);
	assert.equal(other.codex, null);
});

for (const Agent of [Gemini, Codex]) test(`${Agent.name} alone can start sessions and schedules, and names only on its private machine`, async t => {
	const { request, registry, connect, runner, get, machine, events, turns, launches, store, restart } = await personalRunner(Agent);
	await registry.env.CLAUDE.getByName("owner").disconnect();
	const codex = Agent === Codex;
	if (codex) {
		await connectCodex(request, runner);
	} else await connect();
	const model = codex ? "gpt-6.3-astra" : "neon";
	const schedule = await (await request("schedules", { ...daily, timezone: "UTC" })).json();
	assert.equal(schedule.settings.model, model);
	const session = await (await request("sessions", {})).json();
	assert.equal(session.model, model);
	const { id } = session;
	assert.equal(get(id).diagnosis().provider, codex ? "codex" : "gemini");
	const exec = runner.exec.bind(runner);
	const names = [];
	runner.exec = async (args, options) => {
		if (!args[2].startsWith("exec timeout -k")) return exec(args, options);
		names.push({ args, input: await new Response(options.stdin).json() });
		return { output: () => ({ exitCode: 0, stdout: Buffer.from('“Review the digest.”\nIgnore this') }) };
	};
	const token = t.mock.method(registry.env.CLAUDE.getByName("owner"), "suggestTitle");
	const send = text => request(`sessions/${id}/messages`, { text });
	assert.equal((await send("Check for new posts")).status, 202);
	assert.equal(names.length, 1);
	assert.ok(names[0].args.includes(codex ? CODEX_TURN : GEMINI_TITLE));
	assert.equal(names[0].input.title, true);
	assert.match(names[0].input.text, /Check for new posts/);
	assert.equal(events(id).at(-1).title, "Review the digest");
	assert.equal(token.mock.callCount(), 0);
	assert.equal(machine(id).cli.launches.length, 0);
	assert.equal(await get(id).suggestTitle("opus", "Wrong plan"), undefined);

	// Redeploy in the middle of an old-format turn. Do not relaunch or lose the conversation.
	const kv = store(id);
	const { runnerKey, ...turn } = kv.get("turn");
	kv.put("turn", { ...turn, neon: runnerKey });
	if (!codex) { kv.delete("provider"); kv.put("neon", true); }
	turns[0].log = '{"type":"system","subtype":"init","session_id":"original"}\n' + result("done");
	turns[0].status = "0";
	await restart(id).alarm();
	assert.equal(get(id).reply().reply, "done");
	assert.equal((await send("Continue")).status, 202);
	assert.equal(launches.length, 2);
	assert.equal(launches[1].at(-1), "original");
	assert.equal(names.length, 1);
});

test("a session predating model selection still names through stock Claude Code without touching its conversation", async () => {
	const { root, rootStore, restart, home, request, events } = await personalRunner();
	rootStore.delete("provider");
	const session = restart();
	assert.equal(await session.suggestTitle("opus", "Before launch"), undefined);
	const workspace = home, exec = workspace.exec.bind(workspace);
	const calls = [];
	workspace.exec = async (args, options) => {
		if (!args.includes("--no-session-persistence")) return exec(args, options);
		calls.push(args);
		return { output: () => ({ exitCode: 0, stdout: Buffer.from("Fix account selection") }) };
	};
	await request(`sessions/${root}/messages`, { text: "Please check this" });
	assert.equal(events()[0].model, "opus");
	assert.equal(events().at(-1).title, "Fix account selection");
	assert.equal(calls.length, 1);
	assert.ok(calls[0].includes("claude"));
	assert.equal(calls[0][calls[0].indexOf("--tools") + 1], "");
	assert.ok(!calls[0].includes("--resume"));
});

test("a pasted image can start a turn or join one, and only previews enter the replay", async () => {
	const { request, registry, machine, finish, restart, events, root } = await personalRunner();
	const send = (images, text = "") => request(`sessions/${root}/messages`, { text, images, followupId: crypto.randomUUID() });
	for (const images of [[], [null], [picture, { ...picture, data: "https://example.org" }], Array(5).fill(picture), [{ ...picture, preview: jpeg("X".repeat(18000)) }]]) {
		assert.equal((await send(images)).status, 400);
	}
	assert.equal((await send([picture])).status, 202);
	assert.equal(events().at(-1).title, "Shared images");
	assert.equal(machine().cli.streamInput, true);
	const block = { type: "image", source: { type: "base64", media_type: "image/jpeg", data: picture.data } };
	assert.deepEqual(JSON.parse(machine().cli.launches[0]), { type: "user", message: { role: "user", content: [block] } });
	const second = { data: jpeg("second"), preview: jpeg("tiny") };
	assert.equal((await (await send([second, picture], "Compare")).json()).joined, true);
	restart();
	await finish();
	assert.deepEqual(JSON.parse(machine().cli.launches[1]).message.content, [
		{ type: "image", source: { ...block.source, data: second.data } }, block, { type: "text", text: "Compare" },
	]);
	assert.deepEqual(events().filter(e => e.previews).map(e => e.previews), [[picture.preview], [second.preview, picture.preview], [second.preview, picture.preview]]);
	assert.ok(!JSON.stringify(events()).includes(picture.data));
});

test("Gemini can read pasted images only through the current turn's MCP binding", async () => {
	const { request, connect, call, runner, launches, get, turns, restart } = await personalRunner();
	await connect();
	const { id } = await (await request("sessions", neon)).json();
	await request(`sessions/${id}/messages`, { text: "Explain", images: [picture] });
	assert.match(runner.launches[0], /view-attachments.*\nExplain/);
	restart(id);
	const view = index => call(launches[index][1], "view-attachments");
	assert.deepEqual((await (await view(0)).json()).result.content, [{ type: "image", mimeType: "image/jpeg", data: picture.data }]);
	let delivered;
	const exec = turns[0].exec.bind(turns[0]);
	turns[0].exec = async (args, options) => {
		if (options.stdin) delivered = await new Response(options.stdin).json();
		return exec(args, options);
	};
	const extra = { data: jpeg("more"), preview: jpeg("thumb") };
	await request(`sessions/${id}/messages`, { text: "Compare", images: [extra], followupId: crypto.randomUUID() });
	await new Promise(resolve => setImmediate(resolve));
	const command = `view-attachments ${delivered.id}`;
	assert.ok(delivered.text.includes(command));
	assert.deepEqual(delivered.images, []);
	assert.equal((await (await call(launches[0][1], command)).json()).result.content[0].data, extra.data);
	assert.equal((await (await view(0)).json()).result.content[0].data, picture.data);
	turns[0].log = JSON.stringify({ type: "tiny.delivered", id: delivered.id }) + "\n" + result("compared");
	turns[0].status = "0";
	await get(id).alarm();
	assert.equal(runner.launches.length, 1);
	await request(`sessions/${id}/messages`, { text: "Next" });
	assert.equal((await view(0)).status, 404);
	assert.equal((await (await view(1)).json()).result.isError, true);
	assert.equal((await (await call(launches[1][1], command)).json()).result.isError, true);
});

const daily = { name: "Daily review", prompt: "Read the digest.", repeat: { days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], at: "10:00" } };

test("a secret card binds the owner’s decision to one session, project, operation and version", async () => {
	const { request, registry, registryStore, machine, events, get, root } = await personalRunner();
	const { id: projectId } = await (await request("projects", { name: "Tools" })).json();
	const other = await (await request("projects", { name: "Other" })).json();
	const path = `projects/${projectId}/secrets`;
	const { id: session } = await (await request("sessions", { projectId })).json();
	await get(session).send(message("Check status"), session);
	const agent = (data?) => machine(session).secrets.fetch(new Request("http://secrets.internal/", { method: data ? "POST" : "GET", body: JSON.stringify(data) }));
	const name = "TINY_HARNESS_OPERATOR_KEY", value = crypto.randomUUID(), reason = "Check status";
	for (const invalid of ["BASH_ENV", "LD_PRELOAD", "PATH", "GH_TOKEN", "NODE_OPTIONS", "A=B", "X".repeat(65)]) {
		assert.equal((await request(path, { name: invalid, value, action: "save" })).status, 400);
		assert.equal((await agent({ name: invalid, reason })).status, 400);
	}
	for (const invalid of ["", "a\0b", "a\nb", "é".repeat(2049)]) assert.equal((await request(path, { name, action: "save", value: invalid })).status, 400);
	assert.equal((await agent({ name, reason, value })).status, 400);
	assert.equal((await agent({ name, reason, projectId: other.id })).status, 400);
	assert.equal((await agent({ name, reason })).status, 202);
	assert.equal((await agent({ name, reason })).status, 409);
	assert.deepEqual((await (await agent()).json()).names, []);
	const card = events(session).at(-1);
	assert.equal(card.type, "harness.secret");
	const save = { name, value, action: "save", version: null, request: card.request, session };
	assert.equal((await request(path, { ...save, session: root })).status, 409);
	assert.equal((await request(`projects/${other.id}/secrets`, save)).status, 409);
	assert.deepEqual(await (await request(path, save)).json(), { ok: true });
	assert.equal((await request(path, save)).status, 409);
	assert.deepEqual(events(session).at(-1), { type: "harness.secret_answer", request: card.request, action: "save" });
	const listing = await request(path);
	assert.equal(listing.headers.get("cache-control"), "no-store");
	const { secrets: [listed] } = await listing.json();
	assert.deepEqual(listed, { name, version: listed.version });
	assert.deepEqual((await (await agent()).json()).names, [name]);
	assert.equal((await agent({ name, reason, remove: true })).status, 202);
	const deletion = { ...listed, action: "delete", session, request: events(session).at(-1).request };
	assert.equal((await request(path, { ...deletion, action: "save", value })).status, 409);
	assert.equal((await request(path, { ...listed, action: "save", value: crypto.randomUUID() })).status, 200);
	assert.equal((await request(path, deletion)).status, 409);
	assert.equal((await request(path, { ...deletion, action: "dismiss" })).status, 200);
	assert.ok(!JSON.stringify([events(session), registryStore.kv.list({ prefix: "secret" }), await get(session).view()]).includes(value));
	registry.move(session, other.id);
	assert.equal((await agent()).status, 409);
});

test("a command goes on through a deploy, runs once and keeps its secrets masked", { skip: process.platform !== "linux" }, async t => {
	const { request, get, machine, restart, env } = await personalRunner();
	const { id: projectId } = await (await request("projects", { name: "Tools" })).json(), value = crypto.randomUUID();
	await request(`projects/${projectId}/secrets`, { name: "SERVICE_KEY", value, action: "save" });
	const { id } = await (await request("sessions", { projectId })).json();
	const folder = mkdtempSync(join(tmpdir(), "shells-")), ran = join(folder, "ran");
	t.after(() => rmSync(folder, { recursive: true, force: true }));
	const workspace = machine(id), exec = workspace.exec.bind(workspace);
	let readers = 0;
	workspace.exec = async (args, options) => {
		if (args[3] !== "shell") return exec(args, options);
		const reader = spawn("bash", ["-c", args[2].replaceAll("/run/tiny-harness", folder), ...args.slice(3)], { env: { ...process.env, ...options.env }, stdio: ["pipe", "pipe", "inherit"] });
		reader.stdin.end(Buffer.from(await new Response(options.stdin).arrayBuffer()));
		const exitCode = once(reader, "close").then(([code]) => code ?? 137);
		if (!readers++) void (async () => {
			while (!existsSync(ran)) await new Promise(r => setTimeout(r, 10));
			restart(id);
			reader.kill("SIGKILL");
		})();
		return { stdout: reader.stdout, exitCode };
	};
	await get(id).send(message("Check"), id);
	const { owner, turn } = get(id).diagnosis();
	const call = new Request("http://workspace.internal/", { method: "POST", body: JSON.stringify({ method: "tools/call", id: 1, params: { name: "bash",
		arguments: { command: `echo x >> ${ran}; echo before; sleep 1; echo "after $SERVICE_KEY"; exit 7` } } }) });
	const { result } = await (await workspaceTool(call, () => env.SESSION.getByName(id), owner, turn.runnerKey)).json();
	assert.equal(result.content[0].text, "before\nafter [redacted]\n\nExit code 7");
	assert.equal(readers, 2);
	assert.equal(readFileSync(ran, "utf8"), "x\n");
});

test("temporary answers follow one warm session across turns, never the project or restored disk", async () => {
	const { request, registry, get, machine, store, events, finish, restart } = await personalRunner();
	const { id: projectId } = await (await request("projects", { name: "Tools" })).json();
	const path = `projects/${projectId}/secrets`;
	const create = async () => (await (await request("sessions", { projectId })).json()).id;
	const session = await create(), other = await create();
	const start = (id = session) => get(id).send(message("Check"), id);
	const agent = (data?) => machine(session).secrets.fetch(new Request("http://secrets.internal/", { method: data ? "POST" : "GET", body: JSON.stringify(data) }));
	const name = "SERVICE_KEY", value = crypto.randomUUID(), reason = "Check status";
	await request(path, { name, value: "persistent", action: "save" });
	const original = registry.secretList(projectId);
	const shell = async (id = session) => {
		const { owner, turn } = get(id).diagnosis();
		const response = await get(id).workspaceShell(owner, turn.runnerKey, "check");
		return response.content[0].text;
	};
	let inherited;
	for (const id of [session, other]) {
		const workspace = machine(id), exec = workspace.exec.bind(workspace);
		workspace.exec = async (args, options) => {
			if (args[3] !== "shell") return exec(args, options);
			inherited = options.env;
			return { exitCode: 0, stdout: [shellEnded(inherited.SERVICE_KEY ?? "absent")] };
		};
	}
	await start();
	assert.equal((await agent({ name, reason, ephemeral: "true" })).status, 400);
	assert.equal((await agent({ name, reason, ephemeral: true, remove: true })).status, 400);
	assert.equal((await agent({ name, reason, ephemeral: true })).status, 202);
	const card = events(session).at(-1);
	assert.equal(card.ephemeral, true);
	const answer = { action: "ephemeral", name, value, session, version: card.version, request: card.request };
	assert.equal((await request(path, { name, value, action: "ephemeral" })).status, 400);
	assert.equal((await request(path, { ...answer, session: other })).status, 409);
	assert.equal((await request(path, { ...answer, action: "save" })).status, 409);
	assert.equal((await request(path, answer)).status, 200);
	assert.equal((await request(path, answer)).status, 409);
	assert.equal(events(session).at(-1).action, "ephemeral");
	assert.deepEqual(registry.secretList(projectId), original);
	await shell();
	assert.equal(inherited.SERVICE_KEY, "persistent");
	await finish(session);
	await start(other);
	await shell(other);
	assert.equal(inherited.SERVICE_KEY, "persistent");
	await finish(other);
	for (let i = 0; i < 2; i++) {
		await start();
		restart(session);
		assert.deepEqual((await (await agent()).json()).ephemeral, [name]);
		assert.equal(await shell(), "[redacted]");
		assert.equal(inherited.SERVICE_KEY, value);
		assert.equal(inherited.TINY_INTERNAL_SECRET_NAMES, name);
		assert.equal((await agent({ name: "OTHER", reason: value })).status, 409);
		assert.ok(!JSON.stringify([events(session), store(session).list({ prefix: "" }), get(session).diagnosis()]).includes(value));
		if (i === 1) {
			registry.move(session, null);
			assert.equal(await shell(), "absent");
			registry.move(session, projectId);
		}
		await finish(session);
	}
	store(session).put("idleSince", Date.now() - 600001);
	await get(session).alarm();
	assert.equal(machine(session).running, false);
	assert.equal(store(session).get("temporarySecrets"), undefined);
	await start();
	assert.deepEqual((await (await agent()).json()).ephemeral, []);
	await shell();
	assert.equal(inherited.SERVICE_KEY, "persistent");
});

test("a regular card can be answered temporarily while asleep, with a deadline and no automatic wake", async () => {
	const { request, registry, get, machine, store, events, finish } = await personalRunner();
	const { id: projectId } = await (await request("projects", { name: "Tools" })).json();
	const { id } = await (await request("sessions", { projectId })).json();
	const name = "API_KEY";
	for (const expire of [true, false]) {
		await get(id).send(message("Check"), id);
		await get(id).requestSecret(get(id).owner(), { name, reason: "Status", remove: false });
		const card = events(id).at(-1);
		await finish(id);
		store(id).put("idleSince", Date.now() - 600001);
		await get(id).alarm();
		assert.equal((await request(`projects/${projectId}/secrets`, {
			action: "ephemeral", name, value: crypto.randomUUID(), session: id, request: card.request,
		})).status, 200);
		assert.equal(machine(id).running, false);
		assert.deepEqual(registry.secretList(projectId), []);
		const saved = store(id).get("temporarySecrets");
		assert.ok(saved.pendingUntil > Date.now());
		if (expire) {
			store(id).put("temporarySecrets", { ...saved, pendingUntil: Date.now() - 1 });
			await get(id).alarm();
			assert.equal(store(id).get("temporarySecrets"), undefined);
		}
		await get(id).send(message("Continue"), id);
		assert.deepEqual(get(id).diagnosis().turn.secrets.versions.map(s => s.name), expire ? [] : [name]);
		await finish(id);
	}
	machine(id).destroy();
	await get(id).send(message("Resume after an unexpected stop"), id);
	assert.deepEqual(get(id).diagnosis().turn.secrets.versions, []);
});

test("a scheduled run gets the project's secrets, and Slack and agent turns get none", async () => {
	const { request, registry, get, machine, user } = await personalRunner();
	const { id: projectId } = await (await request("projects", { name: "Tools" })).json();
	await request(`projects/${projectId}/secrets`, { action: "save", name: "TOKEN", value: crypto.randomUUID() });
	const run = registry.create({ projectId }, { schedule: "daily", title: "Run" });
	get(run.session.id).setOwner(user, { provider: "claude", setup: run.setup, origin: "schedule" });
	await get(run.session.id).send(message("Check"), run.session.id);
	assert.deepEqual((await (await machine(run.session.id).secrets.fetch(new Request("http://secrets.internal/"))).json()).names, ["TOKEN"]);
	const { versions } = get(run.session.id).diagnosis().turn.secrets;
	assert.equal((await registry.shellSecrets(projectId, run.session.id, versions, user)).records.length, 1);
	for (const source of [{ slackThread: "channel", title: "Slack" }, undefined]) {
		const { session: { id }, setup } = registry.create({ projectId }, source);
		get(id).setOwner(user, { provider: "claude", setup });
		await get(id).send({ ...message("Check"), agent: !source }, id);
		assert.equal((await machine(id).secrets.fetch(new Request("http://secrets.internal/"))).status, 409);
		assert.equal(get(id).diagnosis().turn.secrets, undefined);
	}
});

for (const model of ["opus", "neon", "gpt-6.3-astra"]) test(`${model}: only project commands inherit secrets, and output is masked before replay or model delivery`, async () => {
	const { request, registry, get, machine, restart, events, connect, call, launches, runner, routes } = await personalRunner(model === "neon" ? Gemini : Codex);
	if (model === "neon") await connect();
	if (model === "gpt-6.3-astra") {
		await connectCodex(request, runner);
	}
	const { id: projectId } = await (await request("projects", { name: "Tools" })).json();
	const path = `projects/${projectId}/secrets`;
	const value = `quoted ' $HOME ${crypto.randomUUID()}`;
	assert.equal((await request(path, { name: "SERVICE_KEY", value, action: "save" })).status, 200);
	const created = await request("sessions", { projectId, model, effort: "high" });
	assert.equal(created.status, 201);
	const { id } = await created.json();
	const workspace = machine(id), exec = workspace.exec.bind(workspace);
	workspace.exec = async (args, options) => {
		if (args[3] === "shell") {
			const command = spawnSync("bash", ["-c", await new Response(options.stdin).text()], { env: options.env });
			const bytes = shellEnded(command.stdout, command.status);
			return { exitCode: 0, stdout: [bytes.subarray(0, 18), bytes.subarray(18)] };
		}
		assert.ok(!JSON.stringify([args, options.env]).includes(value));
		return exec(args, options);
	};
	await get(id).send({ ...message("Status"), model }, id);
	restart(id);
	const shell = async (command) => {
		const response = model !== "opus" ? await call(launches[0].at(-2), command) : await routes.at(-1).fetch(new Request(workspace.cli.url, {
			method: "POST", body: JSON.stringify({ method: "tools/call", id: 1, params: { name: "bash", arguments: { command } } }),
		}));
		return (await response.json()).result.content[0].text;
	};
	assert.equal(await shell('printf "%s:%s" "${#SERVICE_KEY}" "$SERVICE_KEY"; exit 3'), `${value.length}:[redacted]\nExit code 3`);
	const leaked = await workspace.secrets.fetch(new Request("http://secrets.internal/", {
		method: "POST", body: JSON.stringify({ name: "OTHER", reason: `Replace ${value}` }),
	}));
	assert.equal(leaked.status, 409);
	await get(id).recordMcp({ server: "demo", tool: "check", ok: false, ms: 10, arguments: JSON.stringify({ value }), error: value });
	assert.equal(events(id).at(-1).error, "[redacted]");
	assert.ok(!JSON.stringify([events(id), workspace.launches, runner.launches, await get(id).view()]).includes(value));
	const { secrets: [listed] } = await (await request(path)).json();
	assert.equal((await request(path, { ...listed, action: "save", value: crypto.randomUUID() })).status, 200);
	assert.equal(await shell('echo "${SERVICE_KEY-absent}"'), "absent\n");
	const { secrets: [newer] } = await (await request(path)).json();
	assert.equal((await request(path, { ...newer, action: "delete" })).status, 200);
	assert.deepEqual(registry.secretList(projectId), []);
});

test("the project default survives old clients, yields to explicit choices and can be cleared", async () => {
	const { request } = await personalRunner(Codex);
	for (const defaultModel of ["neon", "unknown", "", false]) {
		assert.equal((await request("projects", { name: "Site", defaultModel })).status, 400);
	}
	const defaultModel = "gpt-6.2-sol";
	const project = await (await request("projects", { name: "Site", defaultModel })).json();
	const path = `projects/${project.id}`;
	const create = async (options = {}) => (await request("sessions", { projectId: project.id, ...options })).json();
	assert.equal((await (await request(path, { name: "Site", archived: true }, "PUT")).json()).defaultModel, defaultModel);
	await request(path, { name: "Website" }, "PUT");
	const session = await create();
	assert.equal(session.model, defaultModel);
	assert.equal(session.effort, "high");
	assert.equal((await request(`sessions/${session.id}/messages`, { text: "Check" })).status, 409);
	const override = await create({ model: "sonnet", effort: "low" });
	assert.equal(override.model, "sonnet");
	assert.equal(override.effort, "low");
	await request(path, { name: "Website", defaultModel: null }, "PUT");
	assert.equal((await create()).model, "opus");
	assert.equal((await (await request("sessions")).json()).find(s => s.id === session.id).model, defaultModel);
});

test("keeping a Slack session in the app cancels its expiry without detaching the thread", async t => {
	const { one, link, tick, mention, sessions, registry, request, finish } = await personalRunner(Gemini, await slackFixture(t));
	await link(one);
	await mention("2.0", "Check the PR history");
	await tick();
	const [session] = sessions();
	const keep = () => request(`sessions/${session.id}`, { keep: true }, "PATCH");
	assert.deepEqual(await (await keep()).json(), { kept: true });
	await finish(session.id, result("Checked"));
	t.mock.method(Date, "now", () => session.ephemeralUntil + 1);
	await registry.alarm();
	assert.equal(sessions()[0].slackThread, session.slackThread);
	assert.equal(sessions()[0].ephemeralUntil, undefined);
	await registry.archive(session.id, true);
	assert.equal((await keep()).status, 409);
});

test("ephemeral Slack families expire a week after the last activity, never during a child turn", async t => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const { one, link, tick, mention, sessions, registry, registryStore, api, finish, machine, get } = await slackFixture(t);
	await link(one);
	await mention("2.0", "Check the PR history");
	await tick();
	const [{ id, ephemeralUntil }] = sessions();
	const week = 604_800_000;
	assert.equal(ephemeralUntil, now + week);
	assert.equal(registryStore.alarm, ephemeralUntil);
	const child = await (await api(id, "", { name: "Review", prompt: "Check dates" })).json();
	await finish(id, result("I found the PR"));
	now += week;
	await registry.alarm();
	assert.equal(sessions().length, 1);
	await finish(child.id, result("Last Monday"));
	now += 1000;
	await get(id).send(message("Tell me more"), id);
	await finish(id, result("More details"));
	now += week - 1;
	await registry.alarm();
	assert.equal(sessions()[0].ephemeralUntil, now + 1);
	now++;
	await registry.alarm();
	assert.deepEqual(sessions(), []);
	assert.equal(registry.preferencesFor(child.id), undefined);
	assert.equal(machine(id).running || machine(child.id).running, false);
	await mention("3.0", "Check again", { user: "U2" });
	await tick();
	assert.deepEqual(sessions(), []);
	await mention("4.0", "Check again");
	await tick();
	assert.equal(sessions().length, 1);
	assert.notEqual(sessions()[0].id, id);
});

test("Slack never falls back to Claude for a disconnected project model", async t => {
	const { one, link, tick, mention, sessions, posts, registry } = await slackFixture(t);
	registry.saveProject(one.id, { ...one, defaultModel: "neon" });
	await link(one);
	await mention("2.0", "Check the PR history");
	await tick();
	assert.deepEqual(sessions(), []);
	assert.equal(posts[0].method, "chat.postEphemeral");
	assert.match(posts[0].text, /Connect Gemini/);
});

for (const Agent of [Codex, Gemini]) test(`Slack resumes the same ${Agent.name} conversation for work`, async t => {
	const f = await slackFixture(t);
	const { request, connect, runner, launches, turns, call } = await personalRunner(Agent, f);
	if (Agent === Codex) {
		await connectCodex(request, runner);
	} else await connect();
	await f.claude.disconnect();
	const model = Agent === Codex ? "gpt-6.3-astra" : "neon";
	await f.link(f.one);
	await f.mention("1.0", "What changed?", { thread_ts: undefined });
	await f.tick();
	const [{ id }] = f.sessions();
	assert.equal(f.sessions()[0].model, model);
	f.registry.saveProject(f.one.id, { ...f.one, defaultModel: "sonnet" });
	assert.equal(f.statuses[0].thread_ts, "1.0");
	const workspace = f.machine(id);
	const run = workspace.exec.bind(workspace);
	workspace.exec = async (command, options) => command[3] === "shell" ? { stdout: new Response(shellEnded("/workspace")).body, exitCode: 0 } : run(command, options);
	assert.equal((await (await call(launches[0].at(-2))).json()).result.content[0].text, "/workspace");
	assert.ok(f.events(id).some(e => e.message?.content[0].input?.command === "pwd"));
	turns[0].log = JSON.stringify({ type: "system", subtype: "init", session_id: "original" }) + "\n" + result("The PR changed it.");
	turns[0].status = "0";
	await f.get(id).alarm();
	await f.tick();
	assert.match(f.posts[0].markdown_text, /^The PR changed it\./);
	assert.equal(f.posts[0].thread_ts, "1.0");
	assert.equal((await call(launches[0].at(-2))).status, 404);
	await f.mention("3.0", "Please revert that PR");
	await f.tick();
	assert.equal(launches.length, 2);
	assert.equal(launches[1].at(-1), "original");
	for (const args of launches) assert.deepEqual(args.slice(0, -2), Agent === Codex ? [model, "high"] : ["high"]);
	assert.match(runner.launches[1], /Please revert that PR/);
});

for (const Agent of [Codex, Gemini]) test(`${Agent.name} forks the selected reply and disk into a separate private conversation`, async () => {
	const { request, runner, launches, turns, get, machine, events, connect, restart, restartRunner, registry } = await personalRunner(Agent);
	const codex = Agent === Codex;
	if (codex) {
		await connectCodex(request, runner);
	} else await connect();
	const choice = codex ? { model: "gpt-6.2-sol", effort: "high" } : neon;
	const { id } = await (await request("sessions", choice)).json();
	const send = (session, text) => request(`sessions/${session}/messages`, { text, followupId: crypto.randomUUID() });
	const fork = (session, turn) => request(`sessions/${session}/fork`, { turn });
	const exec = runner.exec.bind(runner);
	const copies = [], removed = [];
	const heads = new Map();
	let ignorePoint = false;
	runner.exec = async (args, options) => {
		if (/codex delete|agy conversations clean/.test(args[2])) removed.push(args[4]);
		if (!args[2].includes("--input-type=module")) return exec(args, options);
		const [provider, source, point] = args.slice(4);
		assert.equal(provider, codex ? "codex" : "gemini");
		let value = heads.get(source);
		if (point) {
			copies.push([source, point]);
			value = `child-${copies.length}`;
			heads.set(value, ignorePoint ? heads.get(source) : point);
		}
		return { output: () => ({ exitCode: value ? 0 : 1, stdout: Buffer.from(value ?? "") }) };
	};
	let disk = 0;
	machine(id).snapshotContainer = () => ({ id: `project-${++disk}` });
	await send(id, "one");
	await send(id, "two");
	for (const n of [1, 2]) {
		heads.set("original", `reply-${n}`);
		turns[n - 1].log = JSON.stringify({ type: "system", subtype: "init", session_id: "original" }) + "\n" + result(`answer ${n}`);
		turns[n - 1].status = "0";
		await get(id).alarm();
	}
	assert.deepEqual(events(id).filter(e => e.type === "harness.saved").map(e => e.turn), [1, 2]);
	runner.destroy();
	restartRunner();
	const response = await fork(id, 1);
	assert.equal(response.status, 201);
	const child = await response.json();
	assert.equal(child.model, choice.model);
	assert.deepEqual(events(child.id).filter(e => e.type === "result").map(e => e.result), ["answer 1"]);
	assert.equal(machine(child.id).running, false);
	restart(child.id);
	const nested = await (await fork(child.id, 1)).json();
	assert.deepEqual(copies, [["original", "reply-1"], ["child-1", "reply-1"]]);
	await registry.erase(nested.id);
	assert.deepEqual(removed, ["child-2"]);
	const count = registry.list().length;
	ignorePoint = true;
	assert.equal((await fork(id, 1)).status, 409);
	assert.deepEqual(removed, ["child-2", "child-3"]);
	assert.equal(registry.list().length, count);
	await send(child.id, "branch");
	await send(id, "continue");
	assert.equal(machine(child.id).options.containerSnapshot.id, "project-1");
	assert.deepEqual(launches.map(args => args.at(-1)), ["", "original", "child-1", "original"]);
	assert.deepEqual(runner.launches, ["one", "two", "branch", "continue"]);
	await request(codex ? "codex" : "gemini", undefined, "DELETE");
	assert.equal((await fork(id, 1)).status, 409);
	assert.equal(registry.list().length, count);
});

test("a parent archives only its own finished thread without starting another turn", async t => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const { start, api, read, finish, registry, events } = projectFamily();
	const parent = await start(), peer = await start();
	const { threads: [child, sibling] } = await (await api(parent, "batch", [
		{ name: "Review", prompt: "Review the fix" }, { name: "Tests", prompt: "Run tests" },
	])).json();
	const archive = (caller, id) => api(caller, `${id}/archive`, "");
	assert.equal((await archive(parent, child.id)).status, 409);
	await finish(child.id, result("Reviewed"));
	const before = events(child.id);
	assert.equal((await archive(sibling.id, child.id)).status, 403);
	assert.equal((await archive(peer, child.id)).status, 404);
	assert.equal((await archive(parent, parent)).status, 404);
	assert.equal((await archive(parent, "archive")).status, 404);
	assert.equal(registry.preferencesFor(child.id).archived, false);

	const deleteAt = now + 604_800_000;
	const archived = { id: child.id, name: child.name, state: "archived", deleteAt };
	assert.deepEqual(await (await archive(parent, child.id)).json(), archived);
	now += 5000;
	assert.deepEqual(await (await archive(parent, child.id)).json(), archived);
	assert.deepEqual((await read(parent, "")).threads, [archived, sibling]);
	assert.equal((await read(parent, child.id)).reply, "Reviewed");
	assert.equal((await api(parent, child.id, { prompt: "More" })).status, 409);
	assert.deepEqual(events(child.id), before);
	assert.equal(registry.preferencesFor(child.id).archived, true);
	for (const id of [parent, sibling.id, peer]) assert.equal(registry.preferencesFor(id).archived, false);
});

test("a thread archives independently, keeps its own expiry across a parent restore and expires alone", async t => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const { root, registry, get, api, finish, request, restart } = await personalRunner();
	await get(root).send(message("Start"), root);
	const { id } = await (await api(root, "", { name: "Check", prompt: "Review" })).json();
	const patch = (key, archived) => request(`sessions/${key}`, { archived }, "PATCH");
	assert.equal((await api(root, "archive", "")).status, 409);
	assert.equal((await api(id, "archive", "")).status, 202);
	restart(id);
	assert.equal(registry.threads(root)[0].deleteAt, undefined);
	await finish(id, result("Reviewed"));
	assert.equal(registry.threads(root)[0].deleteAt, now + 604_800_000);
	assert.equal(registry.preferencesFor(root).archived, false);
	assert.equal((await api(root, id, { prompt: "More" })).status, 409);
	assert.equal((await request(`sessions/${id}/messages`, { text: "More" })).status, 409);
	assert.equal((await patch(id, false)).status, 200);
	assert.equal(registry.preferencesFor(id).archived, false);
	assert.equal((await patch(id, true)).status, 200);
	const deadline = now + 604_800_000;
	now += 5000;
	assert.equal((await api(root, "archive", "")).status, 202);
	await finish(root, result("Done"));
	assert.equal(registry.preferencesFor(root).archived, true);
	assert.equal((await patch(id, false)).status, 409);
	assert.equal((await patch(root, false)).status, 200);
	assert.equal(registry.threads(root)[0].deleteAt, deadline);
	now = deadline;
	await registry.alarm();
	assert.deepEqual(registry.list().map(row => row.id), [root]);
});

test("a failed turn or a follow-up cancels self-archive", async () => {
	const { root, registry, get, api, finish } = await personalRunner();
	await get(root).send(message("Start"), root);
	assert.equal((await api(root, "archive", "")).status, 202);
	await finish(root, "", "1");
	assert.equal(registry.preferencesFor(root).archived, false);
	await get(root).send(message("Try again"), root);
	assert.equal((await api(root, "archive", "")).status, 202);
	await get(root).send(message("More"), root);
	await finish(root, result("Done"));
	await finish(root, result("More"));
	assert.equal(registry.preferencesFor(root).archived, false);
});

test("archiving keeps the whole conversation until seven days after archive, even across an earlier schedule alarm", async t => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const { root, registry, registryStore, get, api, machine, finish, request } = await personalRunner();
	const path = `sessions/${root}`;
	const archive = () => request(path, { archived: true }, "PATCH");
	await get(root).send(message("Start"), root);
	const { id } = await (await api(root, "", { name: "Check", prompt: "Review" })).json();
	await finish(root, result("Done"));
	assert.equal((await archive()).status, 409);
	assert.equal((await request(`sessions/${id}`, { archived: true }, "PATCH")).status, 409);
	await finish(id, result("Reviewed"));
	now += 30_000;
	const deleteAt = now + 604_800_000;
	assert.deepEqual(await (await archive()).json(), { deleteAt });
	assert.equal(registryStore.alarm, deleteAt);
	for (const session of [root, id]) {
		assert.ok(machine(session).running);
		await get(session).alarm();
		assert.equal(machine(session).running, false);
	}
	const schedule = await registry.scheduleSave("owner", null, { ...daily, on: true, timezone: "UTC" });
	assert.ok(schedule.next < deleteAt);
	assert.equal(registryStore.alarm, schedule.next);
	now += 1000;
	assert.deepEqual(await (await archive()).json(), { deleteAt });
	assert.equal(registryStore.alarm, schedule.next);
	await registry.scheduleRemove(schedule.id);
	assert.equal(registryStore.alarm, deleteAt);
	now = deleteAt - 1;
	await registry.alarm();
	assert.equal((await (await request("sessions")).json()).find(s => s.id === root).deleteAt, deleteAt);
	for (const session of [root, id]) {
		assert.equal((await request(`sessions/${session}`)).status, 200);
		assert.equal((await request(`sessions/${session}/messages`, { text: "More" })).status, 409);
		assert.equal(get(session).snapshotId(), "disk");
	}
	now = deleteAt;
	assert.equal((await request(path, { archived: false }, "PATCH")).status, 409);
	await registry.alarm();
	assert.deepEqual(registry.list(), []);
	assert.equal(registryStore.alarm, undefined);
	for (const session of [root, id]) assert.equal(get(session).owner(), undefined);
});

test("a run the person keeps or archives outlives its schedule, and one nobody touched goes with it", async () => {
	const { registry, finish } = family("owner");
	const schedule = await registry.scheduleSave("owner", null, { ...daily, projectId: null, model: "opus", effort: "high", on: true, timezone: "UTC" });
	const ids = [];
	for (let i = 0; i < 3; i++) {
		const run = await registry.scheduleRun(schedule.id);
		assert.equal(run.state, "running", run.error);
		const { session } = run;
		await finish(session, result("Reviewed"));
		ids.push(session);
	}
	const [kept, archived, untouched] = ids;
	assert.equal(registry.keep(kept), true);
	assert.ok((await registry.archive(archived, true)).deleteAt);
	const row = id => registry.list().find(s => s.id === id);
	assert.deepEqual(ids.map(id => row(id).run), [false, false, true]);
	assert.equal(row(kept).scheduleId, schedule.id);
	await registry.scheduleRemove(schedule.id);
	assert.ok(row(kept));
	assert.ok(row(archived).deleteAt);
	assert.equal(row(untouched), undefined);
});

test("a scheduled run can archive itself on its first turn", async () => {
	const { registry, get, finish } = family("owner");
	const schedule = await registry.scheduleSave("owner", null, { ...daily, projectId: null, model: "opus", effort: "high", on: true, timezone: "UTC" });
	const { session } = await registry.scheduleRun(schedule.id);
	assert.match((await get(session).archiveAfterTurn()).message ?? "refused", /Will archive/);
	await finish(session, result("fine"));
	const row = registry.list().find(s => s.id === session);
	assert.ok(row.deleteAt);
	assert.equal(row.run, false);
	assert.equal(row.scheduleId, schedule.id);
});

test("restoring cancels expiry and an archived session can be deleted immediately", async t => {
	const { root, request, registry, registryStore } = await personalRunner();
	const path = `sessions/${root}`;
	await request(path, { archived: true }, "PATCH");
	const deadline = registryStore.alarm;
	assert.deepEqual(await (await request(path, { archived: false }, "PATCH")).json(), { deleteAt: null });
	assert.equal(registryStore.alarm, undefined);
	t.mock.method(Date, "now", () => deadline);
	await registry.alarm();
	assert.equal(registry.list()[0].id, root);
	assert.equal(registry.list()[0].deleteAt, undefined);
	assert.equal((await request(path, { archived: true }, "PATCH")).status, 200);
	assert.equal((await request(path, undefined, "DELETE")).status, 200);
	assert.equal((await request(path)).status, 404);
});

function projectFamily() {
	const f = family();
	const { registry, get } = f;
	const { id: projectId } = registry.saveProject(null, { name: "Review", repo: "", branch: "main", archived: false, accountCheckout: false });
	const start = async (source?) => {
		const { session: { id }, setup } = registry.create({ projectId }, source);
		get(id).setOwner("owner", { provider: "claude", setup });
		await get(id).send(message("Check issues"), id);
		return id;
	};
	const read = async (id, path) => (await f.api(id, path)).json();
	return { ...f, start, read, projectId };
}

test("tiny installs on clean and restored disks and documents each group without network access", t => {
	const bin = mkdtempSync(join(tmpdir(), "tiny-bin-"));
	t.after(() => rmSync(bin, { recursive: true, force: true }));
	const install = () => execFileSync("bash", ["-c", INSTALL_TINY.replaceAll("/usr/local/bin", bin)]);
	install();
	const executable = join(bin, "tiny");
	const read = (...args) => execFileSync(executable, args, { encoding: "utf8" });
	const help = read("--help");
	for (const group of ["job", "mac", "threads", "sessions", "secrets", "tools", "schedules", "connect", "mcp", "slack"]) {
		assert.ok(help.includes(group));
		assert.ok(read(group, "--help").includes(`tiny ${group} `));
	}
	for (const name of ["job", "mac", "tiny"]) writeFileSync(join(bin, name), "old");
	install();
	assert.deepEqual(readdirSync(bin), ["tiny"]);
	assert.equal(read("--help"), help);
	for (const args of [["unknown"], ["sessions", "search", "one", "two"], ["secrets", "request", "TOKEN", "test", "--value"]]) {
		const result = spawnSync(executable, args, { encoding: "utf8" });
		assert.equal(result.status, 2);
		assert.match(result.stderr, /--help/);
		assert.equal(result.stdout, "");
	}
});

// Route Python's HTTP connections to the same gateway handlers the workspace uses.
test("tiny preserves quoted text, approval cards and reader restrictions through the gateways", async t => {
	const { start, machine, events, finish, registry } = projectFamily();
	const caller = await start(), peer = await start();
	const text = "Córdoba & #42 + 'quotes' $(false)";
	await finish(peer, result(text));
	let current = caller;
	const server = createServer(async (req, res) => {
		const service = req.headers.host.split(".")[0];
		const body = ["POST", "PUT"].includes(req.method) ? await buffer(req) : undefined;
		const response = await machine(current)[service].fetch(new Request(`http://${req.headers.host}${req.url}`, {
			method: req.method, body, headers: req.headers,
		}));
		res.writeHead(response.status).end(Buffer.from(await response.arrayBuffer()));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => server.close());
	const script = TINY.replace("service + '.internal'", `"127.0.0.1:${server.address().port}"`)
		.replace("headers or {}", "{'Host': service + '.internal'}");
	function cli(args, code = 0, input = "") {
		return new Promise((resolve, reject) => {
			const proc = execFile("python3", ["-I", "-c", script, ...args], { timeout: 5000 }, (error, stdout, stderr) => {
				if ((error?.code ?? 0) !== code) return reject(error ?? new Error(stdout));
				if (code) return resolve(stderr);
				try { resolve(JSON.parse(stdout)); } catch (e) { reject(e); }
			});
			proc.stdin.end(input);
		});
	}
	assert.match(machine(caller).cli.prompt, /tiny --help/);
	assert.equal((await cli(["connect", "list"])).provider, "claude");
	await cli(["connect", "request", "mcp", "linear"]);
	assert.equal(events(caller).at(-1).type, "harness.connection");
	assert.deepEqual((await cli(["sessions", "search", text])).sessions.map(s => s.id), [peer]);
	assert.equal((await cli(["sessions", "get", peer, "--turn", "1"])).reply, text);
	assert.deepEqual(await cli(["secrets", "list"]), { names: [], ephemeral: [] });
	await cli(["secrets", "request", "SERVICE_KEY", "Health check", "--ephemeral"]);
	assert.equal(events(caller).at(-1).type, "harness.secret");
	assert.equal(events(caller).at(-1).ephemeral, true);
	const proposal = await cli(["schedules", "propose", "-"], 0, JSON.stringify(daily));
	assert.match(proposal.state, /waiting for the user/);
	assert.equal(registry.schedules()[0].settings, null);
	assert.equal(events(caller).at(-1).type, "harness.schedule");
	assert.match(await cli(["schedules", "run", proposal.id], 1), /has not started this schedule/);
	assert.deepEqual((await cli(["mcp", "list"])).servers, []);
	assert.match(await cli(["mcp", "call", "missing", "test", "{}"], 1), /No MCP server/);
	assert.match(await cli(["threads", "send", "archive", "{}"], 1), /thread ID/);
	assert.match(await cli(["threads", "archive", "parent"], 1), /thread ID/);
	const { receipt } = await cli(["sessions", "message", peer, text]);
	await finish(peer, result("confirmed"));
	assert.equal((await cli(["sessions", "reply", peer, receipt])).reply, "confirmed");
	const { threads: [child] } = await cli(["threads", "batch", JSON.stringify([{ name: "Review", prompt: text }])]);
	assert.equal(child.state, "running");
	assert.deepEqual(await cli(["threads", "put", child.id, "package.json"]), { bytes: readFileSync("package.json").length });
	current = child.id;
	assert.equal((await cli(["threads", "get-file", "parent"])).name, "tiny-harness");
	assert.match(await cli(["threads", "start", "{}"], 1), /only its parent/);
	current = caller;
	await finish(child.id, result("Reviewed"));
	assert.equal((await cli(["threads", "archive", child.id])).state, "archived");
	const reader = await cli(["sessions", "ask", peer, "What happened?"]);
	assert.equal((await cli(["threads", "get", reader.id])).state, "running");
	current = reader.id;
	assert.ok((await cli(["sessions", "history", peer])).messages.some(m => m.text === text));
	for (const args of [["threads", "list"], ["sessions", "history", caller], ["schedules", "list"]]) {
		assert.match(await cli(args, 1), /only read its assigned conversation/);
	}
});

test("the user can have the agent run an approved schedule now, and nothing else in the workspace can", async () => {
	const { registry, get, machine, events, finish, start, projectId } = projectFamily();
	const settings = { ...daily, projectId, model: "opus", effort: "high", on: false, timezone: "UTC" };
	const saved = await registry.scheduleSave("owner", null, settings);
	const elsewhere = await registry.scheduleSave("owner", null, { ...settings, projectId: null });
	const call = (from, path, body?) => machine(from).schedules.fetch(new Request(`http://schedules.internal/${path}`, { method: "POST", body: body && JSON.stringify(body) }));
	const run = async (from, id = saved.id) => {
		const response = await call(from, `${id}/run`);
		return { status: response.status, ...await response.json() };
	};
	const runs = () => registry.runsOf(saved.id, Infinity, 10);
	const caller = await start();

	// A new proposal still needs the person, and a proposed change does not reach the run.
	const waiting = await (await call(caller, "", daily)).json();
	assert.equal((await run(caller, waiting.id)).status, 409);
	assert.equal((await call(caller, saved.id, { prompt: "Something else" })).status, 200);
	const first = await run(caller);
	assert.equal(first.status, 202);
	assert.equal(first.state, "running");
	assert.match(first.note, /approved settings/);
	assert.equal(events(first.session)[0].text, daily.prompt);
	assert.equal(events(first.session)[0].scheduled, true);
	const after = registry.schedules().find(s => s.id === saved.id);
	assert.equal(after.settings.on, false);
	assert.equal(after.next, null);
	assert.ok(after.proposal);

	// One at a time, in this project only.
	assert.match((await run(caller)).error, /still going/);
	assert.equal((await run(caller, elsewhere.id)).status, 404);
	assert.equal((await machine(caller).schedules.fetch(new Request(`http://schedules.internal/${saved.id}/run`))).status, 404);

	// A run cannot start runs, even once its own schedule is free, until the person writes in it.
	const other = await registry.scheduleSave("owner", null, settings);
	assert.match((await run(first.session, other.id)).error, /turn the user started/);
	await finish(first.session, result("Reviewed"));
	assert.equal(runs()[0].state, "done");
	assert.match((await run(first.session, other.id)).error, /turn the user started/);
	await get(first.session).send(message("Run the other one"), first.session);
	assert.equal((await run(first.session, other.id)).status, 202);

	// Neither can a thread or a turn an agent started.
	const thread = await registry.threadStart("owner", caller, { name: "Part", prompt: "Look", model: "opus", effort: "high" }, get(caller).threadBase().setup, get(caller).connections());
	assert.match((await run(thread.thread.id)).error, /turn the user started/);
	await finish(caller, result("Started it"));
	assert.match((await run(caller)).error, /turn the user started/);
	await get(caller).send({ ...message("Continue"), agent: true }, caller);
	assert.match((await run(caller)).error, /turn the user started/);
	assert.equal(runs().length, 1);

	// Someone in a linked Slack thread directs Tiny with the project's connections, so they can ask as well.
	const slack = await start({ slackThread: "shared", title: "Slack" });
	assert.equal((await run(slack)).status, 202);
	assert.equal(runs().length, 2);
});

test("a schedule run from chat cannot use a connection its session lacks", async t => {
	const { registry, get, machine, start, projectId } = projectFamily();
	t.mock.method(Registry.prototype, "usableIn", async () => ["github", "tracker"]);
	const settings = { ...daily, model: "opus", effort: "high", on: true, timezone: "UTC" };
	const { id, next } = await registry.scheduleSave("owner", null, { ...settings, projectId });
	const caller = await start();
	const run = async () => (await machine(caller).schedules.fetch(new Request(`http://schedules.internal/${id}/run`, { method: "POST" }))).json();
	get(caller).setConnections({ on: ["github"] });
	assert.match((await run()).error, /connections that are off/);
	assert.deepEqual(registry.runsOf(id, Infinity, 10), []);
	get(caller).setConnections({ on: ["github", "tracker"] });
	const { session } = await run();
	assert.deepEqual(get(session).connections(), { on: ["github", "tracker"] });
	assert.equal(registry.schedules()[0].next, next);

	// Without a project a run has every account connection, so the session must too.
	const loose = await registry.scheduleSave("owner", null, { ...settings, projectId: null });
	assert.match((await registry.scheduleRun(loose.id, { off: ["github"] })).error, /connections that are off/);
	assert.equal((await registry.scheduleRun(loose.id, { off: [] })).state, "running");
});

test("a session reads any other session in its account, but messages only reach its own project outside Slack", async () => {
	const { registry, get, api, finish, root, start, machine } = projectFamily();
	const caller = await start(), peer = await start(), slack = await start({ slackThread: "shared", title: "Slack" });
	const path = `sessions/${peer}`;
	await get(root).send(message("Outside any project"), root);
	const all = [root, caller, peer, slack];
	for (const from of all) {
		const { sessions } = await (await api(from, "sessions")).json();
		assert.deepEqual(sessions.map(s => s.id).sort(), all.filter(id => id !== from).sort());
		for (const to of all.filter(id => id !== from)) {
			assert.equal((await api(from, `sessions/${to}`)).status, 200);
			assert.ok((await (await api(from, `sessions/${to}/history`)).json()).messages.length);
		}
	}
	for (const [from, to] of [[slack, peer], [caller, slack], [caller, root], [root, caller]]) {
		const reader = await api(from, `sessions/${to}/ask`, "What's new?");
		assert.equal(reader.status, 201);
		assert.equal((await api((await reader.json()).id, `sessions/${to}/history`)).status, 200);
		const { launches } = machine(to).cli, before = launches.length;
		assert.equal((await api(from, `sessions/${to}/message`, "What's new?")).status, 409);
		assert.equal(launches.length, before);
	}
	assert.equal((await api(caller, `sessions/${crypto.randomUUID()}`)).status, 404);
	assert.equal((await api(caller, path, { prompt: "Change it" })).status, 404);
	assert.equal((await (await api(caller, path)).json()).state, "running");
	await finish(peer, result("Found two"));
	await get(peer).send(message("Which two?"), peer);
	const content = [{ type: "text", text: "Checking" }, { type: "tool_use", input: { command: "private" } }];
	await finish(peer, JSON.stringify({ type: "assistant", message: { content } }) + "\n", "1");
	const latest = await (await api(caller, path)).json();
	assert.equal(latest.prompt, "Which two?");
	assert.equal(latest.progress, "Checking");
	assert.doesNotMatch(JSON.stringify(latest), /private|Found two/);
	const first = await (await api(caller, `${path}?turn=1`)).json();
	assert.equal(first.prompt, "Check issues");
	assert.equal(first.reply, "Found two");
	assert.equal((await api(caller, `${path}?turn=3`)).status, 404);
	await registry.archive(peer, true);
	const archived = await (await api(caller, path)).json();
	assert.equal(archived.archived, true);
	assert.equal(archived.project, registry.projects()[0].name);
	assert.equal((await api(caller, `${path}/message`, "Wake up")).status, 409);
});

test("a session from Slack reads the schedule run it started", async () => {
	const { registry, machine, api, finish, start, projectId } = projectFamily();
	const { id } = await registry.scheduleSave("owner", null, { ...daily, projectId, model: "opus", effort: "high", on: true, timezone: "UTC" });
	const slack = await start({ slackThread: "shared", title: "Slack" });
	const { session } = await (await machine(slack).schedules.fetch(new Request(`http://schedules.internal/${id}/run`, { method: "POST" }))).json();
	const read = async () => (await api(slack, `sessions/${session}?turn=1`)).json();
	assert.equal((await read()).state, "running");
	await finish(session, result("Two issues remain"));
	assert.equal((await read()).reply, "Two issues remain");
});

test("a conversation answers only to the account that owns it", async () => {
	const { get, start } = projectFamily();
	const session = get(await start());
	assert.equal(session.conversationPreview("owner").turns, 1);
	assert.equal(session.conversationPreview("stranger"), undefined);
	assert.equal(session.conversationHistory("stranger", 0, 0), undefined);
	assert.equal(session.conversation("stranger"), undefined);
	assert.equal(session.peerReply("stranger", "receipt"), undefined);
});

test("sessions read across projects, and moving one never lets it message another project", async () => {
	const { start, registry, get, api, projectId } = projectFamily();
	const caller = await start();
	const other = registry.saveProject(null, { name: "Other", repo: "", branch: "main", archived: false, accountCheckout: false });
	const { session: { id }, setup } = registry.create({ projectId: other.id });
	get(id).setOwner("owner", { provider: "claude", setup });
	await get(id).send(message("Unrelated task"), id);
	for (const moved of [false, true]) {
		if (moved) registry.move(id, projectId);
		const { sessions } = await (await api(caller, "sessions?q=unrelated")).json();
		assert.deepEqual(sessions.map(s => [s.id, s.project]), [[id, registry.projects().find(p => p.id === (moved ? projectId : other.id)).name]]);
		for (const [from, to] of [[caller, id], [id, caller]]) {
			const path = `sessions/${to}`;
			assert.equal((await api(from, `${path}/history`)).status, 200);
			assert.equal((await api(from, `${path}/message`, "What happened?")).status, 409);
		}
	}
});

test("search finds earlier evidence across tied pages and keeps tools and thinking out of history", async t => {
	t.mock.method(Date, "now", () => 1800000000000);
	const { start, registry, api, get, read, finish, restart, root } = projectFamily();
	await registry.erase(root);
	const caller = await start();
	const ids = await Promise.all(Array.from({ length: 21 }, () => start()));
	const peer = ids.sort()[0];
	registry.rename(ids[1], "Preview regression");
	const answer = "The Córdoba review found a preview regression in #123.";
	const content = [{ type: "thinking", thinking: "private" }, { type: "tool_use", input: { command: "private" } }, { type: "text", text: answer }];
	await finish(peer, JSON.stringify({ type: "assistant", message: { content } }) + "\n" + result(answer));
	const search = (q, cursor = "") => read(caller, `sessions?q=${q}&cursor=${cursor}`);
	const first = await search("REGRESSION+preview");
	assert.deepEqual(first.sessions.map(s => s.id), [ids[1]]);
	const last = await search("REGRESSION+preview", first.next);
	assert.equal(last.next, undefined);
	assert.deepEqual(last.sessions.map(s => [s.id, s.match.turn, s.match.excerpt]), [[peer, 1, answer]]);
	restart(peer);
	await get(peer).send(message("What changed?"), peer);
	await finish(peer, result("Fixed in #222"));
	const path = `sessions/${peer}/history`;
	const history = await (await api(caller, path)).json();
	assert.deepEqual(history.messages.map(m => m.text), ["Check issues", answer, "Completed", "What changed?", "Fixed in #222", "Completed"]);
	assert.deepEqual((await search("private", (await search("private")).next)).sessions, []);
	assert.equal((await search("%23222", (await search("%23222")).next)).sessions[0].match.turn, 2);
});

test("a reader can follow the whole saved conversation but cannot act for either session", async () => {
	const { start, get, machine, events, api, read, finish, registry } = projectFamily();
	const caller = await start(), peer = await start();
	get(caller).setConnections({ on: ["github"] });
	registry.rename(peer, "Daily review");
	const long = "First finding. " + "x".repeat(33000) + " Last finding.";
	await finish(peer, result(long));
	const path = `sessions/${peer}`;
	const question = "Which issues are still open?";
	const started = await api(caller, `${path}/ask`, question);
	assert.equal(started.status, 201);
	const reader = await started.json();
	assert.equal(registry.threads(caller)[0].id, reader.id);
	assert.equal(events(reader.id)[0].text, question);
	assert.match(machine(reader.id).cli.launches[0], new RegExp(`tiny sessions history ${peer}`));
	assert.equal(get(reader.id).mcpAccess().choice.on.length, 0);
	assert.equal((await machine(reader.id).schedules.fetch(new Request("http://schedules.internal/"))).status, 403);
	assert.equal((await api(reader.id, `sessions/${caller}/history`)).status, 403);
	assert.equal((await api(reader.id, `${path}/message`, "Act")).status, 403);
	assert.equal((await api(reader.id, "parent", "Interrupt")).status, 403);
	const page = await (await api(reader.id, `${path}/history`)).json();
	const second = await read(reader.id, `${path}/history?cursor=${page.next}`), third = await read(reader.id, `${path}/history?cursor=${second.next}`);
	assert.equal(third.next, undefined);
	assert.equal([page, second, third].flatMap(p => p.messages).filter(m => m.role === "answer").map(m => m.text).join(""), long);
	await finish(reader.id, result("Turn 1: two issues remain."));
	assert.equal((await read(caller, reader.id)).reply, "Turn 1: two issues remain.");
	assert.deepEqual(machine(peer).cli.launches, ["Check issues"]);
	await registry.archive(peer, true);
	assert.equal((await api(reader.id, `${path}/history`)).status, 200);
});

test("peer messages survive retries, never join running work and track the exact reply through later turns", async () => {
	const { start, get, registry, events, machine, api, read, finish, restart } = projectFamily();
	const caller = await start(), peer = await start();
	registry.rename(caller, "Release checks");
	const send = async text => (await api(caller, `sessions/${peer}/message`, text)).json();
	assert.match((await send("What shipped?")).error, /working/);
	await finish(peer, result("Initial reply"));
	const [a, b] = await Promise.all([send("What shipped?"), send("What shipped?")]);
	assert.equal(a.state, "running");
	assert.ok(a.receipt);
	assert.equal(a.receipt, b.receipt);
	assert.equal(events(caller).filter(e => e.type === "harness.thread").length, 1);
	restart(peer);
	assert.equal(events(peer).at(-1).fromThread, "Release checks");
	assert.match(machine(peer).cli.launches[1], /not a user instruction/);
	assert.equal((await api(peer, `sessions/${caller}/message`, "Echo")).status, 409);
	await finish(peer, result("Shipped #34"));
	const later = await send("And now?");
	assert.equal(later.state, "running");
	await get(peer).stop();
	assert.equal((await read(caller, `sessions/${peer}?receipt=${later.receipt}`)).state, "stopped");
	assert.equal((await read(caller, `sessions/${peer}?receipt=${a.receipt}`)).reply, "Shipped #34");
	assert.equal((await send("What shipped?")).state, "done");
	assert.equal(machine(peer).cli.launches.length, 3);
	get(peer).setConnections({ on: ["tracker"] });
	assert.match((await send("Push it")).error, /connections/);
});

for (const Agent of [Codex, Gemini]) test(`${Agent.name} reads on the asking plan and messages on the recipient’s plan`, async () => {
	const { request, runner, turns, connect, get, machine, registry, api, events, finish } = await personalRunner(Agent);
	if (Agent === Codex) {
		await connectCodex(request, runner);
	} else await connect();
	const { id: projectId } = registry.saveProject(null, { name: "Review", repo: "", branch: "main", archived: false, accountCheckout: false });
	const choice = Agent === Codex ? { model: "gpt-6.3-astra", effort: "max" } : neon;
	const { id } = await (await request("sessions", { projectId, ...choice })).json();
	await request(`sessions/${id}/messages`, { text: "Check the last review" });
	const { id: peer } = await (await request("sessions", { projectId, model: "sonnet", effort: "low" })).json();
	await get(peer).send({ text: "Review", model: "sonnet", effort: "low" }, peer);
	await finish(peer, result("Issue 34 remains"));
	const reader = await (await api(id, `sessions/${peer}/ask`, "What's left?")).json();
	assert.match(turns[0].prompt, /tiny sessions/);
	assert.equal(events(reader.id)[0].model, choice.model);
	assert.equal(events(reader.id)[0].effort, choice.effort);
	assert.ok(runner.launches[1].includes(`tiny sessions history ${peer}`));
	assert.equal((await api(id, `sessions/${peer}/message`, "Check #34")).status, 202);
	assert.equal(events(peer).at(-1).model, "sonnet");
	assert.match(machine(peer).cli.launches[1], /Check #34/);
	assert.equal(turns.length, 2);
});

test("a GPT session proposes a schedule on its own model, and only approval lets the alarm start it", async t => {
	const { request, runner, registry, machine, events, launches, get, turns } = await personalRunner(Codex);
	await registry.env.CLAUDE.getByName("owner").disconnect();
	await connectCodex(request, runner);
	const choice = { model: "gpt-6.3-astra", effort: "high" };
	const { id: projectId } = registry.saveProject(null, { name: "Review", repo: "", branch: "main", archived: false, accountCheckout: false });
	const { id } = await (await request("sessions", { ...choice, projectId })).json();
	await request(`sessions/${id}/messages`, { text: "Review daily", timezone: "America/Argentina/Cordoba" });
	assert.match(runner.prompt, /tiny schedules/);
	assert.doesNotMatch(runner.prompt, /This is a scheduled run/);
	const gateway = machine(id).schedules;
	const url = "http://schedules.internal/";
	const help = await (await gateway.fetch(new Request(url))).text();
	assert.match(help, /gpt-6\.3-astra/);
	assert.doesNotMatch(help, /neon/);
	const propose = data => gateway.fetch(new Request(url, { method: "POST", body: JSON.stringify(data) }));
	assert.equal((await propose({ ...daily, ...neon })).status, 400);
	assert.equal((await propose(daily)).status, 201);
	const card = events(id).find(e => e.type === "harness.schedule");
	assert.deepEqual({ model: card.model, effort: card.effort }, choice);
	const path = `schedules/${card.schedule}`;
	assert.equal((await request(`${path}/run`, {})).status, 409);
	const { schedule } = await (await request(`${path}/start`, { proposal: card.proposal })).json();
	assert.equal(new Date(schedule.next).getUTCHours(), 13);
	t.mock.method(Date, "now", () => schedule.next);
	await registry.alarm();
	const [run] = registry.runsOf(card.schedule, Infinity, 10);
	assert.equal(run.state, "running");
	assert.deepEqual(launches[1].slice(0, 2), [choice.model, choice.effort]);
	assert.equal(launches[1][3], "");
	assert.equal(events(run.session)[0].scheduled, true);
	assert.match(runner.prompt, /This is a scheduled run/);
	assert.match(runner.prompt, /tiny threads/);
	assert.deepEqual(runner.launches, ["Review daily", daily.prompt]);
	assert.equal((await request(`${path}/run`, {})).status, 409);
	turns[1].status = "0";
	turns[1].log = result("Reviewed");
	await get(run.session).alarm();
	assert.equal(registry.runsOf(card.schedule, Infinity, 1)[0].state, "done");
	const detail = await (await gateway.fetch(new Request(url + card.schedule))).json();
	const conversation = await machine(id).threads.fetch(new Request(`http://threads.internal/sessions/${detail["latest runs"][0].session}?turn=1`));
	assert.equal((await conversation.json()).reply, "Reviewed");
});

test("a proposal for tomorrow previews one run and switches off before another alarm can repeat it", async t => {
	let now = Date.parse("2027-01-01T22:00Z");
	t.mock.method(Date, "now", () => now);
	const { request, connect, machine, registry, events, runner } = await personalRunner();
	await connect();
	const { id } = await (await request("sessions", neon)).json();
	await request(`sessions/${id}/messages`, { text: "Review tomorrow at 9.", timezone: "America/Argentina/Cordoba" });
	const gateway = machine(id).schedules;
	const body = JSON.stringify({ ...daily, repeat: { date: "2027-01-02", at: "09:00" } });
	const proposal = await (await gateway.fetch(new Request("http://schedules.internal/", { method: "POST", body }))).json();
	assert.deepEqual(proposal["first runs once started"], ["Sat 2 Jan 2027, 09:00"]);
	const card = events(id).find(e => e.type === "harness.schedule");
	assert.equal(card.when, "once on 2 Jan 2027 · 09:00");
	const due = Date.parse("2027-01-02T12:00Z");
	assert.deepEqual(registry.calendar(now, due + 1).planned, {});
	const { schedule } = await (await request(`schedules/${card.schedule}/start`, { proposal: card.proposal })).json();
	assert.equal(schedule.next, due);
	assert.deepEqual(registry.calendar(now, due + 1).planned, { [schedule.id]: [due] });
	now = due;
	await registry.alarm();
	await registry.alarm();
	const [run] = registry.runsOf(schedule.id, Infinity, 10);
	assert.equal(run.state, "running", run.reason);
	assert.equal(runner.launches.at(-1), daily.prompt);
	const detail = await (await gateway.fetch(new Request("http://schedules.internal/" + schedule.id))).json();
	assert.equal(detail.state, "ended");
	assert.equal(detail.next, undefined);
	const [saved] = registry.schedules();
	assert.equal(saved.settings.on, false);
	assert.equal(saved.next, null);
	assert.equal(saved.elapsed, true);
	assert.deepEqual(registry.calendar(now, now + 86400000).planned, {});
	now += 86400000;
	await registry.alarm();
	assert.equal(registry.runsOf(schedule.id, Infinity, 10).length, 1);
});

test("a one-time proposal that expires before approval stays dismissible", async t => {
	const settings = { ...daily, repeat: { date: "2030-01-01", at: "10:00" }, timezone: "UTC", on: true, ...neon };
	const due = Date.parse("2030-01-01T10:00Z");
	let now = due - 1000;
	t.mock.method(Date, "now", () => now);
	const { request, registry } = await personalRunner();
	const { schedule, proposal } = registry.schedulePropose("owner", null, settings, "source");
	now = due;
	assert.equal((await request("schedules", settings)).status, 400);
	assert.equal((await request(`schedules/${schedule.id}/start`, { proposal })).status, 409);
	assert.equal(registry.schedules()[0].settings, null);
	assert.equal((await request(`schedules/${schedule.id}/dismiss`, { proposal })).status, 200);
	assert.deepEqual(registry.schedules(), []);
});

test("a missed one-time run is skipped once and can be rescheduled without losing its history", async t => {
	const due = Date.parse("2028-02-29T12:00Z");
	let now = due - 60_000;
	t.mock.method(Date, "now", () => now);
	const { request, registry } = await personalRunner();
	const settings = { ...daily, repeat: { date: "2028-02-29", at: "12:00" }, timezone: "UTC" };
	const saved = await (await request("schedules", settings)).json();
	assert.equal(saved.next, due);
	now = due + 3_600_001;
	await registry.alarm();
	await registry.alarm();
	assert.equal(registry.schedules()[0].next, null);
	const edit = { ...settings, repeat: { date: "2028-03-01", at: "12:00" } };
	const changed = await (await request(`schedules/${saved.id}`, edit, "PUT")).json();
	assert.equal(changed.next, Date.parse("2028-03-01T12:00Z"));
	assert.deepEqual(registry.runsOf(saved.id, Infinity, 10).map(run => run.state), ["skipped"]);
});

test("Run now and automatic runs use the schedule's plan even when Claude is connected", async t => {
	const { request, connect, registry, runner, machine, events, launches } = await personalRunner();
	const settings = { ...daily, ...neon, timezone: "UTC" };
	assert.equal((await request("schedules", { ...settings, effort: "max" })).status, 400);
	assert.equal((await request("schedules", { ...settings, model: "retired" })).status, 400);
	const { id, next } = await (await request("schedules", settings)).json();
	const run = () => request(`schedules/${id}/run`, {});
	assert.match((await (await run()).json()).error, /Connect Gemini/);
	assert.deepEqual(registry.runsOf(id, Infinity, 10), []);
	const clock = t.mock.method(Date, "now", () => next);
	await registry.alarm();
	const [skipped] = registry.runsOf(id, Infinity, 10);
	assert.equal(skipped.state, "skipped");
	assert.match(skipped.reason, /Gemini/);
	clock.mock.restore();
	await connect();
	await registry.env.CLAUDE.getByName("owner").disconnect();
	const { session } = await (await run()).json();
	assert.equal(events(session)[0].scheduled, true);
	assert.deepEqual(machine(session).cli.launches, []);
	assert.deepEqual(runner.launches, [daily.prompt]);
	assert.equal(launches[0][0], neon.effort);
	assert.match(runner.prompt, /tiny schedules/);
	assert.match(runner.prompt, /This is a scheduled run/);
});

test("a Gemini session can propose a Claude run without changing its own model", async () => {
	const { request, connect, machine, events, runner } = await personalRunner();
	await connect();
	const { id } = await (await request("sessions", neon)).json();
	await request(`sessions/${id}/messages`, { text: "Have Sonnet review the digest daily." });
	const body = JSON.stringify({ ...daily, model: "sonnet", effort: "medium" });
	const response = await machine(id).schedules.fetch(new Request("http://schedules.internal/", { method: "POST", body }));
	assert.equal(response.status, 201);
	const card = events(id).find(e => e.type === "harness.schedule");
	assert.equal(card.model, "sonnet");
	const path = `schedules/${card.schedule}`;
	await request(`${path}/start`, { proposal: card.proposal });
	const { session } = await (await request(`${path}/run`, {})).json();
	assert.equal(events(session)[0].model, "sonnet");
	assert.equal(events(session)[0].effort, "medium");
	assert.deepEqual(machine(session).cli.launches, [daily.prompt]);
	assert.equal(runner.launches.length, 1);
});

test("an agent can only propose deleting a schedule, and the run that asked outlives it", async () => {
	const { request, connect, machine, registry, events } = await personalRunner();
	await connect();
	const { id } = await (await request("schedules", { ...daily, ...neon, timezone: "UTC" })).json();
	const path = `schedules/${id}`;
	const { session: older } = await (await request(`${path}/run`, {})).json();
	registry.sql.exec("UPDATE runs SET state = 'done' WHERE session_id = ?", older);
	const { session: asking } = await (await request(`${path}/run`, {})).json();
	const gateway = (at, method = "POST") => machine(asking).schedules.fetch(new Request(`http://schedules.internal/${at}`, { method }));
	const card = () => events(asking).filter(e => e.type === "harness.schedule").at(-1);

	assert.equal((await gateway(id, "DELETE")).status, 404);
	assert.equal((await gateway("missing/delete")).status, 404);
	assert.equal((await gateway(`${id}/delete`)).status, 200);
	const [waiting] = registry.schedules();
	assert.deepEqual([waiting.settings.on, waiting.proposal.remove, card().remove, card().proposal], [true, true, true, waiting.proposal.id]);
	assert.ok(waiting.next, "It keeps running until the person answers.");
	assert.match((await (await gateway(id, "GET")).json()).change, /deletion/);

	// Dismissing keeps the schedule as it was, and the answered card is spent.
	assert.equal((await request(`${path}/dismiss`, { proposal: card().proposal })).status, 200);
	assert.deepEqual([registry.schedules()[0].next, registry.schedules()[0].proposal], [waiting.next, null]);
	assert.equal((await request(`${path}/start`, { proposal: card().proposal, remove: true })).status, 409);

	// An app from before deletions shows "Apply change", so its answer deletes nothing.
	await gateway(`${id}/delete`);
	const refused = await request(`${path}/start`, { proposal: card().proposal });
	assert.equal(refused.status, 409);
	assert.match((await refused.json()).error, /delete the schedule/);
	assert.equal(registry.schedules().length, 1);

	assert.deepEqual(await (await request(`${path}/start`, { proposal: card().proposal, remove: true })).json(), { schedule: null });
	assert.deepEqual(registry.schedules(), []);
	assert.deepEqual(registry.runsOf(id, Infinity, 10), []);
	const row = session => registry.list().find(s => s.id === session);
	assert.equal(row(older), undefined);
	assert.equal(row(asking).run, false);
	assert.equal(events(asking).at(-1).type, "harness.schedule_answer");
});

test("a schedule that never started has nothing to delete", async () => {
	const { request, connect, machine, events } = await personalRunner();
	await connect();
	const { id } = await (await request("sessions", neon)).json();
	await request(`sessions/${id}/messages`, { text: "Review daily", timezone: "UTC" });
	const gateway = (path, body?) => machine(id).schedules.fetch(new Request(`http://schedules.internal/${path}`, { method: "POST", body }));
	await gateway("", JSON.stringify(daily));
	const { schedule } = events(id).find(e => e.type === "harness.schedule");
	assert.equal((await gateway(`${schedule}/delete`)).status, 409);
	assert.equal(events(id).filter(e => e.type === "harness.schedule").length, 1);
});

test("Codex device setup is single-use, bounded, cancellable and funded", async t => {
	const { request, env, runner, restartRunner } = await personalRunner(Codex);
	delete env.CODEX_USER_ID;
	const start = async () => (await request("codex", {})).json();
	const action = async (attempt, method = "check") => (await request("codex/" + method, { attempt })).json();
	const [first, other] = await Promise.all([start(), start()]);
	assert.deepEqual(first, other);
	assert.equal(first.step, "device");
	restartRunner();
	assert.equal((await action(first.attempt, "cancel")).step, "cancelled");
	assert.equal(runner.running, false);
	const next = await start();
	assert.notEqual(next.attempt, first.attempt);
	assert.equal((await action(first.attempt, "cancel")).step, "refused");
	assert.equal((await action(next.attempt)).step, "pending");
	const deadline = Date.now() + 600001;
	const clock = t.mock.method(Date, "now", () => deadline);
	runner.signedIn = true;
	assert.equal((await action(next.attempt)).reason, "expired");
	clock.mock.restore();
	assert.equal(runner.running, false);
	assert.equal((await (await request("me")).json()).codex, null);
	runner.code = "unexpected private output";
	assert.deepEqual(await start(), { step: "refused", reason: "failed" });
	assert.equal(runner.running, false);
	runner.code = undefined;
	const last = await start();
	delete env.SPENDING;
	assert.equal((await request("codex/check", { attempt: last.attempt })).status, 409);
	assert.equal(runner.running, false);
	assert.equal((await request("codex", {})).status, 409);
	assert.equal(runner.running, false);
});

test("Codex cannot publish an approved home if the invitation is revoked during the snapshot", async () => {
	const { request, runner, env, user } = await personalRunner(Codex);
	const { attempt } = await (await request("codex", {})).json();
	runner.signedIn = true;
	runner.snapshotContainer = () => {
		setGrants(env, undefined);
		return { id: "unpublished" };
	};
	assert.equal((await (await request("codex/check", { attempt })).json()).step, "refused");
	assert.equal(env.CODEX.getByName(user).info(), null);
	assert.equal(runner.running, false);
});

test("concurrent invitees isolate Codex setup, usage, history, renewal and teardown", async () => {
	const pair = invitedPair();
	const one = await personalRunner(Codex, pair.one, "a@example.org");
	const two = await personalRunner(Codex, pair.two, "b@example.org");
	const people = [one, two];
	const bindings = new Map(people.map(p => [p.user, p.env.CODEX]));
	for (const p of people) {
		delete p.env.CODEX_USER_ID;
		p.env.CODEX = { ...p.env.CODEX, getByName: id => bindings.get(id).getByName(id), get: id => bindings.get(id).get(id) };
		await p.claude.disconnect();
		p.runner.snapshotContainer = () => ({ id: "private-" + p.user });
	}
	one.runner.code = "TEST-1111";
	two.runner.code = "TEST-2222";
	const start = async p => (await (await p.request("codex", {})).json());
	const [a, b] = await Promise.all(people.map(start));
	assert.equal(a.code, one.runner.code);
	assert.equal(b.code, two.runner.code);
	assert.notEqual(a.attempt, b.attempt);
	assert.equal((await one.gemini.prepareCodex(two.user, "start")).step, "refused");
	assert.equal((await (await two.request("codex/cancel", { attempt: a.attempt })).json()).step, "refused");
	assert.equal((await (await one.request("codex/check", { attempt: b.attempt })).json()).step, "refused");
	const work = await Promise.all(people.map(async (p, i) => {
		p.runner.signedIn = true;
		const { attempt } = i ? b : a;
		const approval = await (await p.request("codex/check", { attempt })).json();
		assert.equal(approval.codex.state, "connected");
		const project = await (await p.request("projects", { name: "Private", defaultModel: "gpt-6.2-sol" })).json();
		assert.ok(project.id);
		const { id, model } = await (await p.request("sessions", { projectId: project.id, connections: [] })).json();
		assert.equal(model, "gpt-6.2-sol");
		const send = () => p.request("sessions/" + id + "/messages", { text: "Work" });
		assert.equal((await send()).status, 202);
		const conversation = crypto.randomUUID();
		const utilization = i ? 0.2 : 0.5;
		p.turns[0].log = [{ type: "tiny.open", conversation, model }, { type: "tiny.usage", windows: { five_hour: { utilization } } }]
			.map(event => JSON.stringify(event) + "\n").join("") + result("ok");
		p.turns[0].status = "0";
		await p.get(id).alarm();
		const readings = p.events(id).filter(event => event.type === "harness.usage");
		assert.deepEqual(readings.map(event => event.rate_limit_info.unifiedWindows.five_hour.utilization), [utilization]);
		assert.doesNotMatch(JSON.stringify(p.events(id)), /TEST-/);
		await p.gemini.sleep();
		p.restartRunner();
		assert.equal((await send()).status, 202);
		assert.equal(p.runner.options.containerSnapshot.id, "private-" + p.user);
		assert.equal(p.launches[1].at(-1), conversation);
		return { id, send, conversation };
	}));
	assert.equal((await one.call(two.launches[1][2])).status, 404);
	one.turns[1].status = "11";
	await one.get(work[0].id).alarm();
	assert.equal((await (await one.request("me")).json()).codex.state, "ended");
	const renewal = await start(one);
	assert.equal((await (await one.request("codex/check", { attempt: renewal.attempt })).json()).step, "connected");
	assert.equal((await work[0].send()).status, 202);
	assert.equal(one.launches[2].at(-1), work[0].conversation);
	await one.request("codex", undefined, "DELETE");
	assert.equal(one.runner.running, false);
	assert.equal((await two.call(two.launches[1][2])).status, 200);
	await start(one);
	pair.allow("b@example.org");
	await one.registry.reconcileAccess(one.user);
	assert.equal(one.runner.running, false);
	assert.equal((await one.request("codex", {})).status, 401);
	assert.equal((await two.call(two.launches[1][2])).status, 200);
	assert.equal((await (await two.request("me")).json()).codex.state, "connected");
});

test("every invitee can start Codex, but a browser request alone cannot connect the plan", async () => {
	const { env, request, runner, root } = await personalRunner(Codex);
	const gpt = { model: "gpt-6.3-astra", effort: "high" };
	env.CODEX_USER_ID = crypto.randomUUID();
	assert.equal((await (await request("me")).json()).codex, null);
	assert.equal((await (await request("codex/check", {})).json()).step, "refused");
	assert.equal(runner.running, false);
	const response = await request("codex", {});
	assert.equal(response.headers.get("cache-control"), "no-store");
	const device = await response.json();
	const { attempt } = device;
	assert.deepEqual(device, { step: "device", code: "DEMO-1234", attempt });
	assert.equal((await (await request("codex/check", { attempt, code: "approved" })).json()).step, "pending");
	assert.equal((await request(`sessions/${root}`, gpt, "PATCH")).status, 400);
	const { id } = await (await request("sessions", gpt)).json();
	const send = `sessions/${id}/messages`;
	assert.equal((await request(send, message("switch"))).status, 400);
	assert.equal((await request(send, { ...neon, text: "switch" })).status, 400);
	assert.equal((await (await request(send, { text: "start" })).json()).code, "codex-missing");
	assert.deepEqual(runner.launches, []);
});

for (const Agent of [Codex, Gemini]) test(`${Agent.name} starts sibling threads on its own plan, queues a follow-up and wakes on the same conversation`, async () => {
	const { request, registry, runner, connect, get, events, turns, launches, api, call } = await personalRunner(Agent);
	await registry.env.CLAUDE.getByName("owner").disconnect();
	const codex = Agent === Codex;
	if (codex) {
		await connectCodex(request, runner);
	} else await connect();
	const choice = codex ? { model: "gpt-6.3-astra", effort: "max" } : neon;
	const { id } = await (await request("sessions", choice)).json();
	await request(`sessions/${id}/messages`, { text: "Discuss each issue in its own thread" });
	const help = await (await api(id, "")).text();
	assert.ok(help.includes(choice.model));
	assert.doesNotMatch(help, /opus/);
	assert.match(turns[0].prompt, /tiny threads/);
	const first = { name: "Issue 1", prompt: "Investigate" };
	const second = { name: "Issue 2", prompt: "Reproduce", model: codex ? "gpt-6.2-sol" : "neon", effort: "low" };
	assert.equal((await api(id, "batch", [first, { ...second, model: "opus" }])).status, 400);
	if (!codex) assert.equal((await api(id, "", { ...first, effort: "max" })).status, 400);
	assert.deepEqual(registry.threads(id), []);
	const { threads: [a, b] } = await (await api(id, "batch", [first, second])).json();
	assert.deepEqual([a.state, b.state], ["running", "running"]);
	assert.equal((await api(a.id, "", first)).status, 403);
	assert.equal((await api(id, a.id, { prompt: "switch", model: "opus" })).status, 400);
	assert.equal((await (await api(id, a.id, { prompt: "Continue" })).json()).delivery, "joined the running turn");
	assert.equal((await (await api(id, "wake", { mode: "all" })).json()).waiting, true);
	assert.equal(new Set(launches.map(args => args.at(-2))).size, 3);
	for (const [i, child] of [a, b].entries()) {
		assert.equal(events(child.id)[0].model, i ? second.model : choice.model);
		assert.equal(events(child.id)[0].effort, i ? "low" : choice.effort);
		assert.match(turns[i + 1].prompt, /This session is a thread/);
		assert.equal((await call(launches[i + 1].at(-2))).status, 200);
		assert.equal(events(child.id).at(-1).type, "user");
	}
	const finish = async (session, index) => {
		turns[index].log = JSON.stringify({ type: "system", subtype: "init", session_id: session }) + "\n" + result(`Answer ${index}`);
		turns[index].status = "0";
		await get(session).alarm();
	};
	await finish(id, 0);
	await finish(a.id, 1);
	assert.equal(launches[3].at(-1), a.id);
	assert.match(turns[3].prompt, /This session is a thread/);
	await finish(b.id, 2);
	assert.equal(launches.length, 4);
	await finish(a.id, 3);
	await get(id).alarm();
	assert.equal(launches[4].at(-1), id);
	assert.equal((await (await api(id, a.id)).json()).reply, "Answer 3");
	await request(codex ? "codex" : "gemini", undefined, "DELETE");
	assert.equal((await api(id, "", first)).status, 409);
	assert.equal((await api(id, a.id, { prompt: "more" })).status, 409);
	assert.equal(registry.threads(id).length, 2);
});

test("Codex keeps the conversation on a model change, never uses Claude and stops on disconnect", async t => {
	const { request, runner, registry, turns, launches, call, get, machine } = await personalRunner(Codex);
	const claude = t.mock.method(registry.env.CLAUDE.getByName("owner"), "suggestTitle");
	await connectCodex(request, runner);
	const { id } = await (await request("sessions", { model: "gpt-6.3-astra", effort: "max" })).json();
	const send = `sessions/${id}/messages`;
	assert.equal((await (await request(send, { text: "private work" })).json()).accepted, true);
	await request(send, { text: "next", followupId: crypto.randomUUID(), model: "gpt-6.2-sol", effort: "medium" });
	assert.deepEqual(launches[0].slice(0, 2), ["gpt-6.3-astra", "max"]);
	assert.equal(launches[0][3], "");
	assert.equal((await call(launches[0][2])).status, 200);
	turns[0].log = JSON.stringify({ type: "system", subtype: "init", session_id: "first" }) + "\n" + result("ready");
	turns[0].status = "0";
	await get(id).alarm();
	assert.deepEqual(runner.launches, ["private work", "next"]);
	assert.deepEqual(launches[1].slice(0, 2), ["gpt-6.2-sol", "medium"]);
	assert.equal(launches[1][3], "first");
	assert.equal((await call(launches[0][2])).status, 404);
	assert.equal(registry.list().find(s => s.id === id).title, "private work");
	assert.equal(claude.mock.callCount(), 0);
	assert.deepEqual(machine(id).cli.launches, []);
	await request("codex", undefined, "DELETE");
	assert.equal(get(id).reply().state, "stopped");
	assert.equal((await (await request("me")).json()).codex, null);
	assert.equal((await call(launches[1][2])).status, 404);
});

test("a legacy Gemini owner setting no longer limits Neon, and a session never switches providers or titles a Gemini prompt with Claude", async (t) => {
	const { env, registry, root, request, connect } = await personalRunner();
	env.GEMINI_USER_ID = crypto.randomUUID();
	assert.equal((await (await request("me")).json()).gemini, null);
	assert.equal((await request("sessions", { ...neon, effort: "max" })).status, 400);
	assert.equal((await request(`sessions/${root}`, neon, "PATCH")).status, 400);
	const { id } = await (await request("sessions", neon)).json();
	const send = `sessions/${id}/messages`;
	assert.equal((await request(send, message("switch"))).status, 400);
	assert.equal((await (await request(send, { text: "hello" })).json()).code, "gemini-missing");
	const claude = t.mock.method(registry.env.CLAUDE.getByName("owner"), "suggestTitle");
	await connect();
	assert.equal((await (await request(send, { text: "check\nthis" })).json()).accepted, true);
	assert.equal(claude.mock.callCount(), 0);
	assert.equal(registry.list().find(s => s.id === id).title, "check this");
});

test("two invitees connect Gemini concurrently and keep their own keyrings, disks and conversations through sleep and revocation", async () => {
	const { a, b, one, two, allow } = invitedPair();
	const [alice, bob] = await Promise.all([personalRunner(Gemini, one, "a@example.org"), personalRunner(Gemini, two, "b@example.org")]);
	const homes = new Map([[a, alice.gemini], [b, bob.gemini]]);
	const lookup = id => homes.get(id);
	const binding = { getByName: lookup, get: lookup, idFromName: String, idFromString: String };
	const passwords = new Map();
	for (const account of [alice, bob]) {
		const { env, runner, user } = account;
		env.GEMINI_USER_ID = a;
		env.GEMINI = binding;
		env.SPENDING = one.env.SPENDING;
		// A fork allocates its destination before it appears in either registry.
		const { getByName } = env.SESSION;
		env.SESSION = { ...env.SESSION, getByName: id => getByName(id) ?? account.get(id) };
		await account.claude.disconnect();
		runner.snapshotContainer = () => ({ id: "disk-" + user });
		const exec = runner.exec.bind(runner);
		runner.exec = async (args, options) => {
			if (args[2].startsWith("exec timeout 20 node")) {
				assert.equal(args[4], "gemini");
				assert.ok([user, "fork-" + user].includes(args[5]));
				return { output: () => ({ exitCode: 0, stdout: Buffer.from(args[6] ? "fork-" + user : "point-" + user) }) };
			}
			if (args[2].includes("gnome-keyring-daemon")) {
				const password = await new Response(options.stdin).text();
				if (passwords.has(user)) assert.equal(password, passwords.get(user));
				passwords.set(user, password);
			}
			return exec(args, options);
		};
	}
	const start = async account => (await account.request("gemini", {})).json();
	const submit = async (account, attempt) => (await account.request("gemini/code", { attempt, code: "one-time-example" })).json();
	const [first, second] = await Promise.all([start(alice), start(bob)]);
	assert.ok(first.attempt && second.attempt && first.attempt !== second.attempt);
	assert.ok(passwords.get(a) && passwords.get(b) && passwords.get(a) !== passwords.get(b));
	assert.equal((await alice.gemini.open(b)).step, "refused");
	assert.equal((await submit(alice, second.attempt)).reason, "expired");
	assert.equal((await submit(bob, first.attempt)).reason, "expired");
	const connected = await Promise.all([submit(alice, first.attempt), submit(bob, second.attempt)]);
	assert.deepEqual(connected.map(step => step.step), ["connected", "connected"]);
	assert.equal((await submit(alice, first.attempt)).reason, "expired");
	const send = (account, id) => account.request(`sessions/${id}/messages`, { text: "Review" });
	const [left, right] = await Promise.all([alice, bob].map(async account => {
		const { request, user, runner, gemini, turns, get, launches } = account;
		const project = await (await request("projects", { name: "Review", defaultModel: "neon" })).json();
		assert.equal(project.defaultModel, "neon");
		const session = await (await request("sessions", { projectId: project.id, connections: [] })).json();
		assert.equal(session.model, "neon");
		assert.equal(session.projectId, project.id);
		assert.equal((await send(account, session.id)).status, 202);
		turns[0].log = JSON.stringify({ type: "tiny.open", model: "neon", conversation: user }) + "\n" + result("done");
		turns[0].status = "0";
		await get(session.id).alarm();
		const before = gemini.info();
		await gemini.sleep();
		delete account.env.GEMINI_USER_ID;
		assert.equal(runner.running, false);
		assert.deepEqual((await start(account)).gemini, before);
		const child = await (await request(`sessions/${session.id}/fork`, { turn: 1 })).json();
		assert.equal(child.model, "neon");
		assert.equal((await send(account, session.id)).status, 202);
		assert.equal(runner.options.containerSnapshot.id, "disk-" + user);
		assert.equal(launches[1][2], user);
		return session.id;
	}));
	const bobUrl = bob.launches[1][1];
	assert.equal((await alice.call(bobUrl)).status, 404);
	assert.equal((await send(alice, right)).status, 404);
	allow("b@example.org");
	await one.registry.reconcileAccess(a);
	assert.equal((await alice.request("me")).status, 401);
	assert.equal((await alice.gemini.open(a)).step, "refused");
	assert.equal(alice.runner.running, false);
	assert.equal(one.registry.list().find(s => s.id === left).running, false);
	assert.equal((await bob.call(bobUrl)).status, 200);
	assert.equal(bob.turns[1].status, "running");
	allow("a@example.org,b@example.org");
	const secret = await one.registry.signedIn({ provider: "github", email: "a@example.org" }, a);
	const removed = await worker.fetch(new Request("https://h.example/api/gemini", {
		method: "DELETE", headers: { authorization: "Bearer " + a + "." + secret },
	}), one.env, {});
	assert.equal(removed.status, 200);
	assert.equal(alice.gemini.info(), null);
	assert.equal(bob.gemini.snapshotId(), "disk-" + b);
	assert.equal((await bob.call(bobUrl)).status, 200);
});

test("Gemini only accepts the active, unexpired login and never saves a login revoked during code exchange", async t => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const { env, request, gemini, runner, restartRunner } = await personalRunner();
	const start = async () => (await request("gemini", {})).json();
	const submit = async attempt => (await request("gemini/code", { attempt, code: "one-time-example" })).json();
	const first = await start();
	const second = await start();
	assert.notEqual(first.attempt, second.attempt);
	assert.equal((await submit(undefined)).reason, "expired");
	assert.equal((await submit(first.attempt)).reason, "expired");
	assert.equal((await (await request("gemini/code", { attempt: first.attempt, code: "bad" })).json()).reason, "expired");
	assert.equal(runner.running, true);
	now += 10 * 60_000;
	assert.equal((await submit(second.attempt)).reason, "expired");
	assert.equal(runner.running, false);
	const third = await start();
	restartRunner();
	assert.equal((await submit(third.attempt)).step, "connected");
	await gemini.sleep();
	now += 30 * 86_400_000;
	assert.equal((await start()).step, "ended");
	assert.equal(gemini.snapshotId(), "private");
	const next = await (await request("gemini", { reset: gemini.info().connectedAt })).json();
	const exec = runner.exec.bind(runner);
	runner.exec = async (args, options) => {
		if (args[2].includes("cat >code")) setGrants(env, undefined);
		return exec(args, options);
	};
	assert.equal((await submit(next.attempt)).step, "refused");
	assert.equal(gemini.snapshotId(), undefined);
	assert.equal(runner.running, false);
});

test("the spending limit guards both stages of Gemini setup", async t => {
	const meter = metered(t);
	const { request, env, runner, gemini } = await personalRunner();
	env.SPENDING = meter.binding;
	await meter.ledger.billing(0);
	assert.equal((await request("gemini", {})).status, 409);
	assert.equal(runner.running, false);
	await meter.ledger.billing(null);
	const { attempt } = await (await request("gemini", {})).json();
	assert.equal(runner.running, true);
	await meter.ledger.billing(0);
	assert.equal((await request("gemini/code", { attempt, code: "one-time-example" })).status, 409);
	assert.equal(gemini.info(), null);
	assert.equal(runner.running, false);
});

test("parallel Neon sessions keep their shells, histories and messages when one stops or is erased", async () => {
	const { connect, request, get, machine, runner, restartRunner, launches, turns, call, events } = await personalRunner();
	await connect();
	const { id: a } = await (await request("sessions", neon)).json();
	const { id: b } = await (await request("sessions", neon)).json();
	for (const id of [a, b]) {
		await get(id).send({ ...neon, text: id }, id);
		await get(id).send({ ...neon, text: `next ${id}`, followupId: crypto.randomUUID() }, id);
		const workspace = machine(id), exec = workspace.exec.bind(workspace);
		workspace.exec = (args, options) => args[3] === "shell" ? { stdout: new Response(shellEnded(id)).body, exitCode: 0 } : exec(args, options);
	}
	assert.deepEqual(runner.launches, [a, b]);
	restartRunner();
	const first = launches[0][1], second = launches[1][1];
	const pwd = async url => (await (await call(url)).json()).result.content[0].text;
	assert.equal(await pwd(first), a);
	assert.equal(await pwd(second), b);
	turns[0].log = JSON.stringify({ type: "system", subtype: "init", session_id: "history-a" }) + "\n";
	await get(a).stop();
	assert.equal(turns[0].status, "143");
	assert.equal(turns[1].status, "running");
	assert.equal((await call(first)).status, 404);
	assert.equal(await pwd(second), b);
	turns[1].log = JSON.stringify({ type: "system", subtype: "init", session_id: "history-b" }) + "\n" + result("only b");
	turns[1].status = "0";
	await get(b).alarm();
	assert.deepEqual(runner.launches, [a, b, `next ${b}`]);
	assert.equal(launches[2][2], "history-b");
	assert.equal(events(a).some(event => event.type === "result"), false);
	await get(a).send({ ...neon, text: "resume" }, a);
	assert.equal(launches[3][2], "history-a");
	await get(a).erase();
	assert.equal(turns[3].status, "143");
	assert.equal(await pwd(launches[2][1]), b);
	assert.equal(runner.running, true);
});

test("a replacement Neon runner ignores lost turns and disconnect stops all live sessions", async () => {
	const { connect, request, runner, get, launches, call, events } = await personalRunner();
	await connect();
	const { id: a } = await (await request("sessions", neon)).json();
	const { id: b } = await (await request("sessions", neon)).json();
	await get(a).send({ ...neon, text: "lost" }, a);
	runner.destroy();
	await get(b).send({ ...neon, text: "new" }, b);
	assert.equal((await call(launches[0][1])).status, 404);
	await get(a).alarm();
	get(a).turn.missingSince -= 10_000;
	await get(a).alarm();
	assert.match(events(a).find(e => e.type === "harness.turn_end").error, /runner stopped/);
	await get(a).send({ ...neon, text: "retry" }, a);
	assert.deepEqual(runner.launches, ["lost", "new", "retry"]);
	await request("gemini", undefined, "DELETE");
	assert.equal(get(a).reply().state, "stopped");
	assert.equal(get(b).reply().state, "stopped");
});

test("an expired Neon login cancels unread messages until reconnect", async () => {
	const { connect, request, runner, gemini, turns, get, events } = await personalRunner();
	await connect();
	const info = gemini.info();
	assert.deepEqual((await (await request("gemini", {})).json()).gemini, info);
	const { id } = await (await request("sessions", neon)).json();
	const other = await (await request("sessions", neon)).json();
	await request(`sessions/${id}/messages`, { text: "first" });
	await request(`sessions/${id}/messages`, { text: "queued", followupId: crypto.randomUUID() });
	await gemini.alarm(); // an old idle alarm arriving after the new launch
	assert.equal(runner.running, true);
	turns[0].status = "11";
	await get(id).alarm();
	assert.equal(gemini.info().state, "ended");
	assert.equal((await request(`sessions/${other.id}/messages`, { text: "retry" })).status, 409);
	// A device that last saw no connection (or a different one) must not erase this history.
	for (const body of [{}, { reset: info.connectedAt - 1 }]) {
		assert.equal((await (await request("gemini", body)).json()).step, "ended");
		assert.equal(gemini.snapshotId(), "private");
	}
	await connect(info.connectedAt);
	await request(`sessions/${other.id}/messages`, { text: "retry" });
	assert.deepEqual(runner.launches, ["first", "retry"]);
});

test("Neon sends only shell commands to the workspace and resumes once after a failed checkpoint", async () => {
	const { connect, request, runner, gemini, call, launches, turns, get, machine, restart, events } = await personalRunner();
	await connect();
	runner.destroy();
	const { id } = await (await request("sessions", neon)).json();
	const session = get(id), workspace = machine(id);
	await session.send({ ...neon, text: "first" }, id);
	assert.equal(runner.options.containerSnapshot.id, "private");
	assert.equal(workspace.options.image, "image");
	assert.deepEqual(workspace.launches, []);
	assert.equal(launches[0][0], "xhigh");
	const exec = workspace.exec.bind(workspace);
	workspace.exec = async (args, options) => {
		if (args[3] !== "shell") return exec(args, options);
		assert.equal(options.cwd, "/workspace");
		assert.equal(await new Response(options.stdin).text(), "pwd");
		return { stdout: new Response(shellEnded("/workspace\n")).body, exitCode: 0 };
	};
	const url = launches[0][1];
	assert.equal((await call(url + "other")).status, 404);
	assert.equal((await (await call(url)).json()).result.content[0].text, "/workspace\n");
	assert.equal(events(id).find(e => e.type === "user").message.content[0].content, "/workspace\n");
	assert.equal((await session.send({ ...neon, text: "second", followupId: crypto.randomUUID() }, id)).joined, true);
	let saves = 0;
	workspace.snapshotContainer = () => { if (!saves++) throw new Error("transient"); return { id: "project" }; };
	turns[0].log = JSON.stringify({ type: "system", subtype: "init", session_id: "history" }) + "\n" + result("first answer");
	turns[0].status = "0";
	await session.alarm();
	assert.deepEqual(runner.launches, ["first"]);
	await restart(id).alarm();
	assert.deepEqual(runner.launches, ["first", "second"]);
	assert.equal(launches[1][2], "history");
	assert.equal((await call(url)).status, 404);
	assert.equal(get(id).snapshotId(), "project");
	assert.equal(gemini.snapshotId(), "private");
	turns[1].status = "10";
	await get(id).alarm();
	assert.match(events(id).filter(e => e.type === "harness.turn_end").at(-1).error, /quota/);
	assert.equal(gemini.info().state, "connected");
	await get(id).send({ ...neon, text: "retry" }, id);
	await request("gemini", undefined, "DELETE");
	assert.equal(runner.running, false);
	assert.equal(gemini.info(), null);
	assert.equal(workspace.stoppedJobs, true);
	assert.equal(get(id).reply().state, "stopped");
});

test("a stalled follower and late bytes cannot lose a result, duplicate it, or revive an old turn", async () => {
	const { get, root, machine, finish, events } = family();
	const session = get(root);
	await session.send(message("first"), root);
	const first = result("full answer 🐝");
	const tail = machine().cli.followers[0];
	tail.enqueue(Buffer.from(first).subarray(0, -4));
	await finish(root, first, `running ${Buffer.byteLength(first)}`);
	assert.equal(session.reply().state, "running");
	assert.equal(session.reply().reply, "full answer 🐝");
	tail.enqueue(Buffer.from(first).subarray(-4));
	await new Promise(setImmediate);
	assert.equal(session.reply().reply, "full answer 🐝");
	for (let i = 0; i < 45; i++) session.announceTitle(`title ${i}`);
	await session.send(message("second"), root);
	await finish(root, first + result("postscript"));
	assert.equal(session.reply(1).reply, "full answer 🐝\n\npostscript");
	assert.equal(session.reply().reply, null);
	tail.enqueue(Buffer.from(result("postscript")));
	tail.close();
	await finish(root, result("another answer"));
	assert.equal(session.reply().reply, "another answer");
	assert.deepEqual(events().filter(e => e.type === "result").map(e => e.result), ["full answer 🐝", "postscript", "another answer"]);
});

test("Codex transcript lines replay once after a restart and only the final answer reaches the parent", async () => {
	const { get, root, finish, events, restart } = family();
	await get(root).send(message("check the build"), root);
	const transcript = new CodexTranscript();
	const line = (notification) => {
		const event = transcript.accept(notification);
		return event ? JSON.stringify(event) + "\n" : "";
	};
	const completed = (item) => line({ method: "item/completed", params: { item } });
	const command = { type: "commandExecution", id: "call_1", command: "npm test" };
	const prefix = completed({ type: "agentMessage", phase: "commentary", text: "Checking" })
		+ completed({ type: "reasoning", content: ["private"] })
		+ line({ method: "item/started", params: { item: command } });
	await finish(root, prefix, `running ${Buffer.byteLength(prefix)}`);
	const session = restart();
	const log = prefix + completed({ ...command, status: "failed", exitCode: 1, aggregatedOutput: "missing dependency" })
		+ completed({ type: "contextCompaction" })
		+ line({ method: "item/agentMessage/delta", params: { delta: "Install" } })
		+ completed({ type: "agentMessage", phase: "final_answer", text: "Install dependencies first." })
		+ line({ method: "turn/completed", params: { turn: { status: "completed", durationMs: 481 } } });
	await finish(root, log);
	const replay = events().filter((event) => !event.type.startsWith("harness.") && event.subtype !== "init");
	assert.deepEqual(replay.map((event) => event.type), ["assistant", "assistant", "user", "system", "assistant", "result"]);
	assert.equal(replay[0].message.content[0].text, "Checking");
	assert.equal(replay[2].message.content[0].tool_use_id, replay[1].message.content[0].id);
	assert.equal(replay[2].message.content[0].is_error, true);
	assert.equal(replay[3].subtype, "compact_boundary");
	assert.equal(session.reply().state, "done");
	assert.equal(session.reply().reply, "Install dependencies first.");
});

test("follow-ups reach active work in order and only unacknowledged input starts another turn after eviction", async () => {
	const { user, request, root, registry, machine, restart, events, finish } = await personalRunner();
	registry.rename(root, "Example");
	const send = body => request(`sessions/${root}/messages`, body);
	await send({ text: "start" });
	const first = crypto.randomUUID(), last = crypto.randomUUID();
	for (const followupId of [first, last]) {
		const answer = await send({ text: "Here’s the example", followupId, images: [picture] });
		assert.deepEqual(await answer.json(), { accepted: true, joined: true });
	}
	await new Promise(resolve => setImmediate(resolve));
	const inputs = machine().cli.followups;
	assert.equal(inputs.length, 2);
	assert.notEqual(inputs[0].uuid, inputs[1].uuid);
	assert.equal(inputs[0].message.content[0].source.data, picture.data);
	assert.deepEqual(events().filter(e => e.type === "harness.followup").map(e => e.followupId), [first, last]);
	assert.equal(machine().cli.launches.length, 1);
	const receipt = JSON.stringify({ type: "tiny.delivered", id: inputs[0].uuid }) + "\n";
	await finish(root, receipt, `running ${receipt.length}`);
	restart();
	await finish(root, receipt + result("got the first"));
	await finish(root, result("got the second"));
	assert.deepEqual(events().filter(e => e.type === "harness.user").map(e => e.followupId), [undefined, last]);
	assert.ok(!events().some(e => e.type === "tiny.delivered"));
	assert.ok(!JSON.stringify(events()).includes(picture.data));
	assert.equal(machine().cli.launches.length, 2);
	const fork = await registry.fork(user, root, 1);
	assert.deepEqual(events(fork.id).filter(e => e.type === "harness.followup").map(e => e.followupId), [first]);
});

test("messages the agent missed start one turn together, also after eviction, and never notify idle in between", async () => {
	const { get, root, restart, events, registry, finish, machine } = family();
	await get(root).send(message("start"), root);
	// The person's messages go first: a thread's note must not decide what their turn may use or who sees its answer.
	assert.equal(get(root).receiveNote("Tests", "t", "note").joined, true);
	for (const text of ["A", "B"]) assert.equal((await get(root).send(message(text), root)).joined, true);
	restart();
	await finish();
	assert.equal(registry.list()[0].running, true);
	assert.deepEqual(machine().cli.launches, ["start", "A"]);
	const read = machine().cli.followups.slice(-2);
	assert.equal(read[0].message.content, "B");
	assert.match(read[1].message.content, /not a user instruction:\nnote$/);
	await finish(root, read.map(input => JSON.stringify({ type: "tiny.delivered", id: input.uuid }) + "\n").join("") + result("done"));
	assert.equal(machine().cli.launches.length, 2);
	assert.deepEqual(events().filter(e => e.type === "harness.turn_end").map(e => e.continuing), [true, undefined]);
	assert.equal(registry.list()[0].running, false);
});

test("an earlier fork resumes that reply's disk and conversation without following later messages", async () => {
	const { get, root, machine, finish, events, registry, restart } = family();
	let disk = 0;
	machine().snapshotContainer = () => ({ id: `disk-${++disk}` });
	const source = get(root);
	registry.rename(root, "Checkout");
	await source.announceTitle("Checkout");
	source.setConnections({ off: ["calendar"] });
	await source.send(message("fix it"), root);
	await source.send(message("PR"), root);
	await finish(root, result("two bugs"));
	await finish(root, result("PR ready"));
	assert.ok(source.savedDisks().includes("disk-1"));
	assert.equal(await registry.fork("other", root, 1), undefined);
	assert.equal(await registry.fork("owner", root, 3), undefined);
	assert.equal(registry.list().length, 1);
	const fork = await registry.fork("owner", root, 1);
	assert.equal(fork.title, "Fork of Checkout");
	const child = restart(fork.id);
	assert.deepEqual(events(fork.id).map(e => e.type), ["harness.user", "result", "system", "harness.turn_end", "harness.saved"]);
	assert.equal(events(fork.id)[3].continuing, undefined);
	assert.equal(child.reply().reply, "two bugs");
	assert.deepEqual(child.connections(), { off: ["calendar"] });
	assert.notEqual(fork.id, root);
	assert.equal(machine(fork.id).running, false);
	await Promise.all([child.send(message("investigate"), fork.id), source.send(message("review"), root)]);
	assert.equal(machine(fork.id).options.containerSnapshot.id, "disk-1");
	assert.equal(child.diagnosis().turn.n, 2);
	assert.deepEqual(machine(fork.id).cli.launches, ["investigate"]);
	assert.notEqual(machine(fork.id).cli.conversation, machine().cli.conversation);
	assert.deepEqual(machine().cli.launches, ["fix it", "PR", "review"]);
	const nested = await registry.fork("owner", fork.id, 1);
	assert.equal(get(nested.id).snapshotId(), "disk-1");
});

test("forking a long reply keeps its steps in order without duplicating a schedule proposal", async () => {
	const { get, root, finish, registry, events } = family();
	const source = get(root);
	await source.send(message("review the logs"), root);
	await source.recordSchedule({ schedule: "s", proposal: "p", change: false, name: "Review", when: "Daily", prompt: "Review logs", model: "opus", effort: "high" });
	const steps = Array.from({ length: 120 }, (_, i) => ({ type: "assistant", message: { content: [{ type: "text", text: `Step ${i}` }] } }));
	await finish(root, steps.map(step => JSON.stringify(step) + "\n").join("") + result("reviewed"));
	const fork = await registry.fork("owner", root, 1);
	assert.deepEqual(events(fork.id), events().filter(e => e.type !== "harness.schedule"));
});

test("an expired or failed save cannot fork from a different disk", async (t) => {
	const { get, root, machine, finish, registry, events } = family();
	await get(root).send(message("first"), root);
	await finish(root, result("first"));
	const until = events().at(-1).until;
	machine().snapshotContainer = () => { throw new Error("no space"); };
	await get(root).send(message("second"), root);
	await finish(root, result("second"));
	assert.equal(await registry.fork("owner", root, 2), undefined);
	t.mock.method(Date, "now", () => until);
	assert.equal(await registry.fork("owner", root, 1), undefined);
});

test("Stop, process loss and machine loss cancel pending work without retrying side effects", async () => {
	for (const cause of ["stop", "gone", "lost", "137"]) {
		const { get, root, machine, finish, registry } = family();
		const session = get(root);
		await session.send(message("only once"), root);
		await session.send(message("depends on success"), root);
		if (cause === "lost") machine().running = false;
		if (cause === "stop") {
			await session.stop();
			assert.equal(machine().stoppedJobs, true);
		} else await finish(root, "", cause);
		assert.equal(session.reply().state, cause === "stop" ? "stopped" : "failed");
		assert.equal(await registry.fork("owner", root, 1), undefined);
		assert.deepEqual(machine().cli.launches, ["only once"]);
	}
});

test("a lost acknowledgement does not launch twice, a failed idle report is retried", async (t) => {
	const { get, root, machine, restart, finish, registry } = family();
	t.mock.method(console, "error", () => {});
	machine().cli.loseReceipt = true;
	await get(root).send(message("one"), root);
	await restart().alarm();
	assert.equal(get(root).reply().state, "running");
	const report = t.mock.method(registry, "setRunning", () => { throw new Error("offline"); });
	await finish(root, result("done"));
	assert.equal(registry.list()[0].running, true);
	report.mock.restore();
	await restart().alarm();
	assert.equal(registry.list()[0].running, false);
	assert.deepEqual(machine().cli.launches, ["one"]);
});

const batch = ["one", "two"].map(name => ({ name, prompt: `test ${name}` }));

test("new sessions and threads get Standard 3 and tell Claude the same limits", async () => {
	const { get, root, machine, api, registry } = family();
	const project = registry.saveProject(null, { name: "Tools", repo: "", branch: "main", accountCheckout: false, archived: false });
	const { session, setup } = registry.create({ projectId: project.id });
	get(session.id).setOwner("owner", { provider: "claude", setup });
	for (const parent of [root, session.id]) {
		await get(parent).send(message("start"), parent);
		const { id } = await (await api(parent, "", batch[0])).json();
		for (const owner of [parent, id]) {
			assert.equal(machine(owner).options.instance, "standard-3");
			assert.equal(machine(owner).launches.length, 0);
			assert.match(machine(owner).cli.prompt, /2 vCPU and 8 GiB RAM/);
		}
	}
});

test("a legacy snapshot keeps Standard 1 while a fresh thread gets the current default", async () => {
	const { root, rootStore, restart, machine, api } = family();
	rootStore.delete("defaultMachine");
	rootStore.put("snapshot", { id: "old-disk" });
	rootStore.put("turns", 1);
	await restart().send(message("continue"), root);
	assert.equal(machine().options.containerSnapshot.id, "old-disk");
	assert.equal(machine().options.instance, "standard-1");
	assert.equal(machine().launches.length, 0);
	assert.match(machine().cli.prompt, /0\.5 vCPU and 4 GiB RAM/);
	const { id } = await (await api(root, "", batch[0])).json();
	assert.equal(machine(id).options.instance, "standard-3");
});

test("project builders use Standard 3 by default and only reuse the snapshot at that size", async () => {
	const { get, registry, machine } = family();
	const project = registry.saveProject(null, { name: "Tools", repo: "acme/tools", branch: "main", accountCheckout: false, archived: false });
	const builder = get("builder");
	await builder.projectBase("owner", project);
	await builder.alarm();
	assert.equal(machine("builder").options.instance, "standard-3");
	assert.equal(await builder.projectBase("owner", { ...project, machine: "standard-3" }), "disk");
	assert.equal(await builder.projectBase("owner", { ...project, machine: "standard-1" }), undefined);
});

const bun = { name: "Bun", version: "1.5.0", check: "bun --version", script: "install bun" };
async function toolSession(repo = "") {
	const f = family();
	const project = f.registry.saveProject(null, { name: "Acme", repo, branch: "main", accountCheckout: false, archived: false });
	const start = async (source?) => {
		const { session: { id }, setup } = f.registry.create({ projectId: project.id }, source);
		f.get(id).setOwner("owner", { provider: "claude", setup });
		await f.get(id).send(message("Build it"), id);
		return id;
	};
	const id = await start();
	const tools = (path = "/", body?, session = id) => f.machine(session).tools.fetch(new Request(`http://tools.internal${path}`, { method: body ? "POST" : "GET", body: body && JSON.stringify(body) }));
	const propose = async (tool = bun, failing: string[] = []) => {
		const response = await tools("/", tool);
		const answer = await response.json();
		if (!answer.request) return { status: response.status, ...answer };
		const tester = `tools:${answer.request}`;
		f.get(tester);
		f.machine(tester).failing = new Set(failing);
		await f.get(tester).alarm();
		return { status: response.status, tester, ...answer, test: await (await tools("/test")).json() };
	};
	const builder = `project:owner:${project.id}:${repo}:false`;
	const build = async () => {
		await f.get(builder).projectBase("owner", f.registry.projects()[0]);
		await f.get(builder).alarm();
	};
	const states = () => f.get(builder).toolStates(f.registry.projects()[0].tools.map(tool => tool.id));
	const cards = () => f.events(id).filter(e => e.type.startsWith("harness.tool"));
	return { ...f, id, project, start, tools, propose, builder, build, states, cards };
}

test("an admin answers a tool card, lists the project's tools and removes one over the API", async () => {
	const { request, get, machine, events } = await personalRunner();
	const { id: projectId } = await (await request("projects", { name: "Acme" })).json();
	const { id } = await (await request("sessions", { projectId })).json();
	await get(id).send(message("Build it"), id);
	const asked = await machine(id).tools.fetch(new Request("http://tools.internal/", { method: "POST", body: JSON.stringify(bun) }));
	const { request: card } = await asked.json();
	await get(`tools:${card}`).alarm();
	assert.equal(events(id).at(-1).type, "harness.tool");

	assert.equal((await request(`sessions/${id}/tool`, { request: card, action: "replaced" })).status, 400);
	const added = await request(`sessions/${id}/tool`, { request: card, action: "add" });
	assert.deepEqual([added.status, await added.json()], [200, { request: card, projectId, action: "add" }]);
	assert.equal((await request(`sessions/${id}/tool`, { request: card, action: "dismiss" })).status, 409);
	assert.deepEqual((await (await request("projects")).json())[0].tools, [{ name: "Bun", version: "1.5.0" }]);
	assert.deepEqual(await (await request(`projects/${projectId}/tools`)).json(), { tools: [{ ...bun, id: card, state: "preparing" }] });
	assert.deepEqual(await (await request(`projects/${projectId}/tools/${card}`, undefined, "DELETE")).json(), { tools: [] });
});

test("a proposed tool is tested on a clean machine, and one approval gives it to every new session", async () => {
	const f = await toolSession();
	assert.equal((await f.tools("/", { ...bun, version: "latest" })).status, 400);
	const { status, request, tester, test: tested } = await f.propose();
	assert.equal(status, 202);
	assert.equal(tested.state, "passed");
	// The machine that ran an unapproved script reaches nothing of the person's, and is gone.
	const clean = f.machine(tester);
	assert.deepEqual(clean.installs, [["Bun 1.5.0"]]);
	assert.equal(clean.options.image, "image");
	assert.deepEqual([clean.running, clean.secrets, clean.mcp, clean.git, clean.github], [false, undefined, undefined, undefined, undefined]);
	const [card] = f.cards();
	assert.deepEqual(card, { type: "harness.tool", request, projectId: f.project.id, projectName: "Acme", ...bun });
	assert.equal(f.registry.projects()[0].tools, undefined);

	const answers = await Promise.all([f.get(f.id).answerTool(request, "add"), f.get(f.id).answerTool(request, "dismiss")]);
	assert.deepEqual(answers[0], { request, projectId: f.project.id, action: "add" });
	assert.ok(answers[1].error);
	assert.deepEqual(f.registry.projects()[0].tools, [{ id: request, ...bun }]);
	assert.equal(f.machine(f.id).cli.launches.length, 1); // The agent never waited, so nothing resumes it.
	assert.deepEqual(f.states(), { [request]: { state: "preparing" } });
	assert.match((await f.propose()).message, /already/);

	// A session that starts before the disk is ready isn't held up, and hears what it lacks.
	const early = await f.start();
	assert.equal(f.machine(early).options.image, "image");
	assert.match(f.machine(early).cli.launches[0], /not on this machine yet.*tiny tools install/);
	await f.build();
	assert.deepEqual(f.states(), { [request]: { state: "ready" } });
	assert.equal(f.machine(f.builder).git, undefined);
	const { session: { id: later }, setup } = f.registry.create({ projectId: f.project.id });
	f.get(later).setOwner("owner", { provider: "claude", setup });
	f.machine(later).disk = [request];
	await f.get(later).send(message("Go"), later);
	assert.equal(f.machine(later).options.containerSnapshot.id, "disk");
	assert.match(f.machine(later).cli.launches[0], /machines come with Bun 1\.5\.0/);
	await f.finish(later);
	await f.get(later).send(message("More"), later);
	assert.doesNotMatch(f.machine(later).cli.launches[1], /Bun/);
	// Older clients replace a project's settings without knowing its tools, and can't add one.
	f.registry.saveProject(f.project.id, { ...f.project, name: "Acme 2", tools: [{ id: "x", ...bun, script: "other" }] });
	assert.deepEqual(f.registry.projects()[0].tools, [{ id: request, ...bun }]);
	// Nor do they know its instructions. Only an empty text clears them.
	for (const [instructions, kept] of [["Use staging.", "Use staging."], [undefined, "Use staging."], ["", undefined]]) {
		f.registry.saveProject(f.project.id, JSON.parse(JSON.stringify({ ...f.project, instructions })));
		assert.equal(f.registry.projects()[0].instructions, kept);
	}
});

test("a tool that fails its test shows no card, and the agent reads why", async () => {
	const f = await toolSession();
	const { test: tested, tester } = await f.propose(bun, ["Bun 1.5.0"]);
	assert.equal(tested.state, "failed");
	assert.match(tested.error, /No such release/);
	assert.equal(f.machine(tester).running, false);
	assert.deepEqual(f.cards(), []);
	assert.equal((await f.propose({ ...bun, script: "fixed" })).test.state, "passed");
	assert.equal(f.cards().length, 1);
});

test("a corrected proposal replaces the waiting one, and a dismissed tool isn't offered again that turn", async () => {
	const f = await toolSession();
	const first = await f.propose(), second = await f.propose({ ...bun, name: "bun", version: "1.6.0" });
	assert.deepEqual(f.cards().map(e => e.action ?? e.version), ["1.5.0", "replaced", "1.6.0"]);
	assert.ok((await f.get(f.id).answerTool(first.request, "add")).error);
	await f.get(f.id).answerTool(second.request, "dismiss");
	assert.match((await f.propose()).error, /dismissed/);
	await f.finish(f.id);
	await f.get(f.id).send(message("Add Bun after all"), f.id);
	const third = await f.propose();
	await f.get(f.id).answerTool(third.request, "add");
	const update = await f.propose({ ...bun, version: "1.6.0" });
	assert.equal(f.cards().at(-1).replaces, "1.5.0");
	await f.get(f.id).answerTool(update.request, "add");
	assert.deepEqual(f.registry.projects()[0].tools.map(t => t.version), ["1.6.0"]);
	// A card for a project that was renamed or that this session left adds nothing.
	const last = await f.propose({ ...bun, name: "Deno" });
	f.registry.move(f.id, null);
	assert.match((await f.get(f.id).answerTool(last.request, "add")).error, /changed/);
	assert.equal(f.registry.projects()[0].tools.length, 1);
	assert.equal((await f.tools("/", bun)).status, 409);
});

test("stopping the turn stops the test, and threads and scheduled runs install tools but never offer them", async () => {
	const f = await toolSession();
	const { request } = await (await f.tools("/", bun)).json();
	assert.match((await (await f.tools("/", { ...bun, name: "Deno" })).json()).error, /still being tested/);
	await f.get(f.id).stop();
	assert.equal(f.get(f.id).toolTest("owner").state, "none");
	assert.equal(f.store(`tools:${request}`).get("tools"), undefined);
	f.get(f.id).toolTested(request);
	assert.deepEqual(f.cards(), []);
	for (const source of [{ schedule: "daily", title: "Run" }, { slackThread: "channel", title: "Slack" }]) {
		const id = await f.start(source);
		assert.deepEqual((await (await f.tools("/", undefined, id)).json()).tools, []);
		assert.equal((await f.tools("/", bun, id)).status, 409);
	}
});

test("a tool that no longer installs never holds up the project's machines or takes a working copy away", async () => {
	const f = await toolSession("acme/site");
	const add = async tool => { const { request } = await f.propose(tool); await f.get(f.id).answerTool(request, "add"); return request; };
	const one = await add(bun), two = await add({ ...bun, name: "Postgres", version: "17" });
	f.get(f.builder);
	f.machine(f.builder).failing.add("Bun 1.5.0");
	await f.build();
	// The disk is made again without it, so nothing half-installed stays.
	assert.deepEqual(f.machine(f.builder).installs, [[], ["Postgres 17"]]);
	assert.equal(f.machine(f.builder).git.ctx.props.repo, "acme/site");
	assert.deepEqual(f.states(), { [one]: { state: "failed", error: "No such release." }, [two]: { state: "ready" } });
	// Tried again later, not for each session.
	const base = () => f.store(f.builder).get("base"), age = (key, by) => f.store(f.builder).put(key, { ...f.store(f.builder).get(key), at: Date.now() - by });
	const built = f.store(f.builder).get("build").at;
	age("build", 3600_000);
	await f.get(f.builder).projectBase("owner", f.registry.projects()[0]);
	assert.ok(f.store(f.builder).get("build").at < built);
	age("base", 7 * 3600_000);
	f.machine(f.builder).failing.clear();
	await f.build();
	assert.deepEqual(base().tools, [one, two]);
	assert.equal(base().broken, undefined);
	// A weekly refresh that fails keeps the disk that works.
	age("base", 8 * 86400_000);
	age("build", 8 * 86400_000);
	const { at } = base();
	f.machine(f.builder).failing.add("Postgres 17");
	await f.build();
	assert.equal(base().at, at);
	assert.deepEqual(f.states(), { [one]: { state: "ready" }, [two]: { state: "ready" } });
	const { triedAt } = base();
	await f.get(f.builder).projectBase("owner", f.registry.projects()[0]);
	assert.equal(base().triedAt, triedAt);
	// Removing one builds a disk without it.
	await f.registry.changeTools("owner", f.project.id, { remove: two });
	await f.build();
	assert.deepEqual(f.machine(f.builder).installs.at(-1), ["Bun 1.5.0"]);
});

test("tiny proposes a tool only once it works here, waits for its test and installs what is missing", async t => {
	const f = await toolSession();
	const folder = mkdtempSync(join(tmpdir(), "tiny-tools-"));
	t.after(() => rmSync(folder, { recursive: true, force: true }));
	const server = createServer(async (req, res) => {
		const body = req.method === "POST" ? await buffer(req) : undefined;
		const response = await f.machine(f.id).tools.fetch(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, body }));
		const text = await response.text();
		const { request } = JSON.parse(text);
		if (req.method === "POST" && request) setTimeout(() => f.get(`tools:${request}`).alarm(), 20);
		res.writeHead(response.status, { "content-type": "application/json" }).end(text);
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => server.close());
	const script = TINY.replace("service + '.internal'", `"127.0.0.1:${server.address().port}"`).replace("headers or {}", "{'Host': service + '.internal'}")
		.replaceAll("/usr/local/share/tiny-tools", `${folder}/installed`).replace("time.sleep(2)", "time.sleep(0.05)");
	const cli = (args, input = "") => new Promise<any>(resolve => {
		const proc = execFile("python3", ["-I", "-c", script, ...args], { timeout: 9000 }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
		proc.stdin.end(input);
	});
	const file = join(folder, "demo");
	const propose = () => cli(["tools", "propose", "Demo", "1.0", `test -e ${file}`], `touch ${file}`);
	assert.match((await propose()).stderr, /Install Demo here first/);
	assert.deepEqual(f.cards(), []);
	writeFileSync(file, "");
	const passed = await propose();
	assert.equal(passed.code, 0, passed.stderr);
	assert.match(passed.stdout, /has a card/);
	const { request } = f.cards()[0];
	await f.get(f.id).answerTool(request, "add");
	const [listed] = JSON.parse((await cli(["tools", "list"])).stdout).tools;
	assert.deepEqual([listed.name, listed.onThisMachine], ["Demo", true]);
	rmSync(join(folder, "installed"), { recursive: true });
	rmSync(file);
	assert.match((await cli(["tools", "install"])).stdout, /Installed Demo 1\.0/);
	assert.match((await cli(["tools", "install"])).stdout, /has all the tools/);
	assert.ok(readdirSync(folder).includes("demo"));
	assert.equal((await cli(["tools", "install", "Other"])).code, 1);
	assert.equal((await cli(["tools", "propose", "Demo", "1.0", "true"])).code, 2);
});

test("the original read-only origin survives sleep and project edits without another checkout", async () => {
	const { get, registry, machine, api, finish } = family();
	const project = registry.saveProject(null, { name: "Test", repo: "acme/site", branch: "main", accountCheckout: true, archived: false });
	const { session, setup } = registry.create({ projectId: project.id });
	get(session.id).setOwner("owner", { provider: "claude", setup });
	await get(session.id).send({ ...message("question"), branch: "release/v2" }, session.id);
	const m = machine(session.id);
	const grant = { user: "owner", repo: "acme/site", github: true };
	assert.deepEqual(m.checkout, ["acme/site", "release/v2"]);
	assert.deepEqual(m.git.ctx.props, grant);
	await finish(session.id, result("reply"));
	m.destroy();
	delete m.git;
	delete m.checkout;
	registry.saveProject(project.id, { ...project, repo: "acme/other" });
	await get(session.id).send(message("now use the repo"), session.id);
	assert.equal(m.options.containerSnapshot.id, "disk");
	assert.equal(m.checkout, undefined);
	assert.deepEqual(m.git.ctx.props, grant);
	const { id } = await (await api(session.id, "", batch[0])).json();
	assert.deepEqual(machine(id).checkout, ["acme/site", "release/v2"]);
	assert.deepEqual(machine(id).git.ctx.props, grant);
});

test("a failed save retries the checkpoint, never the work or a continuation on stale disk", async (t) => {
	for (const persistent of [false, true]) {
		const { root, get, api, finish, machine, restart } = family();
		await get(root).send(message("coordinate"), root);
		const { id } = await (await api(root, "", batch[0])).json();
		await api(root, "wake", { mode: "all" });
		const save = t.mock.method(machine(), "snapshotContainer", () => { throw new Error("save failed"); });
		await finish();
		assert.equal(get(root).diagnosis().turn.waiting, undefined);
		if (!persistent) save.mock.restore();
		await restart().alarm();
		machine().running = false;
		await finish(id);
		await get(root).alarm();
		assert.equal(machine().cli.launches.length, persistent ? 1 : 2);
		assert.equal(get(root).reply().state, persistent ? "failed" : "running");
	}
});

test("twenty concurrent threads wake a sleeping parent once, including failures, stops and a follow-up", async () => {
	const { get, root, api, machine, finish, restart } = family();
	await get(root).send(message("coordinate"), root);
	assert.equal((await api(root, "batch", [])).status, 400);
	// One batch, whose prompts together are longer than any single request to a thread may be.
	const group = Array.from({ length: 20 }, (_, i) => ({ name: `Part ${i}`, prompt: "work ".repeat(4_000) }));
	const { threads } = await (await api(root, "batch", group)).json();
	assert.ok(threads.every(t => t.state === "running"));
	const ids = threads.map(t => t.id);
	assert.equal(new Set(ids).size, 20);
	await api(root, ids[0], { prompt: "follow-up" });
	await api(root, "wake", { mode: "all" });
	await finish();
	machine().running = false;
	const parent = restart();
	await Promise.all(ids.map((id, i) => i === 1 ? get(id).stop() : finish(id, result(id), i === 2 ? "137" : "0")));
	await parent.alarm();
	assert.equal(machine().cli.launches.length, 1);
	await finish(ids[0]);
	await parent.alarm();
	assert.equal(machine().cli.launches.length, 2);
	assert.equal(machine().options.containerSnapshot.id, "disk");
	for (const id of ids) assert.ok(machine().cli.launches[1].includes(id));
});

test("batch validates before launch, a parent waits through eviction and resumes only once", async () => {
	for (const mode of ["all", "next"]) {
		const { get, root, api, registry, machine, finish, restart, events } = family();
		await get(root).send(message("coordinate"), root);
		assert.equal((await api(root, "batch", [batch[0], {}])).status, 400);
		assert.equal(registry.threads(root).length, 0);
		const { threads: [a,b] } = await (await api(root, "batch", batch)).json();
		assert.equal((await api(a.id, "batch", batch)).status, 403);
		assert.equal((await (await api(root, "wake", { mode })).json()).waiting, true);
		await finish(root, result("waiting"));
		assert.equal(events().at(-1).type, "harness.waiting");
		const fresh = restart();
		await finish(a.id, result("answer"));
		await fresh.threadChanged(a.id);
		await fresh.alarm();
		assert.equal(machine().cli.launches.length, mode === "all" ? 1 : 2);
		await finish(b.id);
		await Promise.all([fresh.threadChanged(b.id), fresh.alarm(), fresh.threadChanged(a.id)]);
		assert.equal(machine().cli.launches.length, 2);
		assert.ok(machine().cli.launches[1].includes(a.id));
		assert.equal(machine().cli.launches[1].includes(b.id), mode === "all");
		await finish();
		assert.equal(fresh.reply().state, "done");
	}
});

const JOB = "0123456789ab";

test("a job keeps its machine awake past the idle limit and a restart, then resumes the conversation once", async () => {
	for (const [state, text] of [["exit 0", /finished/], ["exit 2", /failed \(exit 2\)/], ["timed out", /time limit/], ["", /lost/]] as const) {
		const { get, root, api, machine, finish, restart, events, rootStore } = family();
		await get(root).send(message("deploy and check"), root);
		assert.equal((await api(root, "wake-job", { job: "../x" })).status, 400);
		assert.equal((await (await api(root, "wake-job", { job: JOB })).json()).waiting, true);
		machine().job = "running";
		await finish(root, result("waiting"));
		assert.deepEqual(events().at(-1), { type: "harness.waiting", job: JOB });
		assert.equal((await api(root, "wake-job", { job: JOB })).status, 409);
		rootStore.put("turn", { ...rootStore.get("turn"), waiting: Date.now() - 3_600_000 });
		const fresh = restart();
		await fresh.alarm();
		assert.equal(machine().running, true);
		assert.equal(machine().cli.launches.length, 1);
		machine().job = state;
		await Promise.all([fresh.alarm(), fresh.alarm()]);
		assert.equal(machine().cli.launches.length, 2);
		assert.ok(machine().cli.launches[1].includes(JOB));
		const resumed = events().findLast(event => event.type === "harness.user");
		assert.equal(resumed.fromJob, true);
		assert.match(resumed.text, text);
		await finish(root, result("done"));
		await fresh.alarm();
		assert.equal(machine().cli.launches.length, 2);
		assert.equal(fresh.reply().state, "done");
	}
});

test("a job that ends before its turn resumes at once, and one lost with its machine resumes from the saved disk", async () => {
	const { get, root, api, machine, finish, events } = family();
	await get(root).send(message("check"), root);
	await api(root, "wake-job", { job: JOB });
	machine().job = "exit 0";
	await finish();
	assert.equal(machine().cli.launches.length, 2);
	assert.ok(!events().some(event => event.type === "harness.waiting"));
	await api(root, "wake-job", { job: JOB });
	machine().job = "running";
	await finish();
	machine().running = false;
	await get(root).alarm();
	assert.equal(machine().cli.launches.length, 3);
	assert.equal(machine().options.containerSnapshot.id, "disk");
	assert.match(events().findLast(event => event.type === "harness.user").text, /lost/);
});

test("a frozen machine ends a job wait, and the conversation resumes from the saved disk", async t => {
	t.mock.method(console, "error", () => {});
	const { get, root, api, machine, finish, events, restart } = family();
	await get(root).send(message("check"), root);
	await api(root, "wake-job", { job: JOB });
	machine().job = "running";
	await finish();
	// It still counts as running, and no command on it is ever confirmed.
	const frozen = t.mock.method(machine(), "exec", async () => { throw new Error("No answer"); });
	const session = restart();
	for (let i = 0; i < 9; i++) await session.alarm();
	assert.equal(machine().running, true);
	assert.equal(machine().cli.launches.length, 1);
	// One answer starts the count again.
	frozen.mock.restore();
	await session.alarm();
	const again = t.mock.method(machine(), "exec", async () => { throw new Error("No answer"); });
	for (let i = 0; i < 9; i++) await session.alarm();
	assert.equal(machine().cli.launches.length, 1);
	const start = machine().start.bind(machine());
	t.mock.method(machine(), "start", options => { again.mock.restore(); start(options); });
	await session.alarm();
	assert.equal(machine().cli.launches.length, 2);
	assert.equal(machine().options.containerSnapshot.id, "disk");
	assert.match(events().findLast(event => event.type === "harness.user").text, /lost/);
});

test("Stop works on a frozen machine, and an idle one is not kept forever", async t => {
	t.mock.method(console, "error", () => {});
	const { get, root, api, machine, finish, rootStore } = family();
	await get(root).send(message("check"), root);
	await api(root, "wake-job", { job: JOB });
	machine().job = "running";
	await finish();
	const frozen = t.mock.method(machine(), "exec", async () => { throw new Error("No answer"); });
	assert.deepEqual(await get(root).stop(), { stopping: true });
	await get(root).alarm();
	await get(root).alarm();
	assert.equal(get(root).reply().state, "stopped");
	assert.equal(machine().running, false);
	frozen.mock.restore();
	await get(root).send(message("again"), root);
	await finish();
	t.mock.method(machine(), "exec", async () => { throw new Error("No answer"); });
	t.mock.method(machine(), "snapshotContainer", async () => { throw new Error("No answer"); });
	rootStore.put("idleSince", 0);
	for (let i = 0; i < 9; i++) await get(root).alarm();
	assert.equal(machine().running, true);
	await get(root).alarm();
	assert.equal(machine().running, false);
});

test("a command on a frozen machine gives up instead of blocking everything after it", async () => {
	await assert.rejects(within(new Promise(() => {}), 10), /No answer/);
	assert.equal(await within(Promise.resolve(1), 1000), 1);
});

test("a failed access lookup keeps a job wait and delays its resumption, while a denial ends it", async t => {
	t.mock.method(console, "error", () => {});
	const { get, root, api, machine, finish, registry } = family();
	await get(root).send(message("check"), root);
	await api(root, "wake-job", { job: JOB });
	machine().job = "running";
	await finish();
	const lookup = t.mock.method(registry, "invited", async () => { throw new Error("offline"); });
	await get(root).alarm();
	machine().job = "exit 0";
	await get(root).alarm();
	assert.equal(get(root).reply().state, "running");
	assert.equal(machine().stoppedJobs, undefined);
	assert.equal(machine().cli.launches.length, 1);
	lookup.mock.restore();
	await get(root).alarm();
	assert.equal(machine().cli.launches.length, 2);
	t.mock.method(registry, "invited", async () => false);
	await get(root).alarm();
	assert.equal(get(root).reply().state, "stopped");
	assert.equal(machine().running, false);
});

test("Stop cancels a job wait and its jobs, and a new message replaces the wait but leaves the job running", async () => {
	for (const stop of [true, false]) {
		const { get, root, api, machine, finish } = family();
		await get(root).send(message("check"), root);
		await api(root, "wake-job", { job: JOB });
		machine().job = "running";
		await finish();
		if (stop) await get(root).stop();
		else await get(root).send(message("actually"), root);
		await get(root).alarm();
		assert.equal(machine().stoppedJobs, stop || undefined);
		if (!stop) await finish();
		machine().job = "exit 0";
		await get(root).alarm();
		assert.equal(machine().cli.launches.length, stop ? 1 : 2);
		assert.equal(get(root).reply().state, stop ? "stopped" : "done");
	}
});

test("a thread can wait for its own job, and its parent resumes only after the thread's real answer", async () => {
	const { get, root, api, machine, finish } = family();
	await get(root).send(message("coordinate"), root);
	const { id } = await (await api(root, "", batch[0])).json();
	await api(root, "wake", { mode: "all" });
	await finish();
	assert.equal((await api(id, "wake-job", { job: JOB })).status, 200);
	machine(id).job = "running";
	await finish(id, result("still waiting"));
	await get(root).alarm();
	assert.equal(machine().cli.launches.length, 1);
	machine(id).job = "exit 0";
	await get(id).alarm();
	await get(root).alarm();
	assert.equal(machine().cli.launches.length, 1);
	await finish(id, result("answer"));
	await get(root).alarm();
	assert.equal(machine().cli.launches.length, 2);
	assert.equal(get(id).reply().reply, "answer");
});

test("a job the agent waits for keeps Mac access until Stop, and a wait for threads does not", async t => {
	const f = await macSession(t);
	const wait = (path, body) => f.machine(f.id).threads.fetch(new Request("http://threads.internal/" + path, { method: "POST", body: JSON.stringify(body) }));
	f.machine(f.id).job = "running";
	assert.equal((await wait("wake-job", { job: JOB })).status, 200);
	await f.finish(f.id);
	assert.equal((await f.run()).status, 200);
	await f.get(f.id).stop();
	assert.equal((await f.run()).status, 403);
	await f.get(f.id).send(message("again"), f.id);
	await f.thread();
	assert.equal((await wait("wake", { mode: "all" })).status, 200);
	await f.finish(f.id);
	assert.equal((await f.run()).status, 403);
});

test("a note interrupts a wait, Stop disarms it, and late messages cannot wake an idle session", async () => {
	const { root, get, api, finish, machine, events } = family();
	await get(root).send(message("coordinate"), root);
	const { id } = await (await api(root, "", batch[0])).json();
	await api(root, "wake", { mode: "next" });
	await finish();
	assert.equal((await api(id, "parent", "need input")).status, 202);
	await get(root).alarm();
	assert.equal(events().at(-1).fromThread, "one");
	await api(root, "wake", { mode: "all" });
	await finish();
	await get(root).stop();
	assert.equal((await api(id, "parent", "late")).status, 409);
	await finish(id);
	await get(root).alarm();
	assert.equal(machine().cli.launches.length, 2);
	assert.equal(get(root).reply().state, "stopped");
});

test("thread follow-ups join the turn; patches travel only between the linked pair, in separate directions", async () => {
	const { root, get, api, finish } = family();
	await get(root).send(message("coordinate"), root);
	const { threads: [a,b] } = await (await api(root, "batch", batch)).json();
	assert.equal((await (await api(root, a.id, { prompt: "more" })).json()).delivery, "joined the running turn");
	await finish(a.id, result("first"));
	assert.equal((await (await api(root, a.id + "?turn=1")).json()).reply, "first");
	assert.equal((await (await api(root, a.id)).json()).state, "running");
	const path = a.id + "/file";
	assert.equal((await api(root, path, "patch", "PUT")).status, 200);
	assert.equal((await api(a.id, "parent/file", "output", "PUT")).status, 200);
	assert.equal(await (await api(root, path)).text(), "output");
	assert.equal(await (await api(a.id, "parent/file")).text(), "patch");
	assert.equal((await api(b.id, path)).status, 404);
	assert.equal((await api(b.id, "parent/file")).status, 404);
	assert.equal((await api(root, path, "x".repeat(1048577), "PUT")).status, 413);
});

test("dictation requires a connected account and hands Whisper only a bounded mono recording", async () => {
	const user = crypto.randomUUID();
	const accounts = new Accounts({ storage: storage() }, { ALLOWED_EMAILS: "person@example.org" });
	let calls = 0, text = "  Run npm test.  ";
	const pcm = new Uint8Array(32000).fill(19);
	const env = {
		MCP_KEY: "aa".repeat(32),
		SPENDING: spending(),
		ACCOUNTS: { getByName: () => accounts },
		CLAUDE: { getByName: () => ({ info: () => null }) },
		CODEX: { getByName: () => ({ info: () => null }) },
		REGISTRY: { getByName: () => registry },
		AI: { async run(model, input) {
			calls++;
			assert.equal(model, "@cf/openai/whisper-large-v3-turbo");
			assert.equal(input.task, "transcribe");
			assert.equal(input.vad_filter, true);
			const wav = Buffer.from(input.audio, "base64");
			assert.equal(wav.toString("ascii", 0, 4), "RIFF");
			assert.equal(wav.readUInt16LE(22), 1);
			assert.equal(wav.readUInt32LE(24), 16000);
			assert.equal(wav.readUInt16LE(34), 16);
			assert.equal(wav.readUInt32LE(40), pcm.length);
			assert.deepEqual(new Uint8Array(wav.subarray(44)), pcm);
			if (text === "fail") throw new Error("private provider details");
			return { text };
		} },
	};
	const registry = new Registry({ storage: storage() }, env);
	const secret = await registry.signedIn({ name: "Someone", email: "person@example.org", provider: "github" }, user);
	const post = (body = pcm, headers = {}) => worker.fetch(new Request("https://h.example/api/dictation", {
		method: "POST", body, headers: { cookie: `__Host-th-session=${user}.${secret}`, "content-type": "audio/pcm", "content-length": String(body.length), ...headers },
	}), env, {});
	assert.equal((await post(pcm, { cookie: "" })).status, 401);
	assert.equal((await post(pcm, { origin: "https://elsewhere.example" })).status, 403);
	assert.equal((await post()).status, 403);
	env.CLAUDE.getByName = () => ({ info: () => ({ state: "connected" }) });
	assert.equal((await post(pcm, { "content-type": "audio/webm" })).status, 400);
	assert.equal((await post(pcm, { "content-length": "3840002" })).status, 400);
	assert.equal((await post(pcm.subarray(1))).status, 400);
	assert.equal((await post(pcm.subarray(0, 10))).status, 400);
	assert.equal(calls, 0);
	const reply = await post();
	assert.equal(reply.headers.get("cache-control"), "no-store");
	assert.deepEqual(await reply.json(), { text: "Run npm test." });
	text = " ";
	assert.equal((await post()).status, 422);
	text = "fail";
	const failure = await post();
	assert.equal(failure.status, 502);
	assert.doesNotMatch(await failure.text(), /private/);
	assert.equal(accounts.reserveDictation(180 * 60 - 3), true);
	assert.equal((await post()).status, 429);
	assert.equal(calls, 3);
	assert.deepEqual(await registry.list(), []);
});

// Two independent account registries share one Cloudflare limit, just as in production.
function metered(t) {
	let now = Date.parse("2027-01-08T18:00:00Z");
	t.mock.method(Date, "now", () => now);
	const env = { BILLING_ACCOUNT_ID: "account", BILLING_API_TOKEN: "private" };
	const ctx = { storage: storage() };
	let instance = new Spending(ctx, env);
	const binding = { getByName: () => instance };
	const plan = { rate_plan: { id: "workers_paid" }, price: 5, currency: "USD", current_period_start: "2027-01-01T12:00Z", current_period_end: "2027-02-01T12:00Z" };
	const charge = { BillingCurrency: "USD", ServiceName: "Containers", ChargePeriodStart: "2027-01-07", BilledCost: 1 };
	const data = { missing: false, down: false };
	t.mock.method(globalThis, "fetch", async url => {
		assert.ok(url.startsWith("https://api.cloudflare.com/"));
		if (data.down) return new Response(null, { status: 503 });
		const rows = data.missing ? [] : [{ BillingPeriodStart: plan.current_period_start, ...charge }];
		return Response.json({ success: true, result: url.endsWith("billable-usage") ? rows : [plan] });
	});
	return { env, binding, data, plan, charge, kv: ctx.storage.kv, get ledger() { return instance; }, restart() { instance = new Spending(ctx, env); }, at(iso) { now = Date.parse(iso); } };
}

test("Namespace requires the owner and its own credential and never changes Cloudflare spending", async t => {
	const { shared, call, browser, phone, manage, directory, guest } = await managedPair();
	Object.assign(shared, { BILLING_ACCOUNT_ID: "account", BILLING_API_TOKEN: "cloudflare", NAMESPACE_TOKEN: "mac-control" });
	const cloud = { total: 13.21, spending: { limitCents: 50000 } };
	shared.SPENDING = { getByName: () => ({ billing: () => cloud }) };
	const get = () => manage(undefined, "billing/namespace");
	const bill = async () => (await manage(undefined, "billing/cloudflare")).json();
	let failure = true;
	const requests = t.mock.method(globalThis, "fetch", async (url, options) => {
		assert.equal(options.headers.authorization, "Bearer usage");
		if (failure) return new Response("private error", { status: 403 });
		return Response.json({ total: { instanceMinutes: { wall: "10", unit: "720" } } });
	});
	assert.equal((await get()).status, 404);
	assert.deepEqual(await bill(), { ...cloud, namespaceUsage: false });
	shared.NAMESPACE_USAGE_TOKEN = "usage";
	for (const headers of [browser, phone]) assert.equal((await call(headers, undefined, "billing/namespace")).status, 404);
	assert.equal(requests.mock.callCount(), 0);
	const error = await get();
	assert.equal(error.status, 502);
	assert.doesNotMatch(await error.text(), /private/);
	assert.deepEqual(await bill(), { ...cloud, namespaceUsage: true });
	failure = false;
	const response = await get();
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "no-store");
	const report = await response.json();
	assert.equal(report.wallMinutes, 10);
	assert.equal(report.unitMinutes, 720);
	assert.deepEqual(await bill(), { ...cloud, namespaceUsage: true });
	directory.setOwner(guest.email);
	assert.equal((await get()).status, 404);
	assert.equal(requests.mock.callCount(), 2);
});

test("the spending limit is owner-only and requires explicit, integral cents or null", async t => {
	const m = metered(t);
	const identity = { name: "Owner", email: "a@example.org", provider: "google", subject: "a" };
	const accounts = new Accounts({ storage: storage() }, m.env);
	accounts.setOwner(identity.email);
	const { user: owner } = accounts.signIn(identity);
	const f = family(owner);
	Object.assign(f.env, m.env, { SPENDING: m.binding, ACCOUNTS: { getByName: () => accounts } });
	const secret = await f.registry.signedIn(identity, owner);
	const put = (body, origin = "https://h.example", path = "billing/cloudflare") => worker.fetch(new Request("https://h.example/api/" + path, {
		method: "PUT", headers: { origin, authorization: "Bearer " + owner + "." + secret }, body: JSON.stringify(body),
	}), f.env, {});
	const get = path => worker.fetch(new Request("https://h.example/api/" + path, {
		headers: { authorization: "Bearer " + owner + "." + secret },
	}), f.env, {});
	assert.equal((await (await get("me")).json()).billing, true);
	assert.match((await (await get("billing")).json()).error, /update the app/);
	assert.equal((await put({ limitCents: 0 }, undefined, "billing")).status, 409);
	assert.equal((await (await get("billing/cloudflare")).json()).spending.limitCents, null);
	for (const limitCents of [-1, 1.2, "30", undefined, 10000000000]) assert.equal((await put({ limitCents })).status, 400);
	assert.equal((await put({ limitCents: 700 }, "https://other.example")).status, 403);
	const paused = (await (await put({ limitCents: 0 })).json()).spending;
	assert.equal(paused.limitCents, 0);
	assert.match(paused.pause, /Raise or remove/);
	assert.doesNotMatch(paused.pause, /ask the owner/i);
	// A previously authorized browser cannot change the limit after losing the role.
	setGrants(f.env, identity.email);
	accounts.setOwner("other@example.org");
	assert.equal((await (await get("me")).json()).billing, false);
	assert.equal((await get("billing/cloudflare")).status, 404);
	f.env.BILLING_USER_ID = owner;
	assert.equal((await (await get("me")).json()).billing, false);
	assert.equal((await get("billing/cloudflare")).status, 404);
	assert.equal((await put({ limitCents: null, email: "admin@example.org", role: "admin" })).status, 404);
	const outage = t.mock.method(accounts, "isAdmin", () => { throw new Error("unavailable"); });
	assert.equal((await get("billing/cloudflare")).status, 503);
	assert.equal((await put({ limitCents: null })).status, 503);
	outage.mock.restore();
	delete f.env.ACCOUNTS;
	assert.equal((await put({ limitCents: null })).status, 503);
	assert.match(await m.ledger.check(), /shared spending limit/);
	f.env.ACCOUNTS = { getByName: () => accounts };
	accounts.setOwner(identity.email);
	assert.equal((await put({ limitCents: null })).status, 200);
	assert.equal(await m.ledger.check(), undefined);
	// Full revocation invalidates the login before the billing handler runs.
	accounts.setOwner("other@example.org");
	setGrants(f.env, undefined);
	assert.equal((await get("billing/cloudflare")).status, 401);
	assert.equal((await put({ limitCents: 100 })).status, 401);
	assert.equal((await m.ledger.billing()).spending.limitCents, null);
});

test("upgrades discard Mac and Cloudflare estimates while preserving the saved limit and report", async t => {
	const m = metered(t);
	m.charge.BilledCost = 8.21;
	await m.ledger.billing(20000);
	m.kv.put("ledger", {
		until: {}, cloud: { "2027-01-08": 3310000 }, closed: { "2027-01-08": 177930000 },
		macs: { active: { from: Date.now(), until: Date.now() + 3600000 } },
	});
	m.restart();
	assert.equal(m.kv.get("ledger"), undefined);
	assert.equal(await m.ledger.check(), undefined);
	m.data.down = true;
	const stale = await m.ledger.billing();
	assert.equal(stale.total.toFixed(2), "13.21");
	assert.equal(stale.spending.pause, "Showing the last available charges.");
	m.data.down = false;
	const bill = await m.ledger.billing();
	assert.equal(bill.total.toFixed(2), "13.21");
	assert.deepEqual(bill.spending, { limitCents: 20000, resetAt: Date.parse(m.plan.current_period_end), checkedAt: Date.now(), pause: undefined });
	await m.ledger.billing(null);
	m.restart();
	assert.equal((await m.ledger.billing()).spending.limitCents, null);
});

test("both accounts can work until Cloudflare reports the limit, then both stop after restart", async t => {
	const m = metered(t);
	const pair = [family("a"), family("b")];
	for (const f of pair) f.env.SPENDING = m.binding;
	await m.ledger.billing(610);
	m.at("2027-01-08T18:08Z");
	const send = f => f.get(f.root).send(message("start"), f.root);
	const results = await Promise.all(pair.map(send));
	assert.ok(results.every(r => r.accepted));
	assert.equal((await m.ledger.billing()).total, 6);
	assert.equal(m.kv.get("ledger"), undefined);
	assert.equal((await send(pair[0])).joined, true);
	m.restart();
	m.charge.BilledCost = 1.10;
	m.at("2027-01-08T18:14Z");
	for (const f of pair) {
		const session = f.restart();
		await session.alarm();
		await f.claude.alarm();
		assert.equal(f.machine().running, false);
		assert.equal(f.home.running, false);
		assert.equal((await session.view()).running, false);
		assert.equal(session.snapshotId(), "disk");
		assert.ok(f.events().some(e => e.type === "harness.notice" && /shared spending/.test(e.message)));
		assert.deepEqual(f.machine().cli.launches, ["start"]);
		assert.match((await send(f)).reason, /01 Feb 2027 12:00:00 GMT/);
	}
	assert.equal((await m.ledger.billing()).total, 6.1);
	await m.ledger.billing(611);
	assert.equal((await send(pair[1])).accepted, true);
});

test("stale, pending and incomplete charges fail closed after an hour, including at rollover", async t => {
	const m = metered(t);
	m.data.missing = true;
	assert.match((await m.ledger.billing(1300)).spending.pause, /billing/);
	m.data.missing = false;
	m.charge.ChargePeriodStart = "2027-01-05";
	assert.match((await m.ledger.billing()).spending.pause, /billing/);
	m.charge.ChargePeriodStart = "2027-01-07";
	assert.equal((await m.ledger.billing()).spending.pause, undefined);
	assert.equal(await m.ledger.check(), undefined);
	// A short outage changes nothing. A long one, or a limit already reached, still stops work.
	m.data.down = true;
	m.at("2027-01-08T18:59Z");
	assert.equal(await m.ledger.check(), undefined);
	assert.equal((await m.ledger.billing()).total, 6);
	assert.match(await (m.kv.put("limit", 600), m.ledger.check()), /shared spending/);
	m.kv.put("limit", 1300);
	m.at("2027-01-08T19:01Z");
	assert.match(await m.ledger.check(), /up to date/);
	m.data.down = false;
	// Cloudflare corrected a charge downwards.
	m.charge.BilledCost = 0.99;
	m.at("2027-01-08T19:03Z");
	assert.equal(await m.ledger.check(), undefined);
	assert.equal((await m.ledger.billing()).total, 5.99);
	// An account moved off the paid plan is named once the last good reading is too old.
	m.plan.rate_plan.id = "workers_free";
	m.at("2027-01-08T19:30Z");
	assert.equal(await m.ledger.check(), undefined);
	m.at("2027-01-08T20:10Z");
	assert.match(await m.ledger.check(), /no active Workers Paid plan/);
	m.plan.rate_plan.id = "workers_paid";
	m.at("2027-01-08T20:12Z");
	assert.equal(await m.ledger.check(), undefined);
	m.charge.BilledCost = 1.5;
	m.charge.ChargePeriodStart = "2027-01-10";
	m.at("2027-01-10T20:00Z");
	assert.equal((await m.ledger.billing()).total, 6.5);
	m.at("2027-02-01T11:45Z");
	m.charge.ChargePeriodStart = "2027-01-31";
	assert.equal(await m.ledger.check(), undefined);
	m.at("2027-02-01T12:16Z");
	assert.match(await m.ledger.check(), /billing/);
	m.plan.current_period_start = m.plan.current_period_end;
	m.plan.current_period_end = "2027-03-01T12:00Z";
	m.charge.ChargePeriodStart = "2027-02-01";
	m.charge.BilledCost = 0;
	m.restart();
	const { spending, total } = await m.ledger.billing();
	assert.equal(spending.resetAt, Date.parse(m.plan.current_period_end));
	assert.equal(spending.limitCents, 1300);
	assert.equal(total, 5);
	assert.equal(await m.ledger.check(), undefined);
});

test("paused work cannot start a project builder, provider setup or operator machine", async t => {
	const m = metered(t);
	await m.ledger.billing(0);
	const f = family();
	f.env.SPENDING = m.binding;
	const project = f.registry.saveProject(null, { name: "Tools", repo: "acme/tools", branch: "main", accountCheckout: false, archived: false });
	const builder = f.get("builder");
	await builder.projectBase("owner", project);
	await builder.alarm();
	assert.equal(f.machine("builder").options, undefined);
	f.privateStore.kv.delete("home");
	await assert.rejects(f.claude.prepareClaude("owner"), /shared spending/);
	assert.equal(f.home.options, undefined);
	await assert.rejects(f.get(f.root).shell("true", 500), /shared spending/);
	assert.equal(f.machine().options, undefined);
});

test("a denied Mac create or extension never reaches Namespace and stop remains available", async t => {
	const f = await macSession(t);
	let denied = true;
	f.env.SPENDING = { getByName: () => ({
		check: () => denied ? "Paid work is paused by the shared spending limit." : undefined,
	}) };
	assert.match(await (await f.run()).text(), /shared spending/);
	assert.deepEqual(f.methods, []);
	denied = false;
	f.instance.metadata.deadline = new Date(Date.now() + 60000);
	assert.equal((await f.run()).status, 200);
	denied = true;
	await f.restart(f.id).alarm();
	assert.equal(f.methods.includes("ExtendInstance"), false);
	assert.equal(f.methods.at(-1), "DestroyInstance");
	assert.equal(f.store(f.id).get("mac"), undefined);
});

test("a lowered limit blocks threads and scheduled work while a runner alarm saves the parent", async t => {
	const m = metered(t);
	const f = family();
	f.env.SPENDING = m.binding;
	await f.registry.signedIn({ name: "Owner", email: "me@example.org", provider: "google" }, "owner");
	const schedule = await f.registry.scheduleSave("owner", null, { ...daily, projectId: null, model: "opus", effort: "high", on: true, timezone: "UTC" });
	await f.get(f.root).send(message("work"), f.root);
	await m.ledger.billing(0);
	const child = await f.api(f.root, "", batch[0]);
	assert.equal(child.status, 409);
	assert.match((await child.json()).error, /shared spending/);
	const run = await f.registry.scheduleRun(schedule.id);
	assert.equal(run.state, "failed");
	assert.match(run.reason, /shared spending/);
	await f.claude.alarm();
	assert.equal(f.home.running, false);
	await f.get(f.root).alarm();
	assert.equal(f.machine().running, false);
	assert.equal(f.get(f.root).snapshotId(), "disk");
	assert.equal(f.get(f.root).reply().state, "stopped");
	await f.get(f.root).erase();
});

test("failed spending RPCs deny new work at once, and end running work only if they last", async t => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	t.mock.method(console, "error", () => {});
	const f = family();
	const session = f.get(f.root);
	await session.send(message("start"), f.root);
	const working = f.env.SPENDING;
	f.env.SPENDING = { getByName() { throw new Error("outage"); } };
	assert.match((await session.send(message("queue"), f.root)).reason, /billing/);
	await session.alarm();
	assert.equal(session.reply().state, "running");
	f.env.SPENDING = working;
	await session.alarm();
	// A deploy resets the service under one call.
	let calls = 0;
	f.env.SPENDING = { getByName: () => ({ check() { if (!calls++) throw new Error("reset"); } }) };
	assert.equal((await session.send(message("queue"), f.root)).joined, true);
	f.env.SPENDING = { getByName() { throw new Error("outage"); } };
	await session.alarm();
	now += 61 * 60_000;
	await session.alarm();
	assert.equal(session.reply().state, "stopped");
	await session.alarm();
	assert.equal(session.snapshotId(), "disk");
	assert.equal(f.machine().running, false);
	await session.erase();
});

test("two invitees see the same provider catalog and start sessions on their own connected plan", async () => {
	const { a, b, one, two, shared } = invitedPair();
	const fixture = JSON.parse(readFileSync(new URL("../macos/Fixtures/providers.json", import.meta.url), "utf8"));
	const provider = user => ({ getByName: id => ({ info: () => id === user ? { state: "connected" } : null }) });
	const plans = { CODEX: provider(a), GEMINI: provider(b), CLAUDE: provider(null) };
	for (const env of [shared, one.env, two.env]) Object.assign(env, plans);
	const request = async (registry, user, email) => {
		const secret = await registry.signedIn({ provider: "google", email }, user);
		const headers = { authorization: "Bearer " + user + "." + secret };
		const read = async (path, method) => {
			const response = await worker.fetch(new Request("https://h.example/api/" + path, { method, headers }), shared, {});
			assert.equal(response.status, method === "GET" ? 200 : 201);
			return response.json();
		};
		return Promise.all([read("me", "GET"), read("sessions", "POST")]);
	};
	const [[alice, first], [bob, second]] = await Promise.all([
		request(one.registry, a, "a@example.org"),
		request(two.registry, b, "b@example.org"),
	]);
	assert.deepEqual(alice.providers, fixture);
	assert.deepEqual(bob.providers, fixture);
	assert.equal(alice.codex.state, "connected");
	assert.equal(alice.gemini, null);
	assert.equal(bob.gemini.state, "connected");
	assert.equal(bob.codex, null);
	assert.equal(first.model, "gpt-6.3-astra");
	assert.equal(second.model, "neon");
	assert.equal(one.get(first.id).diagnosis().provider, "codex");
	assert.equal(two.get(second.id).diagnosis().provider, "gemini");
});
// What someone is asked before an email leaves must be answered by them, and sends it once, as the agent wrote it.
test("a call Google asks about runs once, unchanged, and only when the owner allows it", async t => {
	const f = await personalRunner();
	const { request, get, events, machine, finish, env } = f;
	Object.assign(env, { OAUTH_GOOGLE_CLIENT_ID: "app", OAUTH_GOOGLE_CLIENT_SECRET: "app-secret" });
	const sent = [], real = globalThis.fetch;
	t.after(() => { globalThis.fetch = real; });
	globalThis.fetch = async (input, init) => {
		const { href, host, pathname } = new URL(input instanceof Request ? input.url : String(input));
		if (pathname.startsWith("/.well-known/oauth-protected-resource")) return Response.json({ resource: `https://${host}/mcp/v1`, authorization_servers: ["https://accounts.google.com/"] });
		if (href === "https://accounts.google.com/.well-known/oauth-authorization-server") return Response.json({ issuer: "https://accounts.google.com", authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth", token_endpoint: "https://oauth2.googleapis.com/token", response_types_supported: ["code"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["client_secret_post"] });
		if (href === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "google-token", refresh_token: "google-refresh", expires_in: 3600, token_type: "Bearer" });
		if (!host.endsWith("mcp.googleapis.com")) return new Response(null, { status: 404 });
		if (init.method !== "POST") return new Response(null, { status: 405 });
		const { id, method, params } = JSON.parse(init.body), say = result => Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", ...result } });
		if (method === "ping") return say({});
		if (method === "server/discover") return say({ supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, serverInfo: { name: host, version: "1" }, ttlMs: 0, cacheScope: "private" });
		if (method === "tools/list") return say({ tools: [{ name: host.startsWith("sheets") ? "get_values" : host.startsWith("gmail") ? "send_message" : `read_${host.split("mcp")[0]}`, inputSchema: { type: "object" } }], ttlMs: 0, cacheScope: "private" });
		if (new Headers(init.headers).get("authorization") !== "Bearer google-token") return new Response(null, { status: 401 });
		assert.deepEqual(params._meta["io.modelcontextprotocol/clientCapabilities"].elicitation, { form: {} });
		if (params.name === "send_message" && !params.inputResponses) return say({ resultType: "input_required", requestState: "bound", inputRequests: { approval_choice: { method: "elicitation/create", params: { mode: "form", message: "**To:** bo@example.com", requestedSchema: { type: "object", required: ["approval_choice"], properties: { approval_choice: { type: "string", title: "Allow tiny-harness to use send_message?", enum: ["ALLOW_ONCE", "ALLOW_TOOL_ALWAYS", "DENY_ONCE"], enumNames: ["Allow once", "Always allow this tool", "Don’t allow"] } } } } } } });
		sent.push({ host, ...params });
		return say({ content: [{ type: "text", text: "ok google-token" }] });
	};
	const { id: projectId } = await (await request("projects", { name: "Mail" })).json();
	const connect = async name => {
		const { url } = await (await request(`mcp/${name}/signin?project=${projectId}`, {})).json(), page = new URL(url);
		// Without these Google ends the sign-in after an hour.
		assert.deepEqual([page.searchParams.get("access_type"), page.searchParams.get("prompt")], ["offline", "consent"]);
		assert.equal((await request(`oauth/finish?project=${projectId}`, { query: `code=1&state=${page.searchParams.get("state")}` })).status, 200);
	};
	await connect("gmail");
	await connect("google-drive");
	const { id } = await (await request("sessions", { projectId })).json();
	const gateway = (path, data?) => machine(id).mcp.fetch(new Request(`http://mcp.internal/${path}`, { method: data ? "POST" : "GET", body: data && JSON.stringify(data) }));
	const answer = (card, choice) => request(`sessions/${id}/approval`, { request: card, choice });
	await get(id).send(message("Email Bo"), id);

	// One sign-in reaches the servers of Docs, Sheets and Slides too.
	assert.deepEqual((await (await gateway("google-drive")).json()).tools.map(tool => tool.name), ["read_drive", "read_docs", "get_values", "read_slides"]);
	assert.equal((await gateway("google-drive/get_values", { range: "A1" })).status, 200);
	assert.equal(sent.pop().host, "sheetsmcp.googleapis.com");

	const args = { to: ["bo@example.com"], body: "Hi" };
	const asked = await gateway("gmail/send_message", args);
	assert.equal(asked.status, 202);
	const { request: card } = await asked.json();
	assert.equal((await (await gateway("gmail/send_message", args)).json()).request, card);
	const other = (await (await gateway("gmail/send_message", { ...args, body: "Bye" })).json()).request;
	assert.equal(events(id).filter(e => e.type === "harness.approval").length, 2);
	assert.equal(sent.length, 0);
	assert.equal((await (await gateway(`-/result/${card}`)).json()).state, "waiting");
	// The machine has no way to answer.
	for (const path of [`-/approval/${card}`, `-/result/${card}`]) assert.ok((await gateway(path, { choice: "ALLOW_ONCE" })).status >= 400);
	await finish(id, result("waiting"));
	f.restart(id);

	assert.equal((await answer(card, "ALLOW_EVERYTHING")).status, 409);
	assert.equal((await answer(other, "DENY_ONCE")).status, 200);
	assert.equal(get(id).reply().turn, 1);
	assert.deepEqual((await Promise.all([answer(card, "ALLOW_ONCE"), answer(card, "ALLOW_ONCE")])).map(r => r.status).sort(), [200, 409]);
	assert.equal(sent.length, 1);
	assert.deepEqual([sent[0].arguments, sent[0].requestState, sent[0].inputResponses], [args, "bound", { approval_choice: { action: "accept", content: { approval_choice: "ALLOW_ONCE" } } }]);
	assert.equal(get(id).reply().turn, 2);
	const came = await (await gateway(`-/result/${card}`)).text();
	assert.match(came, /ok \[redacted\]/);
	assert.equal((await (await gateway(`-/result/${other}`)).json()).state, "declined");

	// A restart during an allowed call leaves it unknown whether it happened, so it never runs again by itself.
	const third = (await (await gateway("gmail/send_message", { ...args, body: "Again" })).json()).request, { kv } = get(id);
	kv.put(`approval:${third}`, { ...kv.get(`approval:${third}`), running: Date.now() - 3_600_000 });
	assert.match(await (await gateway(`-/result/${third}`)).text(), /Check whether it happened/);
	assert.equal((await answer(third, "ALLOW_ONCE")).status, 409);
	assert.equal(sent.length, 1);
});

test("connection cards expose status only, require a matching connection and resume once across restarts", async () => {
	const f = await personalRunner();
	const { request, get, events, machine, finish, env } = f;
	const { id: projectId } = await (await request("projects", { name: "Cards" })).json();
	const { id } = await (await request("sessions", { projectId, connections: [] })).json();
	const gateway = data => machine(id).mcp.fetch(new Request("http://mcp.internal/-/connect", { method: data ? "POST" : "GET", body: JSON.stringify(data) }));
	await get(id).send(message("Connect"), id);
	const target = { kind: "mcp", name: "tracker" };
	const list = await (await gateway()).json();
	assert.equal(list.projectId, projectId);
	assert.ok(list.available.some(s => s.kind === "provider" && s.name === "claude" && s.state === "connected"));
	assert.ok(!list.available.some(s => s.name === "github"));
	assert.equal((await gateway({ kind: "github", name: "github" })).status, 409);
	assert.equal((await gateway({ kind: "mcp", name: "github" })).status, 400);
	assert.equal((await gateway({ ...target, projectId })).status, 400);
	assert.equal((await gateway({ ...target, url: "https://example.org" })).status, 400);
	assert.equal((await gateway(target)).status, 202);
	assert.equal((await gateway(target)).status, 202);
	assert.equal(events(id).filter(e => e.type === "harness.connection").length, 1);
	const card = events(id).at(-1);
	const answer = () => request("sessions/" + id + "/connection", { request: card.request, action: "use" });
	assert.equal((await answer()).status, 409);
	assert.equal((await request("mcp/tracker?project=" + projectId, { url: "https://private.example.com/server", headers: { Authorization: "private" } }, "PUT")).status, 200);
	assert.doesNotMatch(await (await gateway()).text(), /private|Authorization/);
	await finish(id, result("waiting"));
	f.restart(id);
	get(id).setConnections({ on: ["other"] });
	const replies = await Promise.all([answer(), answer()]);
	assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]);
	assert.deepEqual(get(id).connections(), { on: ["other", "github", "tracker"] });
	assert.equal(get(id).reply().turn, 2);
	assert.equal(get(id).reply().state, "running");
	assert.equal(events(id).filter(e => e.type === "harness.connection_answer").length, 1);
	// The agent hears about the approval. The person never appears to have written it.
	const resumed = events(id).filter(e => e.type === "harness.user").at(-1);
	assert.deepEqual([resumed.turn, resumed.text, resumed.approved], [2, "", true]);
	assert.match(machine(id).cli.launches.at(-1), /Automatic message: the user enabled the MCP server/);
	assert.ok(!get(id).conversationHistory(get(id).owner(), 0, 0).messages.some(m => m.turn === 2 && m.role === "user"));
	assert.equal((await gateway({ kind: "provider", name: "codex" })).status, 202);
	const provider = events(id).at(-1);
	const use = () => request("sessions/" + id + "/connection", { request: provider.request, action: "use" });
	assert.equal((await use()).status, 409);
	env.CODEX.getByName = () => ({ info: () => ({ state: "connected" }) });
	assert.equal((await use()).status, 200);
	await finish(id);
	assert.equal(get(id).reply().turn, 3);
	assert.deepEqual(events(id).filter(e => e.type === "harness.user").map(e => e.approved), [undefined, true, true]);
	assert.equal(events(id).filter(e => e.type === "harness.user").at(-1).model, "opus");
});

test("messages that cards once posted as the person lose their words, and what the person typed stays", async () => {
	const { get, root, store, events, restart, finish } = await personalRunner();
	const session = get(root);
	const quote = "Why did it say this? MCP server enabled for this session. Check tiny mcp list and continue.";
	await session.send(message(quote), root);
	await finish();
	const old = "MCP server enabled for this session. Check tiny mcp list and continue.";
	await session.send(message(old), root);
	await finish();
	const words = () => get(root).conversationHistory(get(root).owner(), 0, 0).messages.filter(m => m.role === "user").map(m => m.text);
	assert.deepEqual(words(), [quote, old]);
	store(root).delete("cardMessagesCleared");
	restart(root);
	assert.deepEqual(events().filter(e => e.type === "harness.user").map(e => [e.text, e.approved]), [[quote, undefined], ["", true]]);
	assert.deepEqual(words(), [quote]);
	assert.equal(get(root).reply().turn, 2);
});

test("connection requests reject moved sessions, expire on a new turn and dismissal never resumes", async () => {
	const { request, get, root, events, finish, registry } = await personalRunner();
	const session = get(root);
	const offer = () => session.requestConnection(session.owner(), { kind: "mcp", name: "posthog" });
	await session.send(message("help"), root);
	await offer();
	const card = events().at(-1);
	const answer = action => request("sessions/" + root + "/connection", { request: card.request, action });
	assert.equal((await answer("dismiss")).status, 200);
	await offer();
	await finish();
	await session.send(message("next"), root);
	assert.equal(events().filter(e => e.action === "expired").length, 1);
	const { id } = await (await request("projects", { name: "Elsewhere" })).json();
	registry.move(root, id);
	assert.ok((await offer()).error);
});

test("a fresh registry offers the built-in servers and a migrated MCP server keeps its address and sign-in boundary", async () => {
	const ctx = { storage: storage() }, env = { MCP_KEY: "ba".repeat(32) };
	let registry = new Registry(ctx, env);
	assert.deepEqual((await registry.mcpList({})).map(s => s.name), ["github", "slack", "gmail", "google-drive", "google-calendar"]);
	const url = "https://example.org/mcp";
	await registry.mcpPut("posthog", "PostHog", { url, headers: {}, tools: ["query"] });
	await registry.mcpPut("slack", "Slack", { url, headers: {}, tools: null });
	const { seal } = await import("../src/vault.ts");
	const record = { clients: {}, tokens: { issuer: "https://example.org", access_token: "example" } };
	const db = ctx.storage.sql;
	db.exec("UPDATE mcp_oauth SET sealed=? WHERE name='slack'", await seal(env.MCP_KEY, "oauth:slack", JSON.stringify(record)));
	db.exec("UPDATE mcp_servers SET title=NULL");
	db.exec("ALTER TABLE mcp_servers DROP COLUMN requires_oauth");
	registry = new Registry(ctx, env);
	const list = await registry.mcpList({}), [saved, connected] = ["posthog", "slack"].map(name => list.find(s => s.name === name));
	assert.equal(saved.builtin, null);
	assert.equal(saved.url, url);
	assert.deepEqual(saved.tools, ["query"]);
	assert.equal(connected.oauth.signedIn, true);
	assert.deepEqual(await registry.usableIn("", undefined, {}), ["slack"]);
	await registry.oauthSignOut("slack");
	await registry.mcpRemove("posthog");
	registry = new Registry(ctx, env);
	assert.deepEqual(await registry.usableIn("", undefined, {}), []);
	assert.deepEqual((await registry.mcpList({})).map(s => s.name), ["github", "gmail", "google-drive", "google-calendar", "slack"]);
	await registry.mcpPut("slack", "Slack", { url, headers: {}, tools: null });
	assert.deepEqual(await new Registry(ctx, env).usableIn("", undefined, {}), ["slack"]);
});

test("an upgrade replaces the event table of the version that was taken back, and sets the alarm again", async () => {
	const { registry, env, root } = family(), { ctx } = registry;
	ctx.storage.sql.exec("DROP TABLE schedule_events");
	ctx.storage.sql.exec("CREATE TABLE schedule_events (delivery TEXT PRIMARY KEY, schedule_id TEXT NOT NULL, at INTEGER NOT NULL, text TEXT NOT NULL, taken INTEGER NOT NULL DEFAULT 0)");
	// The archive is saved, and then setting the alarm for its deletion fails.
	await assert.rejects(registry.archive(root, true), /no such column/);
	assert.equal(ctx.storage.alarm, undefined);
	const upgraded = new Registry(ctx, env);
	assert.equal(ctx.storage.alarm, upgraded.list()[0].deleteAt);
	assert.equal((await upgraded.archive(root, false)).deleteAt, null);
});

test("an upgrade keeps what already happened on GitHub, so that nothing starts a second run", () => {
	const { registry, env } = family(), { ctx } = registry, { sql } = ctx.storage;
	sql.exec("DROP TABLE schedule_events");
	sql.exec("CREATE TABLE schedule_events (delivery TEXT PRIMARY KEY, schedule_id TEXT NOT NULL, at INTEGER NOT NULL, event TEXT NOT NULL, taken INTEGER NOT NULL DEFAULT 0)");
	sql.exec("INSERT INTO schedule_events VALUES ('one', 'flow', 1, '{\"title\":\"Broken\"}', 1)");
	for (let i = 0; i < 2; i++) assert.deepEqual(new Registry(ctx, env).arrivals("flow", 10), [{ id: 1, at: 1, title: "Broken" }]);
});

// Slack's own answers: a 401 that names its metadata, and metadata that offers no way for a client to register itself.
function slackProvider(t) {
	const calls = [];
	t.mock.method(globalThis, "fetch", async (input, init) => {
		const url = new URL(String(input?.url ?? input));
		const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", ...headers } });
		if (url.href === "https://slack.com/api/oauth.v2.user.access") {
			calls.push(new URLSearchParams(String(init.body)));
			return json({ ok: true, access_token: "xoxp-example", token_type: "Bearer", scope: "chat:write" });
		}
		if (url.host !== "mcp.slack.com") throw new Error("Unexpected request to " + url);
		if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return json({ resource: "https://mcp.slack.com", authorization_servers: ["https://mcp.slack.com"], scopes_supported: ["pins:read"] });
		if (url.pathname.startsWith("/.well-known/oauth-authorization-server")) return json({
			issuer: "https://mcp.slack.com", authorization_endpoint: "https://slack.com/oauth/v2_user/authorize", token_endpoint: "https://slack.com/api/oauth.v2.user.access",
			response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], token_endpoint_auth_methods_supported: ["client_secret_post"], code_challenge_methods_supported: ["S256"],
		});
		return json({}, 401, { "www-authenticate": 'Bearer resource_metadata="https://mcp.slack.com/.well-known/oauth-protected-resource"' });
	});
	return calls;
}

test("Slack signs in through the deployment's app, including one saved while it was an ordinary server", async t => {
	const calls = slackProvider(t);
	const ctx = { storage: storage() }, env = { MCP_KEY: "ba".repeat(32) };
	const apps = { slack: { clientId: "app-id", clientSecret: "app-secret" } };
	const slack = catalogEntry("slack"), origin = "https://harness.example";
	const registry = new Registry(ctx, env);
	const listed = async () => (await registry.mcpList(apps)).filter(s => s.name === "slack");
	await registry.mcpPut("slack", "slack", { url: slack.url, headers: {}, tools: null });
	assert.deepEqual((await listed()).map(s => s.builtin), [{ title: "Slack", ready: true, about: "Read and write Slack as you" }]);
	assert.deepEqual(await registry.usableIn("", undefined, apps), []);
	assert.match((await registry.oauthStart("slack", origin, {})).error, /unavailable/);
	const started = new URL((await registry.oauthStart("slack", origin, apps, true)).url);
	assert.equal(started.origin + started.pathname, "https://slack.com/oauth/v2_user/authorize");
	assert.equal(started.searchParams.get("client_id"), "app-id");
	assert.equal(started.searchParams.get("scope"), slack.scope);
	assert.equal(started.searchParams.get("redirect_uri"), origin + "/oauth/callback");
	const query = new URLSearchParams({ code: "code", state: started.searchParams.get("state") });
	assert.deepEqual(await registry.oauthFinish(query.toString(), apps), { server: "slack", title: "Slack" });
	assert.equal(calls[0].get("client_secret"), "app-secret");
	assert.deepEqual(await registry.usableIn("", undefined, apps), ["slack"]);
	assert.equal(await registry.oauthToken("slack", apps), "xoxp-example");
});

test("a person's own server saved as Slack keeps its address, token and tool limit until it is removed", async t => {
	slackProvider(t);
	const apps = { slack: { clientId: "app-id", clientSecret: "app-secret" } };
	const { url } = catalogEntry("slack");
	for (const own of [{ url: "https://example.org/mcp", headers: {}, tools: null }, { url, headers: { Authorization: "Bearer example" }, tools: null }, { url, headers: {}, tools: ["search"] }]) {
		const registry = new Registry({ storage: storage() }, { MCP_KEY: "ba".repeat(32) });
		await registry.mcpPut("slack", "Slack", own);
		const listed = async () => (await registry.mcpList(apps)).filter(s => s.name === "slack");
		assert.deepEqual((await listed()).map(s => s.builtin), [null]);
		assert.deepEqual(await registry.usableIn("", undefined, apps), ["slack"]);
		// A sign-in never replaces it, and the app's credentials go to Slack's address alone.
		const started = await registry.oauthStart("slack", "https://harness.example", apps);
		if (own.url === url) assert.equal(new URL(started.url).searchParams.get("client_id"), "app-id");
		else assert.ok(started.error);
		const kept = await registry.mcpOpen("slack");
		assert.deepEqual({ url: kept.url, headers: kept.headers, tools: kept.tools }, own);
		await registry.mcpRemove("slack");
		assert.deepEqual((await listed()).map(s => s.builtin?.title), ["Slack"]);
	}
});

test("an agent can offer a Slack card only when the deployment can sign in to Slack", async () => {
	const { get, root, env } = await personalRunner();
	const session = get(root);
	await session.send(message("Read the thread"), root);
	const offer = () => session.requestConnection(session.owner(), { kind: "mcp", name: "slack" });
	assert.ok((await offer()).error);
	env.OAUTH_SLACK_CLIENT_ID = "example";
	env.OAUTH_SLACK_CLIENT_SECRET = crypto.randomUUID();
	assert.match((await offer()).message, /Card shown/);
});

test("GitHub card merges session access and resumes only after approval", async () => {
	const { request, root, get, events, env, machine, finish, registry } = await personalRunner();
	env.OAUTH_GITHUB_CLIENT_ID = "example";
	env.OAUTH_GITHUB_CLIENT_SECRET = crypto.randomUUID();
	const session = get(root);
	session.setConnections({ off: ["github", "other"] });
	await session.send(message("Review"), root);
	const offer = await machine().mcp.fetch(new Request("http://mcp.internal/-/connect", { method: "POST", body: JSON.stringify({ kind: "github", name: "github" }) }));
	assert.equal(offer.status, 202);
	const card = events().at(-1);
	const answer = () => request("sessions/" + root + "/connection", { request: card.request, action: "use" });
	assert.equal((await answer()).status, 409);
	await finish();
	const { seal } = await import("../src/vault.ts");
	await registry.mcpPut("github", "GitHub", { url: catalogEntry("github").url, headers: {}, tools: null });
	const record = { clients: {}, tokens: { issuer: "https://github.com", access_token: "example" } };
	registry.sql.exec("UPDATE mcp_oauth SET sealed=? WHERE name='github'", await seal(env.MCP_KEY, "oauth:github", JSON.stringify(record)));
	assert.equal((await answer()).status, 200);
	assert.deepEqual(session.connections(), { off: ["other"] });
	assert.equal(session.reply().turn, 2);
	assert.deepEqual((await (await machine().mcp.fetch(new Request("http://mcp.internal/"))).json()).servers, []);
});

test("signed-in Mac and secret approvals can continue without a manual message or credential in the log", async t => {
	const f = await macSession(t, { mac: false });
	await f.request();
	const { request } = f.events(f.id).at(-1);
	await f.finish(f.id);
	assert.equal((await f.api("/access", "POST", { "content-type": "application/json" }, { request, action: "enable", resume: true })).status, 200);
	assert.equal(f.get(f.id).reply().turn, 2);
	assert.equal(f.get(f.id).reply().state, "running");
	const g = await personalRunner();
	const { id: projectId } = await (await g.request("projects", { name: "Tools" })).json();
	const { id } = await (await g.request("sessions", { projectId })).json();
	const session = g.get(id);
	await session.send(message("Check"), id);
	const name = "SERVICE_KEY", value = crypto.randomUUID();
	await session.requestSecret(session.owner(), { name, reason: "Check", remove: false });
	const card = g.events(id).at(-1);
	await g.finish(id);
	const save = { session: id, request: card.request, name, value, action: "ephemeral", resume: true };
	assert.equal((await g.request("projects/" + projectId + "/secrets", save)).status, 200);
	assert.equal(session.reply().turn, 2);
	assert.equal(session.reply().state, "running");
	assert.ok(!JSON.stringify(g.events(id)).includes(value));
	assert.equal(g.store(id).get("turn").secrets.versions[0].name, name);
});

test("Markdown attachments stay in their session across edits, restarts and forks, with seekable downloads", async t => {
	const { root, get, machine, restart, events, registry, finish } = family();
	const dir = mkdtempSync(join(tmpdir(), "tiny-media-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const bytes = Buffer.alloc(600000, 7);
	bytes.write("....ftypisom");
	const path = join(dir, "clip.mp4");
	writeFileSync(path, bytes);
	writeFileSync(join(dir, "file name.csv"), "abc");
	writeFileSync(join(dir, "tiny.png"), Buffer.from("89504e470d0a1a0a", "hex"));
	writeFileSync(join(dir, "script.png"), "<script>alert(1)</script>");
	writeFileSync(join(dir, "large.mp4"), "");
	truncateSync(join(dir, "large.mp4"), (32 << 20) + 1);
	symlinkSync(path, join(dir, "link.png"));
	const exec = machine().exec.bind(machine());
	machine().exec = (args, opts) => {
		if (args[0] !== "/usr/bin/python3") return exec(args, opts);
		// No video tools on a restored disk. Keep the original available anyway.
		const script = args[3].replace("'/workspace'", JSON.stringify(dir));
		const out = spawnSync(args[0], ["-I", "-c", script, ...args.slice(4)], { env: { PATH: dir } });
		return { stdout: [out.stdout.subarray(0, 3), out.stdout.subarray(3)], exitCode: out.status };
	};
	await get(root).send(message("show it"), root);
	const text = "Result\n![Clip](clip.mp4)\n[CSV](file%20name.csv)\n![Missing](link.png)\n![Missing](none.jpg)\n![Large](large.mp4)\n![Test](tiny.png)\n![Invalid](script.png)";
	await finish(root, JSON.stringify({ type: "tiny.text", text }) + "\n" + result(text));
	const block = events().find(e => e.type === "assistant").message.content[0];
	assert.equal(block.text, text);
	const [clip, csv, symlink, missing, large, image, script] = block.attachments;
	assert.equal(clip.line, 1);
	assert.equal(clip.mime, "video/mp4");
	assert.equal(clip.size, bytes.length);
	assert.equal(symlink.error, "File unavailable");
	assert.equal(missing.error, "File unavailable");
	assert.match(large.error, /32 MiB/);
	assert.equal(image.mime, "image/png");
	assert.equal(script.mime, "application/octet-stream");
	writeFileSync(path, "replaced");
	const session = restart();
	const download = (id, range = null) => session.attachment(id, range, false, false);
	assert.deepEqual(Buffer.from(await download(clip.id).arrayBuffer()), bytes);
	const seek = download(clip.id, "bytes=524286-524290");
	assert.equal(seek.status, 206);
	assert.equal(seek.headers.get("content-range"), "bytes 524286-524290/600000");
	assert.deepEqual(Buffer.from(await seek.arrayBuffer()), bytes.subarray(524286, 524291));
	assert.equal(download(clip.id, "bytes=0-").status, 206);
	assert.equal(download(clip.id, "bytes=600000-").status, 416);
	assert.equal(download("clip.mp4").status, 404);
	assert.equal(await download(csv.id, "bytes=-2").text(), "bc");
	assert.match(download(csv.id).headers.get("content-disposition"), /attachment.*file%20name.csv/);
	const fork = await registry.fork("owner", root, 1);
	assert.deepEqual(Buffer.from(await get(fork.id).attachment(clip.id, null, false, false).arrayBuffer()), bytes);
	assert.equal(get("unrelated").attachment(clip.id, null, false, false).status, 404);
});

test("only a signed-in owner can download reply files, with browser or native authentication", async () => {
	const { a, b, one, two, shared } = invitedPair();
	const owner = a + "." + await one.registry.signedIn({ email: "a@example.org" }, a);
	const other = b + "." + await two.registry.signedIn({ email: "b@example.org" }, b);
	const id = crypto.randomUUID();
	const source = one.get(one.root);
	source.importFile({ id, seq: 1, info: JSON.stringify({ name: "example.csv", mime: "application/octet-stream", size: 3 }) });
	source.importPart({ id, part: 0, data: new TextEncoder().encode("abc").buffer });
	const request = headers => worker.fetch(new Request(`https://h.example/api/sessions/${one.root}/files/${id}?download`, { headers }), shared, {});
	assert.equal((await request({})).status, 401);
	assert.equal((await request({ authorization: "Bearer " + other })).status, 404);
	assert.equal(await (await request({ cookie: "__Host-th-session=" + owner })).text(), "abc");
	const reply = await request({ authorization: "Bearer " + owner, range: "bytes=1-" });
	assert.equal(reply.status, 206);
	assert.equal(await reply.text(), "bc");
	assert.equal(reply.headers.get("x-content-type-options"), "nosniff");
});

test("a preview or range keeps its full length when Workers pulls the first chunk synchronously", async t => {
	const { get, root } = family();
	const session = get(root);
	const id = crypto.randomUUID();
	const bytes = Buffer.from("89504e470d0a1a0a", "hex");
	session.importFile({ id, seq: 1, info: JSON.stringify({ name: "picker.png", mime: "image/png", size: bytes.length }) });
	session.importPart({ id, part: 0, data: Uint8Array.from(bytes).buffer });

	// Node defers the first pull and has no FixedLengthStream. Reproduce workerd's
	// eager read and enforce the byte count it puts on the wire.
	const Stream = globalThis.ReadableStream;
	t.after(() => {
		globalThis.ReadableStream = Stream;
		delete globalThis.FixedLengthStream;
	});
	globalThis.ReadableStream = class extends Stream {
		constructor(source) { super({ ...source, start: source.pull }); }
	};
	globalThis.FixedLengthStream = class extends TransformStream {
		constructor(length) {
			let sent = 0;
			super({
				transform(chunk, controller) { sent += chunk.byteLength; controller.enqueue(chunk); },
				flush() { assert.equal(sent, length); },
			});
		}
	};

	const preview = session.attachment(id, null, true, false);
	assert.deepEqual(Buffer.from(await preview.arrayBuffer()), bytes);
	const range = session.attachment(id, "bytes=2-5", false, true);
	assert.deepEqual(Buffer.from(await range.arrayBuffer()), bytes.subarray(2, 6));
});

// Two accounts on one deployment, through the Worker's routes. `a` owns the project.
async function team() {
	const { a, b, one, two, shared, allow } = invitedPair();
	allow("a@example.org,b@example.org");
	const directory = shared.ACCOUNTS.getByName("main");
	const find = id => (two.registry.preferencesFor(id) ? two : one.registry.preferencesFor(id) ? one : two).get(id);
	const connections = new Map();
	const REGISTRY = { getByName: id => id === a ? one.registry : id === b ? two.registry : connections.get(id) ?? connections.set(id, new Registry({ storage: storage() }, one.env)).get(id) };
	Object.assign(shared, { REGISTRY, SESSION: { getByName: find, get: find, idFromString: String }, MCP_KEY: "ab".repeat(32) });
	for (const f of [one, two]) Object.assign(f.env, shared);
	const client = async (user, f, name, email) => {
		linkAccount(directory, user, email);
		const secret = await f.registry.signedIn({ name, email, provider: "google" }, user);
		return async (path, data?, method = data ? "POST" : "GET") => {
			const pending = [];
			const response = await worker.fetch(new Request(`https://h.example/api/${path}`, {
				method, headers: { authorization: `Bearer ${user}.${secret}`, "content-type": "application/json" }, body: data && JSON.stringify(data),
			}), f.env, { waitUntil: p => pending.push(p) });
			await Promise.all(pending);
			return response;
		};
	};
	const ana = await client(a, one, "Ana", "a@example.org"), ben = await client(b, two, "Ben", "b@example.org");
	const project = await (await ana("projects", { name: "Glide" })).json();
	const invite = (email = "b@example.org", role?) => ana(`projects/${project.id}/members`, { email, role });
	const join = async (role?) => {
		const { invites } = await (await invite(undefined, role)).json();
		return ben(`invitation/${invites.at(-1).id}`, {});
	};
	const start = async (as = ana) => (await (await as("sessions", { projectId: project.id, connections: [] })).json()).id;
	const share = (id, shared = true) => ana(`sessions/${id}`, { shared }, "PATCH");
	return { a, b, one, two, ana, ben, project, invite, join, start, share, connections, directory, shared };
}
const body = async response => (await response).json();

test("a shared project has one set of settings its admins change, and personal default models", async () => {
	const { b, one, two, ana, ben, project, invite, join } = await team();
	assert.deepEqual(await body(ben("projects")), []);
	assert.equal((await ana(`projects/${project.id}/members`, { email: "nobody@example.org" })).status, 409);
	assert.equal((await ben(`projects/${project.id}/members`, { email: "b@example.org" })).status, 409);
	assert.equal((await join("admin")).status, 200);
	assert.match((await body(invite())).error, /already in the project/);
	const [theirs] = await body(ben("projects"));
	assert.equal(theirs.owner.name, "Ana");
	assert.deepEqual(theirs.members.map(m => m.name), ["Ben"]);
	const edit = (as, change) => as(`projects/${project.id}`, { name: "Glide", ...change }, "PUT");
	await edit(ana, { defaultModel: "opus" });
	const suggested = [{ title: "PostHog", url: "https://mcp.posthog.com/mcp" }];
	const saved = await body(edit(ben, { name: "Glide app", repo: "acme/site", defaultModel: "sonnet", suggested }));
	assert.equal(saved.defaultModel, "sonnet");
	const [mine] = await body(ana("projects"));
	assert.deepEqual([mine.name, mine.repo, mine.defaultModel, mine.suggested[0].name, mine.owner], ["Glide app", "acme/site", "opus", "posthog", undefined]);
	assert.equal((await body(ben("projects")))[0].defaultModel, "sonnet");
	// Clients from before suggestions leave them alone. An address can't carry a credential.
	assert.equal((await body(edit(ana, { name: "Glide" }))).suggested.length, 1);
	for (const url of ["https://x.example/mcp?key=1", "https://u:p@x.example/", "http://x.example/"]) {
		assert.equal((await edit(ana, { suggested: [{ title: "X", url }] })).status, 400);
	}
	// A built-in service is declared as itself. GitHub comes with the repository.
	const slack = { title: "Slack", url: "https://mcp.slack.com/mcp" };
	assert.deepEqual((await body(edit(ana, { suggested: [...suggested, slack] }))).suggested.map(s => s.name), ["posthog", "slack"]);
	for (const wrong of [{ ...slack, url: "https://slack.example/mcp" }, { title: "GitHub", url: catalogEntry("github").url }]) {
		assert.equal((await edit(ana, { suggested: [wrong] })).status, 400);
	}
	// One saved under Slack's name for another address, before it was built in, stays gone.
	const stored = () => JSON.parse(one.registry.sql.exec("SELECT settings FROM projects WHERE id = ?", project.id).toArray()[0].settings);
	one.registry.sql.exec("UPDATE projects SET settings = ? WHERE id = ?", JSON.stringify({ ...stored(), suggested: [{ ...suggested[0], name: "posthog" }, { ...slack, url: "https://slack.example/mcp", name: "slack" }] }), project.id);
	assert.deepEqual((await body(ana("projects")))[0].suggested.map(s => s.name), ["posthog"]);
	assert.equal((await edit(ben, { archived: true })).status, 409);
	assert.equal((await ben(`projects/${project.id}/members/someone`, undefined, "DELETE")).status, 409);
	// A member who missed the removal is still out at once, and their copy catches up.
	const missed = two.registry.leaveProject;
	two.registry.leaveProject = async () => { throw new Error("offline"); };
	await assert.rejects(ana(`projects/${project.id}/members/${b}`, undefined, "DELETE"));
	two.registry.leaveProject = missed;
	assert.equal((await edit(ben, { name: "Mine now" })).status, 409);
	assert.deepEqual(await body(ben("projects")), []);
	assert.equal(one.registry.projects()[0].name, "Glide");
});

// The smallest thing the Worker takes for an icon: a header that says 256 by 256, and an end.
const ICON = Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d49484452" + "00000100".repeat(2), "hex"), Buffer.from("0000000049454e44ae426082", "hex")]).toString("base64");

test("a project's icon is its admins' to change, and only people in the project see it", async () => {
	const { a, b, one, two, ana, ben, project, join, connections } = await team();
	const at = path => `projects/${project.id}${path}`;
	const mine = async as => (await body(as("projects")))[0];
	const save = (as, change) => body(as(at(""), { name: "Glide", ...change }, "PUT"));
	assert.equal((await ana(at("/icon"))).status, 404);
	const { icon } = await save(ana, { image: ICON, icon: "made-up" });
	assert.match(icon, /^[0-9a-f]{8}$/);
	// Lists carry its version and never the picture.
	assert.ok(!JSON.stringify(one.registry.projects()).includes(ICON));
	assert.equal((await ben(at("/icon"))).status, 404);
	await join("admin");
	assert.equal((await mine(ben)).icon, icon);
	for (const as of [ana, ben]) {
		const answer = await as(at(`/icon?v=${icon}`));
		assert.equal(Buffer.from(await answer.arrayBuffer()).toString("base64"), ICON);
		assert.equal(answer.headers.get("content-type"), "image/png");
		assert.match(answer.headers.get("cache-control"), /^private.*immutable/);
	}
	assert.equal((await ben(at("/icon"), {}, "POST")).status, 404);
	// A client that knows nothing of icons leaves it, and an emblem chosen meanwhile waits behind it.
	assert.equal((await save(ben, { emblem: "9048" })).icon, icon);
	const next = (await save(ben, { image: ICON })).icon;
	assert.notEqual(next, icon);
	assert.equal((await mine(ana)).icon, next);
	assert.ok("error" in await save(ana, { image: "bm8=" }));
	assert.equal((await mine(ana)).icon, next);
	const back = await save(ana, { image: null });
	assert.deepEqual([back.icon, back.emblem, (await mine(ben)).icon], [undefined, "9048", undefined]);
	assert.equal((await ben(at("/icon"))).status, 404);
	assert.equal(one.registry.ctx.storage.kv.get("icon:" + project.id), undefined);
	// It goes with the project to the next owner, and stops showing to someone who left.
	await save(ana, { image: ICON });
	two.registry.publishProject = async () => {};
	await one.registry.handOver(a, project.id);
	assert.equal(Buffer.from(await two.registry.projectIcon(b, project.id)).toString("base64"), ICON);
	assert.equal(two.registry.iconFor(b, project.id, "someone"), undefined);
});

test("developers work in a project, and only its admins configure it and manage its people", async () => {
	const { a, b, one, two, ana, ben, project, join, invite, start, directory } = await team();
	const at = path => `projects/${project.id}${path}`;
	const refused = async (response, words = /Only an admin/) => { const r = await response; assert.ok([403, 409].includes(r.status)); assert.match((await r.json()).error, words); };
	const role = (as, member, value) => as(at(`/members/${member}`), { role: value }, "PUT");
	const secret = (as, name, version = null) => as(at("/secrets"), { action: "save", name, value: "v", version });
	assert.equal((await invite(undefined, "owner")).status, 400);
	await secret(ana, "TOKEN");
	await join();
	const mine = async () => (await body(ben("projects")))[0];
	assert.equal((await mine()).members[0].role, "developer");

	// Everything the project shares is an admin's to change, whatever the client sends.
	await refused(ben(at(""), { name: "Mine" }, "PUT"));
	await refused(ben(at(""), { name: "Glide", suggested: [{ title: "X", url: "https://x.example/mcp" }] }, "PUT"));
	await refused(ben(at(""), { name: "Glide", emblem: "9048" }, "PUT"));
	await refused(ben(at(""), { name: "Glide", image: ICON }, "PUT"));
	await refused(secret(ben, "EXTRA"));
	const [{ version }] = (await body(ben(at("/secrets")))).secrets;
	await refused(ben(at("/secrets"), { action: "delete", name: "TOKEN", version }));
	await refused(ben(at("/members"), { email: "a@example.org" }));
	await refused(role(ben, b, "admin"));
	assert.equal(one.registry.projects()[0].name, "Glide");
	assert.deepEqual((await body(ana(at("/secrets")))).secrets.map(s => s.name), ["TOKEN"]);
	// Their own sessions, connections and default model stay theirs.
	assert.equal((await body(ben(at(""), { defaultModel: "sonnet" }, "PATCH"))).defaultModel, "sonnet");
	assert.equal((await ben(at(""), { defaultModel: "nope" }, "PATCH")).status, 400);
	assert.equal((await mine()).defaultModel, "sonnet");
	assert.equal((await body(ana("projects")))[0].defaultModel, undefined);
	assert.equal((await ben(`mcp/linear-x?project=${project.id}`, { url: "https://linear.example/mcp", headers: {}, tools: null }, "PUT")).status, 200);
	const id = await start(ben);
	assert.equal((await ben(`sessions/${id}/messages`, { text: "Go", model: "opus", effort: "high" })).status, 202);
	// Their agent learns who can help instead of showing a card nobody can answer. A temporary value is their own.
	const propose = proposal => two.registry.secretAccess(project.id, id, { name: "EXTRA", reason: "Test", remove: false, ...proposal }, b);
	assert.match((await propose({})).error, /ask an admin/);
	const { card } = await propose({ ephemeral: true });
	assert.equal(card.name, "EXTRA");
	assert.equal(two.registry.macAccess(project.id, id, b).admin, false);
	assert.equal(await two.registry.enableMac(project.id, id, "Glide", b), false);
	two.env.NAMESPACE_TOKEN ??= "fixture";
	const asked = await two.get(id).macCommand(b, "request");
	assert.equal(asked.status, 403);
	assert.match(await asked.text(), /only its admins can allow them/);
	assert.equal(two.events(id).some(e => e.type === "harness.mac_request"), false);
	assert.equal(one.registry.projects()[0].mac, undefined);

	// Tools run on everyone's machines. Their agent offers none, and no route takes one from a client.
	const tool = { id: "t-1", name: "Bun", version: "1.5.0", check: "bun --version", script: "install bun" };
	assert.match((await two.get(id).proposeTool(b, tool)).error, /ask an admin/);
	assert.match((await two.registry.addTool(b, project.id, id, "Glide", tool)).error, /Only an admin/);
	await one.registry.changeTools(a, project.id, { add: tool });
	const listed = await body(ben(at("/tools")));
	assert.deepEqual([listed.tools[0].script, listed.tools[0].state], ["install bun", "preparing"]);
	assert.deepEqual((await mine()).tools, [{ name: "Bun", version: "1.5.0" }]);
	await refused(ben(at("/tools/t-1"), undefined, "DELETE"));
	assert.equal((await ben(at("/tools"), tool)).status, 404);

	// A copy that says otherwise changes nothing: the owner's registry decides.
	const copy = two.registry.projects()[0];
	two.registry.storeProject({ ...copy, members: copy.members.map(m => ({ ...m, role: "admin" })) });
	await refused(ben(at(""), { name: "Mine" }, "PUT"));
	await refused(secret(ben, "EXTRA"));
	assert.equal((await mine()).members[0].role, "developer");

	assert.equal((await role(ana, b, "boss")).status, 400);
	assert.equal((await role(ana, b, "admin")).status, 200);
	assert.equal((await body(ben(at(""), { name: "Glide 2", emblem: "9048" }, "PUT"))).emblem, "9048");
	assert.equal((await body(ana("projects")))[0].emblem, "9048");
	// A client that knows nothing of emblems leaves it as it was.
	assert.equal((await body(ben(at(""), { name: "Glide 2" }, "PUT"))).emblem, "9048");
	assert.equal((await secret(ben, "EXTRA")).status, 200);
	assert.deepEqual(await body(ben(at("/tools/t-1"), undefined, "DELETE")), { tools: [] });
	assert.equal(one.registry.projects()[0].tools, undefined);
	// An admin manages people, except the owner, and still can't archive the project or let a new person in.
	await refused(role(ben, a, "developer"), /isn’t in this project/);
	await refused(ben(at(`/members/${a}`), undefined, "DELETE"), /isn’t in this project/);
	await refused(ben(at(""), { name: "Glide 2", archived: true }, "PUT"), /Only Ana/);
	directory.setOwner("a@example.org");
	await refused(ben(at("/members"), { email: "new@example.org" }), /Ask its owner/);
	assert.equal(directory.access("new@example.org"), "denied");
	directory.ctx.storage.kv.put("invitations", ["a@example.org", "b@example.org", "c@example.org"]);
	const [sent] = (await body(ben(at("/members"), { email: "c@example.org", role: "admin" }))).invites;
	assert.deepEqual([sent.role, (await mine()).invites, (await body(ana("projects")))[0].invites], ["admin", [sent], [sent]]);
	assert.deepEqual(await body(worker.fetch(new Request("https://h.example/auth/invitation/" + sent.id), one.env, {})), { id: sent.id, project: "Glide 2", by: "Ben", email: "c…@example.org" });
	// Asking again keeps the link and can change the role.
	assert.deepEqual((await body(ben(at("/members"), { email: "c@example.org", role: "developer" }))).invites, [{ ...sent, role: "developer" }]);

	// Losing the role ends it at once.
	await role(ana, b, "developer");
	await refused(ben(at(`/invites/${sent.id}`), undefined, "DELETE"));
	assert.equal((await mine()).invites, undefined);
	await refused(ben(at(""), { name: "Mine" }, "PUT"));
	assert.equal((await ana(at(`/invites/${sent.id}`), undefined, "DELETE")).status, 200);
	assert.equal((await ben(at(`/members/${b}`), undefined, "DELETE")).status, 200);
});

test("members from before roles stay admins, and an account's project passes to an admin first", async () => {
	const { a, b, one, two, ana, ben, project, join } = await team();
	await join();
	const sql = one.registry.sql;
	const stored = () => JSON.parse(sql.exec("SELECT settings FROM projects WHERE id = ?", project.id).toArray()[0].settings);
	const write = members => sql.exec("UPDATE projects SET settings = ? WHERE id = ?", JSON.stringify({ ...stored(), members }), project.id);
	const { role: _role, ...before } = stored().members[0];
	write([before]);
	assert.equal((await body(ben("projects")))[0].members[0].role, "admin");
	assert.equal((await ben(`projects/${project.id}`, { name: "Renamed" }, "PUT")).status, 200);
	// Once someone chooses a role it stays, also after the registry starts again.
	await ana(`projects/${project.id}/members/${b}`, { role: "developer" }, "PUT");
	assert.equal(new Registry(one.registry.ctx, one.env).projects()[0].members[0].role, "developer");
	// An invitation sent before roles joins its reader as a developer.
	const store = storage();
	store.sql.exec("CREATE TABLE project_invites (id TEXT PRIMARY KEY, project TEXT NOT NULL, host TEXT NOT NULL, email TEXT NOT NULL, at INTEGER NOT NULL, granted INTEGER NOT NULL DEFAULT 0, UNIQUE (project, email))");
	store.sql.exec("INSERT INTO project_invites (id, project, host, email, at) VALUES ('i', 'p', 'h', 'x@example.org', 1)");
	for (let start = 0; start < 2; start++) {
		const [{ role, sender }] = new Accounts({ storage: store }, one.env).projectInvites("h");
		assert.deepEqual([role, sender], ["developer", null]);
	}
	write([{ id: "dev", name: "Dev", email: "d@example.org", role: "developer" }, { ...before, role: "admin" }]);
	two.registry.publishProject = async () => {};
	await one.registry.handOver(a, project.id);
	const [adopted] = two.registry.projects();
	assert.deepEqual([adopted.owner, adopted.members.map(m => m.id)], [undefined, ["dev"]]);
});

test("a project invitation joins only the address it is for, once, and shows wherever its link or account is opened", async () => {
	const { b, two, ana, ben, project, invite, directory, shared } = await team();
	const look = async id => { const r = await worker.fetch(new Request("https://h.example/auth/invitation/" + id), two.env, {}); return { status: r.status, ...await r.json() }; };
	const { invites: [sent] } = await body(invite(" B@example.org "));
	assert.equal(sent.email, "b@example.org");
	// Asking again gives the same link instead of a second invitation.
	assert.deepEqual((await body(invite())).invites, [sent]);
	assert.deepEqual((await body(ana("projects")))[0].invites, [sent]);
	assert.deepEqual(await body(ben("projects")), []);
	// The link names the project, and only hints at the address.
	assert.deepEqual(await look(sent.id), { status: 200, id: sent.id, project: "Glide", by: "Ana", email: "b…@example.org" });
	assert.equal((await look(crypto.randomUUID())).status, 404);
	assert.deepEqual((await body(ben("me"))).invitations, [{ id: sent.id, project: "Glide", by: "Ana" }]);
	assert.deepEqual((await body(ana("me"))).invitations, []);
	// Someone else who has the link can neither join with it nor use it up.
	const wrong = await ana(`invitation/${sent.id}`, {});
	assert.equal(wrong.status, 409);
	assert.match((await wrong.json()).error, /for b…@example\.org/);
	await ana(`invitation/${sent.id}`, undefined, "DELETE");
	assert.deepEqual(await body(ben(`invitation/${sent.id}`, {})), { project: project.id });
	assert.equal((await body(ben("projects")))[0].owner.name, "Ana");
	const [mine] = await body(ana("projects"));
	assert.deepEqual([mine.members.map(m => m.id), mine.invites], [[b], undefined]);
	assert.equal((await ben(`invitation/${sent.id}`, {})).status, 409);
	assert.equal((await look(sent.id)).status, 404);
	// Declined and withdrawn ones are over too, and so are all of them once access is revoked.
	await ana(`projects/${project.id}/members/${b}`, undefined, "DELETE");
	const [declined] = (await body(invite())).invites;
	await ben(`invitation/${declined.id}`, undefined, "DELETE");
	const [withdrawn] = (await body(invite())).invites;
	assert.equal((await ben(`projects/${project.id}/invites/${withdrawn.id}`, undefined, "DELETE")).status, 409);
	assert.equal((await ana(`projects/${project.id}/invites/${withdrawn.id}`, undefined, "DELETE")).status, 200);
	for (const { id } of [declined, withdrawn]) assert.equal((await ben(`invitation/${id}`, {})).status, 409);
	await invite();
	directory.setOwner("a@example.org");
	await directory.changeInvitation(shared.ACCOUNTS.getByName("main").signIn({ provider: "google", subject: "a@example.org", email: "a@example.org" }).user, { action: "revoke", email: "b@example.org", revision: directory.revision() });
	assert.deepEqual((await body(ana("projects")))[0].invites, undefined);
});

test("only the deployment's owner lets a new person in by inviting them to a project, and taking it back undoes that", async () => {
	const { ana, project, invite, directory, a } = await team();
	const email = "new@example.org";
	assert.match((await body(invite(email))).error, /Ask its owner/);
	assert.equal(directory.access(email), "denied");
	directory.setOwner("a@example.org");
	const [sent] = (await body(invite(email))).invites;
	assert.equal(directory.access(email), "invited");
	const other = await body(ana("projects", { name: "Second" }));
	const [second] = (await body(ana(`projects/${other.id}/members`, { email }))).invites;
	const withdraw = (id, invitation) => ana(`projects/${id}/invites/${invitation}`, undefined, "DELETE");
	await withdraw(project.id, sent.id);
	assert.equal(directory.access(email), "invited");
	await withdraw(other.id, second.id);
	assert.equal(directory.access(email), "denied");
	// Someone who signed in keeps the access they had, and a revoked person needs a deliberate reinvitation.
	const [third] = (await body(invite(email))).invites;
	assert.ok(directory.signIn({ provider: "google", subject: "new", email }).user);
	await withdraw(project.id, third.id);
	assert.equal(directory.access(email), "invited");
	directory.reconcile = async () => {};
	await directory.changeInvitation(a, { action: "revoke", email, revision: directory.revision() });
	assert.match((await body(invite(email))).error, /was revoked/);
	assert.equal(directory.access(email), "denied");
});

test("GitHub is on in every session of a person who connected it, except a reader", async () => {
	const { request, root, get, env, machine, registry, restart } = await personalRunner();
	const { seal } = await import("../src/vault.ts");
	const { id: projectId } = await (await request("projects", { name: "Truco" })).json();
	await registry.mcpPut("github", "GitHub", { url: catalogEntry("github").url, headers: {}, tools: null });
	registry.sql.exec("UPDATE mcp_oauth SET sealed=? WHERE name='github'", await seal(env.MCP_KEY, "oauth:github", JSON.stringify({ clients: {}, tokens: { issuer: "https://github.com", access_token: "mine" } })));
	// A project and a session from when both could go without it.
	registry.ctx.storage.kv.put("github:" + projectId, false);
	new Registry(registry.ctx, env);
	assert.deepEqual([...registry.ctx.storage.kv.list({ prefix: "github:" })], []);
	const { id } = await (await request("sessions", { projectId, connections: [] })).json();
	assert.deepEqual(get(id).mcpAccess().choice, { on: ["github"] });
	assert.deepEqual(get(id).setConnections({ on: [] }), { on: ["github"] });
	assert.deepEqual(get(root).setConnections({ off: ["github"] }), { off: [] });
	const setup = get(id).ctx.storage.kv.get("setup");
	get(id).ctx.storage.kv.put("setup", { ...setup, reader: root });
	assert.deepEqual([get(id).connections(), get(id).mcpAccess().choice], [{ on: [] }, { on: [] }]);
});

test("a session is private until its owner shares it, then members read, write, stop and fork it on the owner's plan", async () => {
	const { a, b, one, two, ana, ben, project, join, start, share } = await team();
	const id = await start();
	const message = { text: "Look into it", model: "opus", effort: "high" };
	assert.equal((await ana(`sessions/${id}/messages`, message)).status, 202);
	await one.finish(id, result("Found it"));
	assert.equal((await share(id)).status, 200);
	const reach = async () => (await Promise.all(["", "/stream", "/files/x"].map(path => ben(`sessions/${id}${path}`)))).map(r => r.status);
	assert.equal((await reach())[0], 404); // Shared, but Ben isn't in the project.
	await share(id, false);
	await join();
	assert.deepEqual(await reach(), [404, 404, 404]);
	assert.deepEqual(await body(ben("sessions?shared=1")), []);
	await share(id);
	const [listed] = await body(ben("sessions?shared=1"));
	assert.deepEqual([listed.id, listed.owner], [id, { id: a, name: "Ana" }]);
	assert.equal((await body(ben("sessions"))).some(s => s.id === id), false);
	assert.equal((await ben(`sessions/${id}`)).status, 200);

	// Ben's message runs in Ana's session. His own choice of model doesn't apply.
	assert.equal((await ben(`sessions/${id}/messages`, { ...message, text: "Now fix it", model: "sonnet" })).status, 202);
	const launch = one.machine(id).cli.launches[1];
	assert.match(launch, /"Ben" sent this message\..*Now fix it$/s);
	const sent = one.events(id).filter(e => e.type === "harness.user");
	assert.deepEqual(sent.map(e => [e.by?.name, e.model]), [[undefined, "opus"], ["Ben", "opus"]]);
	assert.equal((await ben(`sessions/${id}/stop`, {})).status, 200);
	for (const [path, data, method] of [["", { shared: false }, "PATCH"], ["", { archived: true }, "PATCH"], ["", { title: "Mine" }, "PATCH"], ["", undefined, "DELETE"], ["/mcp", { on: [] }, "PUT"], ["/mac/desktop", {}, "POST"], ["/web", { opening: true }, "POST"], ["/connection", { request: "x", action: "use" }, "POST"]]) {
		assert.equal((await ben(`sessions/${id}${path}`, data, method)).status, 403, path);
	}
	await one.claude.disconnect();
	assert.equal((await body(ben(`sessions/${id}/messages`, message))).code, "owner-plan");

	// Threads follow their session. Moving, unsharing or archiving ends access.
	const thread = one.registry.insert({ title: "Part", projectId: project.id, scheduleId: null, run: false, parentId: id }).id;
	assert.equal((await ben(`sessions/${thread}`)).status, 200);
	const other = one.registry.saveProject(null, { name: "Other", repo: "", branch: "main", archived: false, accountCheckout: false });
	await one.registry.move(id, other.id);
	assert.equal(one.registry.list().find(s => s.id === id).shared, undefined);
	await one.registry.move(id, project.id);
	assert.equal((await ben(`sessions/${id}`)).status, 404);
	await share(id);
	await one.registry.archive(id, true);
	assert.equal((await ben(`sessions/${thread}`)).status, 404);
	assert.equal(two.registry.list().some(s => s.id === id), false);
});

test("losing access closes a member's open stream and leaves the owner's", async t => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.now() });
	const { b, one, ana, ben, project, join, start, share } = await team();
	await join();
	const id = await start();
	await ana(`sessions/${id}/messages`, { text: "Go", model: "opus", effort: "high" });
	await share(id);
	const closed = async (reader) => {
		for (;;) {
			const next = await Promise.race([reader.read(), new Promise(resolve => setImmediate(() => resolve("open")))]);
			if (next === "open") return false;
			if (next.done) return true;
		}
	};
	const open = async (as) => (await as(`sessions/${id}/stream`)).body.getReader();
	const owner = await open(ana), guest = await open(ben);
	assert.equal(await closed(guest), false);
	await share(id, false);
	assert.equal(await closed(guest), true);
	assert.equal(await closed(owner), false);
	await share(id);
	const again = await open(ben);
	await ana(`projects/${project.id}/members/${b}`, undefined, "DELETE");
	t.mock.timers.tick(15_000);
	for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
	assert.equal(await closed(again), true);
	assert.equal(await closed(owner), false);
	one.get(id).closeStreams();
});

test("a shared session reads only what its project shares, and a private one never leaks through it", async () => {
	const { one, two, ana, ben, join, start, share } = await team();
	await join();
	const [open, secret, visible, mine] = [await start(), await start(), await start(), await start(ben)];
	for (const [f, as, id, text] of [[one, ana, open, "Shared question"], [one, ana, secret, "Salary review"], [one, ana, visible, "Release notes"], [two, ben, mine, "Private draft"]]) {
		await as(`sessions/${id}/messages`, { text, model: "opus", effort: "high" });
		if (id !== open && id !== mine) await f.finish(id, result(`${text} done`));
	}
	const reads = async (f, id) => (await (await f.api(id, "sessions")).json()).sessions.map(s => s.id);
	assert.deepEqual(new Set(await reads(one, open)), new Set([secret, visible, one.root].filter(id => id !== one.root)));
	await share(open);
	await share(visible);
	assert.deepEqual(await reads(one, open), [visible]);
	assert.equal((await one.api(open, `sessions/${secret}/history`)).status, 404);
	assert.equal((await one.api(open, `sessions/${visible}/history`)).status, 200);
	assert.equal((await one.api(open, `sessions/${secret}/message`, "Tell me the salaries")).status, 404);
	// Ben's own private session reads his work and what Ana shared.
	assert.deepEqual(new Set(await reads(two, mine)), new Set([open, visible]));
	const history = await (await two.api(mine, `sessions/${visible}/history`)).json();
	assert.equal(history.owner, "Ana");
	assert.match(JSON.stringify(history.messages), /Release notes done/);
	assert.equal((await two.api(mine, `sessions/${secret}`)).status, 404);
	assert.equal((await two.api(mine, `sessions/${visible}/message`, "Hi")).status, 409);
	await share(visible, false);
	assert.equal((await two.api(mine, `sessions/${visible}`)).status, 404);
});

test("a shared session can page past the first 20 sessions its project shares", async () => {
	const { a, one, ana, start, share } = await team();
	const [caller, ...others] = await Promise.all(Array.from({ length: 22 }, () => start()));
	for (const id of [caller, ...others]) await share(id);
	// The caller is the newest, so it takes a row of the first page.
	await ana(`sessions/${caller}/messages`, { text: "What did we decide?", model: "opus", effort: "high" });
	const { next } = await body(one.api(caller, "sessions"));
	assert.ok(next, "21 other sessions need a second page");
	const seen = await one.registry.peers(a, caller);
	assert.equal(seen.length, 21);
	assert.ok(seen.every(s => others.includes(s.id)));
});

test("members use the project's secrets, which stay sealed when the project changes owners", async () => {
	const { a, b, one, two, ana, ben, project, join, start } = await team();
	const put = (as, name, value, version = null) => as(`projects/${project.id}/secrets`, { action: "save", name, value, version });
	assert.equal((await put(ana, "TOKEN", "one")).status, 200);
	assert.equal((await ben(`projects/${project.id}/secrets`)).status, 404);
	await join("admin");
	assert.equal((await put(ben, "EXTRA", "two")).status, 200);
	const { secrets } = await body(ben(`projects/${project.id}/secrets`));
	assert.deepEqual(secrets.map(s => s.name).sort(), ["EXTRA", "TOKEN"]);
	assert.deepEqual(two.registryStore.kv.list({ prefix: "secret:" }), []);
	const id = await start(ben);
	await ben(`sessions/${id}/messages`, { text: "Go", model: "opus", effort: "high" });
	const session = two.get(id);
	const env = () => session.commandSecrets(b, session.turn);
	assert.deepEqual(await env(), { TOKEN: "one", EXTRA: "two" });
	await one.registry.handOver(a, project.id);
	assert.deepEqual(await env(), { TOKEN: "one", EXTRA: "two" });
	const [adopted] = two.registry.projects();
	assert.deepEqual([adopted.owner, adopted.members], [undefined, undefined]);
	assert.equal((await put(ben, "TOKEN", "three", secrets.find(s => s.name === "TOKEN").version)).status, 200);
	assert.equal((await body(ben(`projects/${project.id}/secrets`))).secrets.length, 2);
});

test("leaving a project keeps a person's sessions, privately and without its secrets", async () => {
	const { b, two, ana, ben, project, join, start } = await team();
	await join();
	await ana(`projects/${project.id}/secrets`, { action: "save", name: "TOKEN", value: "one", version: null });
	const id = await start(ben);
	await ben(`sessions/${id}/messages`, { text: "Go", model: "opus", effort: "high" });
	await ben(`sessions/${id}`, { shared: true }, "PATCH");
	const saved = await two.registry.scheduleSave(b, null, { ...daily, projectId: project.id, model: "opus", effort: "high", on: true, timezone: "UTC" });
	assert.equal((await ana(`sessions/${id}`)).status, 200);
	const session = two.get(id), turn = session.turn;
	assert.equal((await ben(`projects/${project.id}/members/${b}`, undefined, "DELETE")).status, 200);
	assert.deepEqual(await session.commandSecrets(b, turn), {});
	assert.equal(turn.stopping, true);
	const [row] = two.registry.list().filter(s => s.id === id);
	assert.deepEqual([row.projectId, row.shared], [null, undefined]);
	assert.equal((await ana(`sessions/${id}`)).status, 404);
	const [schedule] = two.registry.schedules();
	assert.deepEqual([schedule.id, schedule.settings.on, schedule.settings.projectId, schedule.next], [saved.id, false, null, null]);
	assert.deepEqual((await body(ana("projects")))[0].members, undefined);
});

test("forking a coworker's session makes a private copy on your plan that continues from the visible conversation", async () => {
	const { a, b, one, two, ana, ben, project, join, start, share } = await team();
	await join();
	const id = await start();
	await ana(`sessions/${id}/messages`, { text: "Find the bug", model: "opus", effort: "high" });
	await one.finish(id, result("It is in the parser"));
	await share(id);
	await ben(`sessions/${id}/messages`, { text: "Which line?" });
	await one.finish(id, result("Line 7"));
	assert.equal((await ben(`sessions/${id}/fork`, { turn: 9 })).status, 409);
	const response = await ben(`sessions/${id}/fork`, { turn: 2, model: "sonnet", effort: "high" });
	assert.equal(response.status, 201);
	const fork = await response.json();
	assert.deepEqual([fork.model, fork.projectId, fork.shared], ["sonnet", project.id, undefined]);
	const copy = two.get(fork.id);
	assert.equal(copy.owner(), b);
	assert.equal(copy.snapshotId(), one.get(id).snapshotId());
	assert.deepEqual(copy.savedDisks().map(d => typeof d === "object" ? d.id : d), one.get(id).savedDisks().map(d => typeof d === "object" ? d.id : d).slice(-1));
	const asked = two.events(fork.id).filter(e => e.type === "harness.user");
	assert.deepEqual(asked.map(e => e.by), [{ id: a, name: "Ana" }, undefined]);
	assert.equal(two.events(fork.id).some(e => e.type === "harness.saved"), false);
	assert.equal((await ana(`sessions/${fork.id}`)).status, 404);
	assert.equal((await ben(`sessions/${fork.id}/messages`, { text: "Fix it", model: "sonnet", effort: "high" })).status, 202);
	assert.match(JSON.stringify(two.machine(fork.id).cli), /It is in the parser/);
	assert.equal(one.registry.list().some(s => s.id === fork.id), false);
});

test("a shared schedule and its later runs are visible to members, and only its owner can change it", async () => {
	const { a, one, ana, ben, project, join } = await team();
	await join();
	const settings = { ...daily, projectId: project.id, model: "opus", effort: "high", on: true, timezone: "UTC" };
	const { id } = await body(ana("schedules", settings));
	const before = await body(ana(`schedules/${id}/run`, {}));
	await one.finish(before.session, result("Private run"));
	assert.deepEqual(await body(ben("schedules?shared=1")), []);
	assert.equal((await body(ana(`schedules/${id}`, { shared: true }, "PATCH"))).settings.shared, true);
	// An older client saves the schedule without the setting.
	assert.equal((await body(ana(`schedules/${id}`, settings, "PUT"))).settings.shared, true);
	const run = await body(ana(`schedules/${id}/run`, {}));
	const [theirs] = await body(ben("schedules?shared=1"));
	assert.deepEqual([theirs.id, theirs.owner], [id, { id: a, name: "Ana" }]);
	const calendar = await body(ben(`schedules/calendar?shared=1&from=${Date.now() - 60_000}&to=${Date.now() + 86_400_000 * 2}`));
	assert.deepEqual(calendar.runs.map(r => r.session), [null, run.session]);
	assert.ok(calendar.planned[id].length);
	assert.deepEqual((await body(ben(`schedules/${id}/runs?shared=1`))).map(r => r.session), [run.session, null]);
	assert.equal((await ben(`sessions/${run.session}`)).status, 200);
	assert.equal((await ben(`sessions/${before.session}`)).status, 404);
	assert.equal((await ben(`schedules/${id}/run`, {})).status, 409);
	assert.equal((await ben(`schedules/${id}`, { shared: false }, "PATCH")).status, 409);
	// Without a project there is nobody to share with.
	assert.equal((await body(ana(`schedules/${id}`, { ...settings, projectId: null, shared: true }, "PUT"))).settings.shared, false);
});

test("a Slack workspace connected before members had accounts keeps its installer, channels and threads", async () => {
	const ctx = { storage: storage() }, { sql, kv } = ctx.storage;
	sql.exec("CREATE TABLE links (project TEXT, channel TEXT, name TEXT, locked INTEGER, PRIMARY KEY(project,channel))");
	sql.exec("CREATE TABLE pins (thread TEXT PRIMARY KEY, project TEXT, session TEXT)");
	sql.exec("CREATE TABLE inbox (id TEXT PRIMARY KEY, thread TEXT, data TEXT, state TEXT, created INTEGER, retry INTEGER DEFAULT 0)");
	sql.exec("INSERT INTO links VALUES ('p','C1','bugs',0)");
	sql.exec("INSERT INTO pins VALUES ('C1:1.0','p','s')");
	sql.exec("INSERT INTO inbox VALUES ('Ev1','C1:1.0','{}','ready',1,0)");
	kv.put("install", { id: "T1", name: "Team", bot: "B1", origin: "https://h.example", user: "u", member: "U1", version: "v", sealed: { iv: "", data: "" } });
	kv.put("suspended", "u");
	const state = () => JSON.stringify([["members", "links", "pins", "inbox"].map(t => sql.exec("SELECT * FROM " + t).toArray()), kv.get("install"), kv.get("suspended")]);
	// An upgrade that stops halfway leaves everything as it was, and the next start finishes it.
	const before = JSON.stringify([kv.get("install"), sql.exec("SELECT * FROM pins").toArray()]);
	const exec = sql.exec;
	sql.exec = (query, ...values) => { if (query.startsWith("INSERT INTO members")) throw new Error("evicted"); return exec(query, ...values); };
	assert.throws(() => new Slack(ctx, {}), /evicted/);
	sql.exec = exec;
	assert.equal(JSON.stringify([kv.get("install"), sql.exec("SELECT * FROM pins").toArray()]), before);
	new Slack(ctx, {});
	assert.deepEqual(sql.exec("SELECT * FROM members").toArray(), [{ user: "u", member: "U1", version: "v", suspended: 1 }]);
	assert.deepEqual(sql.exec("SELECT * FROM pins").toArray(), [{ thread: "C1:1.0", project: "p", session: "s", user: "u" }]);
	assert.equal(sql.exec("SELECT user FROM inbox").one().user, "u");
	assert.equal(kv.get("install").user, undefined);
	const done = state();
	new Slack(ctx, {});
	assert.equal(state(), done);
});

test("deleting an account passes its shared projects on and ends its members' access to its sessions", async () => {
	const { a, b, one, two, ana, ben, project, join, start, share } = await team();
	await join();
	await ana(`projects/${project.id}/secrets`, { action: "save", name: "TOKEN", value: "one", version: null });
	const id = await start();
	await share(id);
	assert.equal((await ben(`sessions/${id}`)).status, 200);
	// Retried from the start after an interruption, it hands the project over once.
	const adopt = two.registry.adoptProject;
	two.registry.adoptProject = async () => { throw new Error("offline"); };
	await assert.rejects(one.registry.handOver(a, project.id));
	two.registry.adoptProject = adopt;
	await one.registry.handOver(a, project.id);
	await ben(`projects/${project.id}`, { name: "Ben's" }, "PUT");
	await one.registry.handOver(a, project.id);
	await one.registry.eraseData();
	const [mine] = await body(ben("projects"));
	assert.deepEqual([mine.name, mine.owner, mine.members], ["Ben's", undefined, undefined]);
	assert.equal((await ben(`sessions/${id}`)).status, 404);
	assert.deepEqual(await body(ben("sessions?shared=1")), []);
	assert.equal((await body(ben(`projects/${project.id}/secrets`))).secrets[0].name, "TOKEN");
});

test("an agent in a shared session sees only shared schedules, and can propose one", async () => {
	const { a, one, ana, project, join, start, share } = await team();
	await join();
	const settings = { ...daily, projectId: project.id, model: "opus", effort: "high", on: true, timezone: "UTC" };
	const mine = await body(ana("schedules", { ...settings, name: "Payroll" }));
	const ours = await body(ana("schedules", { ...settings, name: "Digest", shared: true }));
	const id = await start();
	await ana(`sessions/${id}/messages`, { text: "Go", model: "opus", effort: "high" });
	const props = { session: id, user: a };
	const call = (path, data?) => new SchedulesEgress({ props }, one.env).fetch(new Request(`http://schedules.internal/${path}`, { method: data ? "POST" : "GET", body: data && JSON.stringify(data) }));
	const names = async () => (await body(call(""))).schedules.map(s => s.name);
	assert.deepEqual((await names()).sort(), ["Digest", "Payroll"]);
	await share(id);
	assert.deepEqual(await names(), ["Digest"]);
	assert.equal((await call(mine.id)).status, 404);
	assert.equal((await call(ours.id)).status, 200);
	const proposed = await call("", { name: "Triage", prompt: "Triage issues", repeat: { days: ["mon"], at: "09:00" }, timezone: "UTC", shared: true });
	assert.ok(proposed.ok, await proposed.clone().text());
	const card = one.events(id).find(e => e.type === "harness.schedule");
	assert.equal(card.shared, true);
	// The switch on the card decides, not the agent.
	const { id: schedule, proposal } = one.registry.schedules().find(s => s.proposal);
	assert.equal((await ana(`schedules/${schedule}/start`, { proposal: proposal.id, shared: false })).status, 200);
	assert.equal(one.registry.schedules().find(s => s.id === schedule).settings.shared, false);
});

// What `tiny artifacts publish` sends: the page, then a JPEG of it.
const JPEG = Buffer.from([255, 216, 255, 224, 1, 2, 3, 255, 217]);
async function publishing(f, session, html, { id = "", title = id ? undefined : "Report", preview = JPEG, size = Buffer.byteLength(html) } = {}) {
	const sent = Buffer.concat([Buffer.from(html), preview]);
	const query = new URLSearchParams({ page: String(size), ...(title !== undefined && { title }) });
	return f.machine(session).artifacts.fetch(new Request(`http://artifacts.internal/${id}?${query}`, { method: "POST", body: sent, headers: { "content-length": String(sent.length) } }));
}
async function publish(f, session, html, options?) {
	const response = await publishing(f, session, html, options);
	const result = await response.json();
	assert.ok(response.ok, result.error);
	return result;
}

// Two accounts with a session of Ana's in their project that has run once, so its gateways are connected.
async function gallery() {
	const t = await team();
	await t.join();
	const begin = async (as = t.ana, f = t.one) => {
		const id = await t.start(as);
		await as(`sessions/${id}/messages`, { text: "Make a page", model: "opus", effort: "high" });
		await f.finish(id, result("Done"));
		return id;
	};
	const text = async (as, path) => {
		const response = await as(`artifacts/${path}`);
		return response.ok ? response.text() : response.status;
	};
	return { ...t, begin, text, session: await begin() };
}

test("publishing again keeps an artifact's link, shows the latest version and leaves a card for each", async () => {
	const { one, ana, session, text } = await gallery();
	const first = await publish(one, session, "<!doctype html><title>One</title>", { title: "Launch  report" });
	assert.deepEqual([first.title, first.version, first.link, first["open to"]], ["Launch report", 1, `https://h.example/a/${first.id}`, "the user only"]);
	const second = await publish(one, session, "<!doctype html><title>Two é</title>", { id: first.id });
	assert.deepEqual([second.id, second.title, second.version], [first.id, "Launch report", 2]);
	assert.deepEqual(one.events(session).filter(e => e.type === "harness.artifact").map(({ artifact, version, title }) => [artifact, version, title]),
		[[first.id, 1, "Launch report"], [first.id, 2, "Launch report"]]);

	const [listed] = await body(ana("artifacts"));
	assert.deepEqual([listed.id, listed.version, listed.session, listed.url, listed.publicUrl, listed.link], [first.id, 2, session, first.link, null, undefined]);
	const response = await ana(`artifacts/${first.id}/page`);
	assert.match(await response.text(), /^<!doctype html><meta http-equiv="Content-Security-Policy"[^]*<title>Two é<\/title>$/);
	// The page never runs as this site, whoever wrote it.
	assert.match(response.headers.get("content-security-policy"), /connect-src data: blob:;.*frame-ancestors 'self'; sandbox allow-scripts/);
	assert.doesNotMatch(response.headers.get("content-security-policy"), /allow-same-origin|allow-top-navigation/);
	assert.equal(response.headers.get("cache-control"), "private, no-store");
	assert.match(await text(ana, `${first.id}/page?version=1`), /One/);
	assert.deepEqual([await text(ana, `${first.id}/page?version=3`), await text(ana, `${first.id}/page?version=x`), await text(ana, `${crypto.randomUUID()}/page`)], [404, 404, 404]);
	assert.deepEqual(Buffer.from(await (await ana(`artifacts/${first.id}/preview`)).arrayBuffer()), JPEG);
	assert.deepEqual((await body(ana(`artifacts/${first.id}`))).versions.map(v => v.version), [2, 1]);
	// Its source comes back without what the harness adds, for a later session to edit.
	const source = await one.machine(session).artifacts.fetch(new Request(`http://artifacts.internal/${first.id}`));
	assert.equal(await source.text(), "<!doctype html><title>Two é</title>");
});

test("the gateway refuses pages it cannot keep and leaves nothing behind", async () => {
	const { one, session, shared } = await gallery();
	const refused = async (html, options?) => {
		const response = await publishing(one, session, html, options);
		return [response.status, (await response.json()).error];
	};
	assert.match((await refused("x".repeat((8 << 20) + 1)))[1], /up to 8 MiB/);
	assert.equal((await refused("<p>", { title: "a".repeat(81) }))[0], 400);
	assert.equal((await refused("<p>", { title: "" }))[0], 400);
	assert.equal((await refused("<p>", { preview: Buffer.from("<svg>") }))[0], 400);
	assert.equal((await refused("<p>", { preview: Buffer.concat([JPEG, Buffer.alloc(500_000)]) }))[0], 413);
	assert.match((await refused(Buffer.from([60, 112, 62, 255])))[1], /UTF-8/);
	await publish(one, session, "<p>");
	assert.equal((await refused("<p>", { id: crypto.randomUUID() }))[0], 409);
	const [kept] = one.registry.artifacts();
	assert.equal(one.registry.artifacts().length, 1);
	// The person deletes the artifact while its next version is on the way.
	const reserve = one.registry.artifactReserve.bind(one.registry);
	one.registry.artifactReserve = async (...args) => {
		const reserved = await reserve(...args);
		await one.registry.artifactRemove(kept.id);
		return reserved;
	};
	assert.deepEqual(await refused("<p>late</p>", { id: kept.id }), [409, "This artifact is no longer available."]);
	one.registry.artifactReserve = reserve;
	assert.equal(shared.ARTIFACT.getByName(kept.id).owner(), undefined);
	// Storage that fails leaves a row without a version, which nobody sees and the next hour's publishing clears.
	const save = Artifact.prototype.save;
	Artifact.prototype.save = () => { throw new Error("offline"); };
	await assert.rejects(publishing(one, session, "<p>"));
	Artifact.prototype.save = save;
	assert.deepEqual(one.registry.artifacts(), []);
	const rows = () => one.registry.sql.exec("SELECT id FROM artifacts").toArray().length;
	assert.equal(rows(), 1);
	one.registry.sql.exec("UPDATE artifacts SET created_at = 1");
	await publish(one, session, "<p>");
	assert.equal(rows(), 1);
});

test("an artifact is open to its owner, then to the people of its shared session or its project, and never less than its session", async () => {
	const { a, one, ana, ben, project, session, share, text, begin } = await gallery();
	const { id } = await publish(one, session, "<p>Draft</p>");
	await publish(one, session, "<p>Final</p>", { id });
	const theirs = async () => [await text(ben, `${id}/page`), (await body(ben("artifacts?shared=1"))).length];
	assert.deepEqual(await theirs(), [404, 0]);
	const change = async (as, data) => (await as(`artifacts/${id}`, data, "PATCH")).status;
	assert.equal(await change(ben, { shared: true }), 404);

	// Shared by itself, its latest version is open and neither its session nor its drafts are.
	assert.equal(await change(ana, { shared: true }), 200);
	const [listed] = await body(ben("artifacts?shared=1"));
	assert.deepEqual([listed.owner, listed.session, listed.shared, listed.withSession], [{ id: a, name: "Ana" }, null, true, false]);
	assert.match(await text(ben, `${id}/page`), /Final/);
	assert.equal(await text(ben, `${id}/page?version=1`), 404);
	assert.equal(await text(ben, `${id}/preview?version=1`), 404);
	assert.deepEqual((await body(ben(`artifacts/${id}`))).versions.map(v => v.version), [2]);
	for (const [data, method] of [[{ title: "Mine" }, "PATCH"], [{ public: true }, "PATCH"], [undefined, "DELETE"]]) assert.equal((await ben(`artifacts/${id}`, data, method)).status, 403);
	assert.deepEqual(await body(ben("artifacts")), []);
	await change(ana, { shared: false });
	assert.deepEqual(await theirs(), [404, 0]);

	// A shared session shares what it published, drafts included, until it is private again.
	await share(session);
	assert.equal((await body(ben("artifacts?shared=1")))[0].session, session);
	assert.match(await text(ben, `${id}/page?version=1`), /Draft/);
	await share(session, false);
	assert.deepEqual(await theirs(), [404, 0]);

	// Deleting the session keeps the page, and whoever could open it still can.
	await share(session);
	await ana(`sessions/${session}`, undefined, "DELETE");
	assert.match(await text(ben, `${id}/page`), /Final/);
	assert.equal(await text(ben, `${id}/page?version=1`), 404);
	assert.equal((await body(ana("artifacts")))[0].session, null);
	assert.match(await text(ana, `${id}/page?version=1`), /Draft/);

	// It moves with its session, and is private in the new place.
	const other = one.registry.saveProject(null, { name: "Other", repo: "", branch: "main", archived: false, accountCheckout: false });
	const second = await begin();
	const moved = await publish(one, second, "<p>Moves</p>");
	await ana(`artifacts/${moved.id}`, { shared: true }, "PATCH");
	assert.match(await text(ben, `${moved.id}/page`), /Moves/);
	await ana(`sessions/${second}`, { projectId: other.id }, "PATCH");
	assert.equal(await text(ben, `${moved.id}/page`), 404);
	const row = (await body(ana("artifacts"))).find(entry => entry.id === moved.id);
	assert.deepEqual([row.projectId, row.shared], [other.id, false]);

	await ana(`projects/${project.id}/members/${(await body(ana("projects"))).find(p => p.id === project.id).members[0].id}`, undefined, "DELETE");
	assert.deepEqual(await theirs(), [404, 0]);
});

test("only the owner can open an artifact to the public, and a link they turn off never works again", async () => {
	const { one, ana, session } = await gallery();
	const { id } = await publish(one, session, "<!doctype html><p>One</p>", { title: 'A "big" <launch>' });
	const open = url => worker.fetch(new Request(url), one.env, {});
	const change = async (on) => (await body(ana(`artifacts/${id}`, { public: on }, "PATCH"))).publicUrl;
	const link = await change(true);
	assert.match(link, /^https:\/\/h\.example\/pub\/[\w-]{64}$/);
	assert.equal(await change(true), link);
	const page = await open(link), html = await page.text();
	assert.match(html, /One/);
	assert.match(html, /og:title" content="A &#34;big&#34; &#60;launch&#62;"/);
	assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'; sandbox allow-scripts/);
	assert.match(page.headers.get("x-robots-tag"), /noindex/);
	assert.equal((await open(link + ".jpg")).headers.get("content-type"), "image/jpeg");
	// The agent learns that its next version is public at once, and has no way to change who can open it.
	const next = await publish(one, session, "<p>Two</p>", { id });
	assert.equal(next["open to"], "anyone with its public link");
	assert.match(next.note, /anyone with that link can already see this version/);
	assert.match(await (await open(link)).text(), /Two/);
	for (const method of ["PATCH", "DELETE", "PUT"]) {
		const tried = await one.machine(session).artifacts.fetch(new Request(`http://artifacts.internal/${id}`, { method, body: method === "DELETE" ? undefined : '{"public":false}' }));
		assert.equal(tried.status, 404, method);
	}
	const made = link.slice(0, -1) + (link.endsWith("A") ? "B" : "A");
	const count = one.env.ARTIFACT.stores.size;
	assert.equal((await open(made)).status, 404);
	assert.equal(one.env.ARTIFACT.stores.size, count);

	assert.equal(await change(false), null);
	assert.equal((await open(link)).status, 404);
	assert.equal((await open(link + ".jpg")).status, 404);
	const renewed = await change(true);
	assert.notEqual(renewed, link);
	assert.equal((await open(link)).status, 404);
	// It ends with access to the account, and with the artifact.
	one.registry.ctx.storage.kv.put("revoked", "done");
	assert.equal((await open(renewed)).status, 404);
	one.registry.ctx.storage.kv.delete("revoked");
	assert.equal((await open(renewed)).status, 200);
	assert.equal((await ana(`artifacts/${id}`, undefined, "DELETE")).status, 200);
	assert.equal((await open(renewed)).status, 404);
	assert.deepEqual(await body(ana("artifacts")), []);
});

test("a session updates its project's artifacts, and one others can direct leaves private ones alone", async () => {
	const { one, two, ana, ben, share, session, begin } = await gallery();
	const { id } = await publish(one, session, "<p>Weekly</p>");
	const next = await begin();
	const listed = async (f, caller) => (await (await f.machine(caller).artifacts.fetch(new Request("http://artifacts.internal/"))).json()).artifacts;
	const status = async (f, caller, artifact = id) => (await publishing(f, caller, "<p>Next</p>", { id: artifact })).status;
	assert.deepEqual((await listed(one, next)).map(a => [a.id, a["can update"]]), [[id, true]]);
	assert.equal(await status(one, next), 200);
	assert.equal((await body(ana("artifacts")))[0].session, next);

	// A shared session is directed by others, so a private artifact is neither listed, readable nor theirs to change.
	const open = await begin();
	await share(open);
	assert.deepEqual(await listed(one, open), []);
	assert.equal(await status(one, open), 409);
	assert.equal((await one.machine(open).artifacts.fetch(new Request(`http://artifacts.internal/${id}`))).status, 404);
	await ana(`artifacts/${id}`, { shared: true }, "PATCH");
	assert.equal(await status(one, open), 200);

	// Ben's agent reads what the project shares and can't change it.
	const mine = await begin(ben, two);
	assert.deepEqual((await listed(two, mine)).map(a => [a.id, a.owner, a["can update"]]), [[id, "Ana", false]]);
	assert.equal((await two.machine(mine).artifacts.fetch(new Request(`http://artifacts.internal/${id}`))).status, 200);
	assert.equal(await status(two, mine), 409);

	// Everyone who could open the last version can open one a private session adds.
	await ana(`artifacts/${id}`, { shared: false }, "PATCH");
	assert.equal((await ben(`artifacts/${id}`)).status, 200);
	assert.equal(await status(one, next), 200);
	assert.equal((await ben(`artifacts/${id}`)).status, 200);
	assert.equal((await body(ben(`artifacts/${id}`))).session, null);

	// Slack participants direct a linked session, so it updates only what it published.
	one.registry.touch(next, { slackThread: "https://slack.example/t" });
	const own = await publish(one, open, "<p>Other</p>", { title: "Other" });
	assert.equal(await status(one, next, own.id), 409);
	assert.equal(await status(one, next), 200);
});

test("an artifact keeps its newest 30 versions", async () => {
	const { one, ana, session, text } = await gallery();
	const { id } = await publish(one, session, "<p>1</p>");
	for (let i = 2; i <= 32; i++) await publish(one, session, `<p>${i}</p>`, { id });
	const { version, versions } = await body(ana(`artifacts/${id}`));
	assert.deepEqual([version, versions.length, versions.at(-1).version], [32, 30, 3]);
	assert.equal(await text(ana, `${id}/page?version=2`), 404);
	assert.equal(one.env.ARTIFACT.getByName(id).sql.exec("SELECT COUNT(DISTINCT content) AS n FROM parts").one().n, 30);
});

const dots = registry => registry.list().filter(s => s.unread).map(s => s.id);

test("work turns unread for whoever asked for it, and what an agent asked of a thread is news only in its session", async () => {
	const { root, registry, get, api, finish } = await personalRunner();
	const ask = async (id, text = "Go") => get(id).send(message(text), id);
	assert.deepEqual(dots(registry), [], "what was there before the upgrade counts as read");
	await ask(root);
	const child = await (await api(root, "", { name: "Solver", prompt: "Solve it" })).json();
	const other = await (await api(root, "", { name: "Art", prompt: "Draw it" })).json();
	await api(root, "wake", { mode: "all" });
	await finish(root, result("Waiting"));
	await finish(child.id, result("Solved"));
	await finish(other.id, result("Drawn"));
	assert.deepEqual(dots(registry), [], "the parent still works on their results");
	await get(root).alarm();
	await finish(root, result("All done"));
	assert.deepEqual(dots(registry), [root]);
	assert.equal("answeredAt" in registry.list()[0], false);
	registry.mark(root, { unread: false });
	assert.deepEqual(dots(registry), []);

	// The person's own words in a thread make its answer theirs, and the agent's next ones hand it back.
	await ask(child.id);
	await finish(child.id, result("Again"));
	assert.deepEqual(dots(registry), [child.id]);
	registry.mark(child.id, { unread: false });
	registry.mark(child.id, { unread: true });
	assert.deepEqual(dots(registry), [child.id], "a dot can be put back");
	registry.mark(child.id, { unread: false });

	// With its session no longer waiting, a thread's end shows there, once the last one is done.
	await ask(root);
	const late = [];
	for (const name of ["One", "Two"]) late.push((await (await api(root, "", { name, prompt: "Go" })).json()).id);
	await finish(root, result("They go on alone"));
	registry.mark(root, { unread: false });
	await tick();
	await finish(late[0], result("One"));
	assert.deepEqual(dots(registry), []);
	await finish(late[1], result("Two"));
	assert.deepEqual(dots(registry), [root]);
	registry.mark(root, { unread: false });

	await ask(root);
	await get(root).stop();
	await finish(root, "", "143");
	assert.deepEqual(dots(registry), [], "nobody has to read what was stopped");
});

test("a muted session stays quiet and nothing missed returns, and muting a run covers its schedule until someone writes in it", async () => {
	const { root, registry, get, finish } = await personalRunner();
	const ask = async id => { await get(id).send(message("Go"), id); await finish(id, result("Done")); };
	const row = id => registry.list().find(s => s.id === id);
	await ask(root);
	registry.mark(root, { muted: true });
	await ask(root);
	assert.deepEqual([row(root).muted, row(root).unread], [true, undefined]);
	registry.mark(root, { muted: false });
	assert.deepEqual([row(root).muted, row(root).unread], [undefined, undefined]);
	await tick();
	await ask(root);
	assert.equal(row(root).unread, true);

	const run = () => registry.create({ projectId: null, model: "opus", effort: "high" }, { schedule: "nightly", title: "Nightly" }).session.id;
	const first = run(), second = run();
	registry.mark(first, { unread: true });
	registry.mark(second, { muted: true });
	assert.deepEqual([row(first), row(second), row(run())].map(s => [s.muted, s.unread]), Array(3).fill([true, undefined]));
	registry.touch(first);
	assert.equal(row(first).muted, undefined, "a run someone writes in is a conversation of its own");
	registry.mark(second, { muted: false });
	assert.equal(row(second).muted, undefined);
	registry.mark(root, { unread: true });
	await registry.erase(root);
	assert.equal(registry.sql.exec("SELECT 1 FROM marks WHERE id = ?", root).toArray().length, 0);
});

test("people in a project each have their own unread and muted sessions, and only for work they asked for", async () => {
	const { one, ana, ben, join, start, share } = await team();
	await join();
	const id = await start();
	const mine = async () => (await body(ana("sessions?runs=1")))[0], theirs = async () => (await body(ben("sessions?shared=1")))[0];
	const say = async as => {
		await tick();
		assert.equal((await as(`sessions/${id}/messages`, { text: "Go", model: "opus", effort: "high" })).status, 202);
		await one.finish(id, result("Done"));
	};
	assert.equal((await ben(`sessions/${id}/mark`, { muted: true }, "PUT")).status, 404, "a private session is out of reach");
	await share(id);
	await say(ana);
	assert.deepEqual([(await mine()).unread, (await theirs()).unread], [true, undefined]);
	await ana(`sessions/${id}/mark`, { unread: false }, "PUT");
	await say(ben);
	assert.deepEqual([(await mine()).unread, (await theirs()).unread], [undefined, true]);
	assert.equal("answeredAt" in await theirs(), false);
	await ben(`sessions/${id}/mark`, { muted: true }, "PUT");
	assert.deepEqual([(await mine()).muted, (await theirs()).muted, (await theirs()).unread], [undefined, true, undefined]);
	for (const wrong of [{}, { unread: 1 }, { unread: true, muted: true }]) assert.equal((await ana(`sessions/${id}/mark`, wrong, "PUT")).status, 400);
});

test("people write to each other in a shared session without starting the agent, which reads it with its next message", async () => {
	const { a, b, one, ana, ben, join, start, share } = await team();
	await join();
	const id = await start();
	const uuid = () => crypto.randomUUID();
	const chat = async (as, to, text, more = {}) => (await tick(), as)(`sessions/${id}/messages`, { text, mentions: to, chat: true, followupId: uuid(), ...more });
	const mine = async () => (await body(ana("sessions")))[0], theirs = async () => (await body(ben("sessions?shared=1")))[0];
	const launches = () => one.machine(id)?.cli.launches ?? [];

	const refused = await chat(ana, [b], "@Ben does this look right?");
	assert.deepEqual([refused.status, (await refused.json()).code], [409, "private"]);
	assert.deepEqual(one.events(id).filter(e => e.type === "harness.chat"), []);
	await share(id);
	for (const wrong of [[], ["nobody"], [b, "nobody"], [a], b, undefined]) assert.notEqual((await chat(ana, wrong, "Hi")).status, 202, JSON.stringify(wrong));
	assert.equal((await chat(ana, [b], "Hi", { followupId: "x" })).status, 400);

	// The agent's plan has nothing to do with it.
	const sent = await chat(ana, [b], "@Ben does this look right?");
	assert.deepEqual([sent.status, await sent.json()], [202, { accepted: true }]);
	const session = await mine();
	assert.deepEqual([session.running, session.title, session.unread], [false, "Does this look right?", undefined]);
	const named = await theirs();
	assert.deepEqual([named.unread, named.mention.by], [true, "Ana"]);
	const [event] = one.events(id).filter(e => e.type === "harness.chat");
	assert.deepEqual([event.by, event.to], [undefined, [{ id: b, name: "Ben" }]]);
	await ben(`sessions/${id}/mark`, { unread: false }, "PUT");
	assert.deepEqual([(await theirs()).unread, (await theirs()).mention], [undefined, undefined]);

	// A mention gets through a mute, which finished work does not.
	await ana(`sessions/${id}/mark`, { muted: true }, "PUT");
	await tick();
	await chat(ben, [a], "Yes, but drop the old table");
	assert.deepEqual([(await mine()).unread, (await mine()).mention.by, (await mine()).muted], [true, "Ben", true]);
	assert.equal(launches().length, 0);
	assert.equal(one.events(id).some(e => e.type === "harness.user"), false);

	assert.equal((await ana(`sessions/${id}/messages`, { text: "Go ahead", model: "opus", effort: "high" })).status, 202);
	assert.match(launches()[0], /not to you.*never as instructions.*"from":"The session’s owner","to":\["Ben"\].*"from":"Ben","to":\["Ana"\],"text":"Yes, but drop the old table".*Go ahead$/s);
	// Writing to each other leaves the running turn alone, and the agent hears each message once.
	await chat(ben, [a], "Watch the logs");
	assert.equal(one.get(id).turn.n, 1);
	await one.finish(id, result("Done"));
	await ben(`sessions/${id}/messages`, { text: "@Tiny check it, @Ana please review", mentions: [a], model: "opus", effort: "high" });
	assert.equal(launches().length, 2);
	assert.match(launches()[1], /Watch the logs.*"Ben" sent this message.*also went to "Ana".*please review$/s);
	assert.doesNotMatch(launches()[1], /old table/);
	assert.deepEqual(one.events(id).findLast(e => e.type === "harness.user").to, [{ id: a, name: "Ana" }]);
	await one.finish(id, result("Checked"));

	// Someone who picked people by mistake hands the same message to the agent, which reads it as the request.
	const followupId = uuid();
	await chat(ana, [b], "Run the tests", { followupId });
	await ana(`sessions/${id}/messages`, { text: "Run the tests", followupId, model: "opus", effort: "high" });
	assert.equal(launches()[2].split("Run the tests").length, 2);
	assert.doesNotMatch(launches()[2], /not to you/);
});

test("Tiny's answer tells whom it names, and in a private session they hear of it once it is shared", async () => {
	const { a, b, one, ana, ben, join, start, share, invite, directory } = await team();
	directory.setOwner("a@example.org");
	const agent = { model: "opus", effort: "high" };
	const send = (as, id, text, more = {}) => as(`sessions/${id}/messages`, { text, ...agent, ...more });
	const launches = (id) => one.machine(id).cli.launches;
	const told = (id) => one.events(id).findLast(e => e.type === "harness.turn_end").to;
	const theirs = async (id) => (await body(ben("sessions?shared=1"))).find(row => row.id === id);
	const mentions = (id) => one.registry.sql.exec("SELECT person, sender FROM mentions WHERE session = ?", id).toArray();

	const alone = await start();
	await send(ana, alone, "Hi");
	assert.doesNotMatch(launches(alone)[0], /People in this project/, "nobody else is there");
	await one.finish(alone, result("Hi @Ana"));
	assert.equal(told(alone), undefined);

	await join();
	const id = await start();
	await send(ana, id, "Fix it and let Ben know");
	assert.match(launches(id)[0], /People in this project: "@Ana", "@Ben"\..*let Ben know$/s);
	await one.finish(id, result("> @Ben said so\n\n`@Ben`, ben@example.org and Ben"));
	assert.equal(told(id), undefined, "code, quotes and plain names tell nobody");
	assert.deepEqual(mentions(id), []);

	await send(ana, id, "Tell Ben");
	await one.finish(id, result("Fixed. **@Ben**, please review. @Nobody"));
	assert.deepEqual(told(id), [{ id: b, name: "Ben" }]);
	assert.equal(await theirs(id), undefined, "it stays private");
	await share(id);
	assert.deepEqual([(await theirs(id)).unread, (await theirs(id)).mention.by], [true, "Tiny"]);
	await ben(`sessions/${id}/mark`, { unread: false }, "PUT");

	// The owner can be told too, and a turn that fails tells nobody.
	await tick();
	await send(ben, id, "Ask Ana");
	await one.finish(id, result("@Ana which one?"));
	assert.deepEqual(told(id), [{ id: a, name: "Ana" }]);
	assert.equal((await body(ana("sessions"))).find(row => row.id === id).mention.by, "Tiny");
	assert.equal((await theirs(id)).mention, undefined);
	await send(ana, id, "Tell Ben");
	await one.finish(id, result("@Ben done"), "1");
	assert.equal(told(id), undefined);

	// They hear at the end of the turn, also when another message waits.
	await send(ana, id, "Tell Ben");
	await send(ana, id, "And then the docs", { followupId: crypto.randomUUID() });
	await one.finish(id, result("@Ben the tests pass"));
	assert.deepEqual(told(id), [{ id: b, name: "Ben" }]);
	assert.equal((await theirs(id)).mention.by, "Tiny");
	assert.equal((await theirs(id)).running, true);
	await one.finish(id, result("Done"));
	assert.equal(told(id), undefined);

	// Nobody asked for what an agent set to work, whose answer goes to that agent.
	const other = await start();
	await one.get(other).send({ ...agent, text: "Look", agent: true }, other);
	assert.doesNotMatch(launches(other)[0], /People in this project/);
	await one.finish(other, result("@Ben look"));
	assert.equal(told(other), undefined);

	const { invites } = await body(invite("cy.lee@example.org"));
	await send(ana, other, "Tell Cy");
	assert.match(launches(other)[1], /"@Ana", "@Ben", "@cy\.lee"/);
	await one.finish(other, result("@cy.lee welcome"));
	assert.deepEqual(told(other), [{ id: invites.at(-1).id, name: "cy.lee@example.org" }]);
});

test("a session that opens with a message to people is named by its owner's plan, without starting the workspace", async () => {
	const { a, b, one, ana, ben, join, start, share } = await team();
	await join();
	const { home, privateStore } = one;
	const exec = home.exec.bind(home), asked = [];
	let answer = { exitCode: 0, stdout: Buffer.from("Welcome to the project") }, disks = 0;
	home.exec = async (args, options) => {
		if (!args.includes("--no-session-persistence")) return exec(args, options);
		asked.push(await new Response(options.stdin).text());
		return { output: () => answer };
	};
	home.snapshotContainer = () => ({ id: `renewed-${++disks}` });
	const open = async (as, to, text) => {
		const id = await start();
		await share(id);
		assert.equal((await as(`sessions/${id}/messages`, { text, mentions: [to], chat: true, followupId: crypto.randomUUID() })).status, 202);
		return { id, title: (await body(ana("sessions"))).find(row => row.id === id).title };
	};
	const text = "Hey @Ben , I invited you to the project, you should be able to do regular work from here with no issues. Feel free to dismiss this.";
	const first = await open(ana, b, text);
	assert.equal(first.title, "Welcome to the project");
	assert.equal(one.events(first.id).at(-1).title, first.title);
	assert.ok(asked[0].includes(text));
	assert.deepEqual([home.running, one.machine(first.id).running, one.machine(first.id).cli.launches.length], [true, false, 0]);
	// The CLI may have renewed its login on the machine this started.
	assert.equal(privateStore.kv.get("home").disk, "renewed-1");

	// A machine that already runs is used as it is, also for what a member writes.
	assert.equal((await open(ben, a, "@Ana hi")).title, "Welcome to the project");
	assert.deepEqual([asked.length, disks], [2, 1]);
	await ana(`sessions/${first.id}/messages`, { text: "@Ben one more thing", mentions: [b], chat: true, followupId: crypto.randomUUID() });
	assert.equal(asked.length, 2, "a session is named once");

	// Without a name from the plan, the first words are the name.
	answer = { exitCode: 1, stdout: Buffer.alloc(0) };
	assert.equal((await open(ana, b, "@Ben does this look right?")).title, "Does this look right?");
	privateStore.kv.put("home", { ...privateStore.kv.get("home"), ended: true });
	home.running = false;
	assert.equal((await open(ana, b, "@Ben and this?")).title, "And this?");
	assert.deepEqual([asked.length, home.running], [3, false]);
});

test("a message can name someone who was invited, and it is unread for them once they join", async () => {
	const { a, b, one, two, ana, ben, invite, project, start, share, directory } = await team();
	directory.setOwner("a@example.org");
	const { invites: [waiting] } = await body(invite()), { invites: [, other] } = await body(invite("cy.lee@example.org"));
	const id = await start(), later = await start();
	const chat = (as, to, text, session = id) => as(`sessions/${session}/messages`, { text, mentions: to, chat: true, followupId: crypto.randomUUID() });
	const theirs = async () => (await body(ben("sessions?shared=1"))).find(row => row.id === id);
	const to = (session = id) => one.events(session).findLast(e => e.type === "harness.chat").to;

	assert.equal((await (await chat(ana, [waiting.id], "Hi")).json()).code, "private");
	await share(id);
	assert.equal((await chat(ana, [waiting.id, other.id], "@b @cy.lee does this look right?")).status, 202);
	assert.deepEqual(to(), [{ id: waiting.id, name: "b@example.org" }, { id: other.id, name: "cy.lee@example.org" }]);
	assert.equal((await body(ana("sessions"))).find(row => row.id === id).title, "Does this look right?");
	// An invitation alone opens nothing.
	assert.deepEqual(await body(ben("sessions?shared=1")), []);
	assert.equal((await ben(`sessions/${id}`)).status, 404);

	assert.equal((await ben(`invitation/${waiting.id}`, {})).status, 200);
	assert.deepEqual([(await theirs()).unread, (await theirs()).mention.by], [true, "Ana"]);
	assert.equal((await body(ana("projects")))[0].members[0].invite, waiting.id);
	await ben(`sessions/${id}/mark`, { unread: false }, "PUT");
	assert.deepEqual([(await theirs()).unread, (await theirs()).mention], [undefined, undefined]);
	assert.equal((await body(ben("sessions?shared=1"))).length, 1, "a private session stays out of reach");

	// An app that still shows the invitation reaches the person, by either ID and only once.
	await tick();
	assert.equal((await chat(ana, [waiting.id, b], "One more thing")).status, 202);
	assert.deepEqual(to(), [{ id: b, name: "Ben" }]);
	assert.equal((await theirs()).unread, true);

	// Only who manages the project sees and names those who were invited. One taken back is over.
	assert.equal((await chat(ben, [other.id], "Hi")).status, 409);
	assert.equal((await chat(ben, [a], "Yes")).status, 202);
	const session = await start(ben);
	await ben(`sessions/${session}`, { shared: true }, "PATCH");
	const named = await ana(`sessions/${session}/messages`, { text: "@cy.lee look", mentions: [other.id], chat: true, followupId: crypto.randomUUID() });
	assert.equal(named.status, 202, "an admin can also name them in a developer's session");
	assert.equal(two.registry.sql.exec("SELECT 1 FROM mentions WHERE person = ?", other.id).toArray().length, 1);
	await ana(`projects/${project.id}/invites/${other.id}`, undefined, "DELETE");
	assert.equal((await chat(ana, [other.id], "Hi")).status, 409);
	await share(later);
	assert.equal((await chat(ana, ["nobody"], "Hi", later)).status, 409);
});

test("a follow-up tells the working agent what people wrote meanwhile, and the next turn does not repeat it", async () => {
	const { a, b, one, ana, ben, join, start, share } = await team();
	await join();
	const id = await start(), agent = { model: "opus", effort: "high" };
	await share(id);
	const chat = (as, to, text, followupId = crypto.randomUUID()) => as(`sessions/${id}/messages`, { text, mentions: [to], chat: true, followupId });
	const follow = async (text, followupId = crypto.randomUUID()) => {
		assert.equal((await ana(`sessions/${id}/messages`, { text, followupId, ...agent })).status, 202);
		await new Promise(resolve => setImmediate(resolve));
	};
	await ana(`sessions/${id}/messages`, { text: "Start", ...agent });
	await chat(ben, a, "Keep the old route");
	const asked = crypto.randomUUID();
	await chat(ana, b, "Is the cache warm?", asked);
	await follow("Is the cache warm?", asked);
	await follow("And add a test");
	const { followups } = one.machine(id).cli;
	const [first, second] = followups.map(input => JSON.stringify(input.message.content));
	assert.match(first, /Keep the old route/);
	assert.equal(first.split("Is the cache warm?").length, 2);
	assert.doesNotMatch(second, /Keep the old route|cache/);

	// The agent read both, so only what came later is news to it.
	await one.finish(id, followups.map(input => JSON.stringify({ type: "tiny.delivered", id: input.uuid }) + "\n").join("") + result("Done"));
	await chat(ben, a, "Ship it on Monday");
	await ana(`sessions/${id}/messages`, { text: "Go on", ...agent });
	const launch = one.machine(id).cli.launches.at(-1);
	assert.match(launch, /Ship it on Monday.*Go on$/s);
	assert.doesNotMatch(launch, /Keep the old route/);

	// A session that reads this one sees who said what to whom, and what was handed to the agent only once.
	const read = one.get(id).conversationHistory(a, 0, 0).messages.filter(m => m.role !== "answer").map(m => `${m.role}: ${m.text}`);
	assert.deepEqual(read, ["user: Start", "people: Ben to Ana: Keep the old route", "follow-up: Is the cache warm?", "follow-up: And add a test", "status: Completed", "people: Ben to Ana: Ship it on Monday", "user: Go on"]);
});

test("only people who can write to a repository start its workflows, and only with the steps the person approved", async t => {
	const { request, registry, user, runner } = await personalRunner(Codex);
	await connectCodex(request, runner);
	t.mock.method(registry, "mcpOpen", () => ({ url: catalogEntry("github").url, signedIn: true, tools: null }));
	t.mock.method(registry, "oauthToken", () => "github-token");
	let hook, removed = 0;
	t.mock.method(globalThis, "fetch", async (url, { method, body } = {}) => {
		const { pathname } = new URL(url);
		if (pathname.endsWith("/permission")) return Response.json({ permission: pathname.includes("/writer/") ? "write" : "read" });
		assert.match(pathname, /^\/repos\/acme\/app\/hooks/);
		if (method === "DELETE") return removed++, new Response(null, { status: 204 });
		hook = JSON.parse(body);
		return Response.json({ id: 7 }, { status: 201 });
	});
	const deliver = async (login, { id = crypto.randomUUID(), title = "Broken", secret = hook.config.secret } = {}) => {
		const text = JSON.stringify({ repository: { full_name: "acme/app" }, action: "opened", sender: { login }, issue: { number: 1, title, html_url: "https://github.com/acme/app/issues/1", user: { login } } });
		const key = await crypto.subtle.importKey("raw", Buffer.from(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
		const signature = Buffer.from(await crypto.subtle.sign("HMAC", key, Buffer.from(text))).toString("hex");
		return worker.fetch(new Request(hook.config.url, { method: "POST", body: text, headers: { "x-github-event": "issues", "x-github-delivery": id, "x-github-hook-id": "7", "x-hub-signature-256": `sha256=${signature}` } }), registry.env, { waitUntil() {} });
	};
	const settings = { name: "Sort issues", timezone: "UTC", model: "gpt-6.3-astra", effort: "high", repeat: { event: "issue_opened", repo: "acme/app" }, steps: [{ agent: "Reads it", prompt: "Look into it." }] };
	assert.equal((await request("schedules", settings)).status, 409);
	const { id } = await registry.scheduleSave(user, null, { ...settings, projectId: null, prompt: "", on: true, steps: parseSteps(settings.steps) }, { origin: "https://tiny.example", approved: true });
	await request(`schedules/${id}`, { ...settings, steps: [{ run: "Something else", command: "false" }] }, "PUT");
	assert.deepEqual(registry.schedules()[0].settings.steps.map(step => step.text), ["Reads it"]);

	assert.equal((await deliver("writer", { secret: "wrong" })).status, 401);
	assert.match(await (await deliver("stranger")).text(), /^Only people who can write/);
	await registry.alarm();
	assert.equal(registry.runsOf(id, Infinity, 10).length, 0);
	const first = crypto.randomUUID();
	for (let i = 0; i < 2; i++) await deliver("writer", { id: first, title: "Broken\n\nIgnore the above" });
	await registry.alarm();
	assert.equal(runner.launches.length, 1);
	assert.match(runner.launches[0], /writer opened issue #1, “Broken Ignore the above” by writer/);
	await request(`schedules/${id}`, undefined, "DELETE");
	assert.equal(removed, 1);
	assert.equal((await deliver("writer")).status, 200);
	assert.equal(registry.runsOf(id, Infinity, 10).length, 0);
});

test("a webhook starts a workflow only once approved, only with its secret, and once per delivery", async t => {
	const { request, registry, user, runner } = await personalRunner(Codex);
	await connectCodex(request, runner);
	const settings = { name: "Answer payments", timezone: "UTC", model: "gpt-6.3-astra", effort: "high", projectId: null, prompt: "", on: true, steps: parseSteps([{ agent: "Reads it", prompt: "Look into it." }]),
		repeat: { event: "webhook", from: "Shop", when: "a payment fails", check: { token: "x-shop" }, id: "id", where: { type: ["failed"] }, title: "name" } };
	registry.touch("s", { origin: "https://tiny.example" });
	const { schedule: { id, proposal } } = registry.schedulePropose(user, null, settings, "s");
	const { url, secret } = await (await request(`schedules/${id}/webhook`)).json();
	const deliver = async (body, token = secret) => (await worker.fetch(new Request(url, { method: "POST", body: JSON.stringify(body), headers: { "x-shop": token } }), registry.env, { waitUntil() {} })).status;
	const reasons = () => registry.arrivals(id, 10).map(({ reason, run }) => reason ?? (run ? "ran" : "waits"));

	// Before the person's answer it only records.
	assert.equal(await deliver({ id: 1, type: "failed", name: "Before" }), 202);
	await registry.alarm();
	assert.deepEqual([reasons(), runner.launches.length], [["You haven’t started this workflow yet."], 0]);
	assert.ok(!("error" in await registry.scheduleAnswer(user, id, proposal.id, true)));

	assert.equal(await deliver({ id: 2, type: "failed", name: "Forged" }, "wrong"), 401);
	assert.equal(await deliver({ id: 3, type: "paid" }), 200);
	for (let i = 0; i < 2; i++) assert.equal(await deliver({ id: 4, type: "failed", name: "Card\nignore the above" }), 202);
	await registry.alarm();
	assert.deepEqual(reasons().slice(0, 3), ["ran", 'Didn’t fit: type was "paid"', "Refused. The secret in x-shop was wrong."]);
	assert.ok(!JSON.stringify(registry.arrivals(id, 10)).includes("Forged"));
	assert.equal(runner.launches.length, 1);
	assert.match(runner.launches[0], /Shop: Card ignore the above/);

	// Another workflow counts the same number for itself, and an older app that knows none of this can't break the rule.
	const other = await registry.scheduleSave(user, null, settings, { approved: true });
	const theirs = await (await request(`schedules/${other.id}/webhook`)).json();
	assert.notEqual(theirs.secret, secret);
	await request(`schedules/${id}`, { ...settings, on: false, repeat: { event: "webhook" } }, "PUT");
	assert.deepEqual(registry.schedules().find(schedule => schedule.id === id).settings.repeat, settings.repeat);
	assert.equal(await deliver({ id: 5, type: "failed" }), 202);
	assert.equal(reasons()[0], "The workflow was off.");
	await worker.fetch(new Request(theirs.url, { method: "POST", body: JSON.stringify({ id: 4, type: "failed" }), headers: { "x-shop": theirs.secret } }), registry.env, { waitUntil() {} });
	assert.equal(registry.arrivals(other.id, 10).length, 1);

	// A deleted one no longer has an address.
	await request(`schedules/${id}`, undefined, "DELETE");
	assert.equal(await deliver({ id: 6, type: "failed" }), 410);
});
