import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { NEON_PROMPT } from "./prompt";
import { DETACH, FOLLOW, READ_REST, STATUS, STOP } from "./session";
import { seal, unseal } from "./vault";

type Run = { user: string; session: string; key: string };
type Home = { connectedAt: number; savedAt: number; disk: string; ended?: boolean };
const HOST = "workspace.internal";
const IDLE = 10 * 60_000;
const TURNS = "/var/lib/tiny-harness/turns";
const DIR = (key: string) => `${TURNS}/${key}`;
const REFUSED = { step: "refused", reason: "failed" };
const RECONNECT = "Reconnect Gemini in the account menu, then send your message again.";

const enabled = (env: Env, user: string) => user === (env as { GEMINI_USER_ID?: string }).GEMINI_USER_ID;
export const geminiFor = (env: Env, user: string) => enabled(env, user) ? env.GEMINI.getByName(user) : undefined;

// Give the unmodified CLI Linux's Secret Service. Only the keyring password crosses this boundary.
const UNLOCK = `
set -e
rm -rf -- "${TURNS}"
mkdir -p -m 700 "$XDG_RUNTIME_DIR"
rm -f "$XDG_RUNTIME_DIR/bus"
dbus-daemon --session --fork --address="$DBUS_SESSION_BUS_ADDRESS" </dev/null
gnome-keyring-daemon --unlock --components=secrets >/dev/null`;

// No project, operator shell or third-party extensions run in this machine. Only agy reads its profile.
// The pipe takes a single code, never written to disk. Save the home only after removing login output.
const LOGIN = `
set -e
bash /opt/install-agy.sh >/dev/null
mkdir -m 700 /tmp/login
cd /tmp/login
mkfifo code
setsid bash -c 'exec 3<>code; agy login --no-browser <&3 && touch ok; touch done' </dev/null >out 2>&1 &
for _ in $(seq 100); do
  if grep -q 'https://accounts.google.com/' out; then grep -o 'https://accounts.google.com/[^[:space:]]*' out | head -1; exit 0; fi
  sleep 0.1
done
exit 1`;
const PASTE = `
cd /tmp/login || exit 1
timeout 5 bash -c 'cat >code' || exit 1
for _ in $(seq 300); do
  if [ -f done ]; then test -f ok && agy login --status >/dev/null && rm -rf /tmp/login; exit $?; fi
  sleep 0.1
done
exit 1`;

export class Gemini extends DurableObject<Env> {
	private readonly kv: SyncKvStorage;
	private readonly machine: Container;
	private queue: Promise<unknown> = Promise.resolve();

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.kv = ctx.storage.kv;
		this.machine = ctx.container!;
		if (this.machine.running) void ctx.blockConcurrencyWhile(() => this.route());
	}

	private active() {
		return Array.from(this.kv.list<Run>({ prefix: "run:" }), ([, run]) => run);
	}

	workspace(key: string) {
		return this.machine.running ? this.kv.get<Run>(`run:${key}`) : undefined;
	}

	private exclusive<T>(task: () => Promise<T>) {
		const next = this.queue.then(task, task);
		this.queue = next.catch(() => undefined);
		return next;
	}

	private async run(script: string, args: string[] = [], stdin?: string, timeout = 45_000) {
		const process = await this.machine.exec(["bash", "-c", script, "agent", ...args], {
			cwd: "/agent", stderr: "ignore", signal: AbortSignal.timeout(timeout),
			env: { HOME: "/root", LANG: "C.UTF-8", XDG_RUNTIME_DIR: "/run/agent", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/agent/bus" },
			...(stdin === undefined ? {} : { stdin: new Response(stdin).body! }),
		});
		const { exitCode, stdout } = await process.output();
		return { exitCode, text: new TextDecoder().decode(stdout).trim() };
	}

	private async keepAlive() {
		const due = Date.now() + IDLE;
		this.kv.put("due", due);
		await this.ctx.storage.setAlarm(due);
		await this.machine.setInactivityTimeout(2 * IDLE);
	}

	private async start(disk?: string) {
		const password = disk ? await unseal(this.env.MCP_KEY, "keyring", this.kv.get<string>("keyring")!) : crypto.randomUUID();
		if (!disk) this.kv.put("keyring", await seal(this.env.MCP_KEY, "keyring", password));
		// A sibling's checkpoint can contain turn files, but never live processes. Don't reuse their PIDs.
		for (const run of this.active()) this.kv.delete(`run:${run.key}`);
		await this.route();
		this.machine.start({ ...(disk ? { containerSnapshot: { id: disk } } : { image: this.machine.images.agent }),
			instance: "standard-1", enableInternet: true, entrypoint: ["tini", "--", "sleep", "infinity"] });
		await this.keepAlive();
		if ((await this.run(UNLOCK, [], password, 120_000)).exitCode) {
			await this.machine.destroy();
			throw new Error("Couldn’t start the Antigravity keyring.");
		}
	}

	snapshotId() {
		return this.kv.get<Home>("home")?.disk;
	}

	info() {
		const home = this.kv.get<Home>("home");
		if (!home) return null;
		const expired = !this.machine.running && Date.now() - home.savedAt >= 30 * 86_400_000;
		return { state: home.ended || expired ? "ended" : "connected", connectedAt: home.connectedAt };
	}

	open(reset?: number) {
		return this.exclusive(async () => {
			// Another device may have connected since this one read /me. Reset only the expired home it confirmed.
			const gemini = this.info();
			if (gemini && (gemini.state === "connected" || reset !== gemini.connectedAt)) return { step: gemini.state, gemini };
			if (this.machine.running && this.active().length) return REFUSED;
			const login = this.kv.get<{ at: number; url: string }>("login");
			if (login && this.machine.running && Date.now() - login.at < 8 * 60_000) return { step: "open", url: login.url };
			await this.clear();
			await this.start();
			const { text, exitCode } = await this.run(LOGIN, [], undefined, 150_000);
			if (exitCode || !text.startsWith("https://accounts.google.com/")) return REFUSED;
			await this.keepAlive();
			this.kv.put("login", { at: Date.now(), url: text });
			return { step: "open", url: text };
		});
	}

	paste(code: string) {
		return this.exclusive(async () => {
			const login = this.kv.get<{ at: number; url: string }>("login");
			this.kv.delete("login");
			if (!login || !this.machine.running || Date.now() - login.at >= IDLE || (await this.run(PASTE, [], code + "\n")).exitCode) {
				return { step: "refused", reason: "code" };
			}
			await this.keepAlive();
			await this.save(Date.now());
			return { step: "connected", gemini: this.info() };
		});
	}

	private async save(connectedAt: number) {
		const savedAt = Date.now();
		const disk = await this.machine.snapshotContainer({ name: `tiny-harness-agent-${savedAt}` });
		this.kv.put<Home>("home", { connectedAt, disk: disk.id, savedAt });
	}

	private async clear() {
		if (this.machine.running) await this.machine.destroy();
		await this.ctx.storage.deleteAlarm();
		await this.ctx.storage.deleteAll();
	}

	async disconnect() {
		const runs = await this.exclusive(async () => {
			const active = this.active();
			await this.clear();
			return active;
		});
		// Stop calls back into this object to settle the turn, so release the lock first.
		await Promise.all(runs.map(run => this.env.SESSION.getByName(run.session).stop(run.key)));
	}

	private route() {
		return this.machine.interceptOutboundHttp(HOST, this.ctx.exports.WorkspaceEgress({ props: { runner: this.ctx.id.toString() } }));
	}

	// Serialize changes to the shared home, not the lifetime of the detached CLI processes.
	launch(run: Run, effort: string, text: string) {
		return this.exclusive(async () => {
			if (!enabled(this.env, run.user) || this.info()?.state !== "connected") return RECONNECT;
			if (!this.machine.running) await this.start(this.snapshotId());
			else await this.keepAlive();
			this.kv.put(`run:${run.key}`, run);
			const conversation = this.kv.get<string>(`conversation:${run.session}`);
			const dir = DIR(run.key);
			const args = [dir, "", "node", "/opt/neon-turn.mjs", dir, effort, `http://${HOST}/${run.key}`, conversation ?? ""];
			const launched = await this.run(DETACH, args, JSON.stringify({ prompt: NEON_PROMPT, text }), 120_000);
			if (launched.exitCode) throw new Error("Antigravity did not start.");
		});
	}

	async read(key: string, offset: number, follow: boolean) {
		if (!this.workspace(key)) return null;
		const process = await this.machine.exec(["bash", "-c", follow ? FOLLOW : READ_REST, "read", DIR(key), String(offset + 1)], {
			stderr: "ignore", signal: follow ? undefined : AbortSignal.timeout(30_000),
		});
		return process.stdout;
	}

	status(key: string, stop: boolean) {
		return this.exclusive(async () => {
			if (!this.workspace(key)) return { running: false, size: 0, error: "The Gemini runner stopped. Check the workspace before retrying." };
			await this.keepAlive();
			const [status, size] = (await this.run(STATUS, [DIR(key)])).text.split(" ");
			if (status === "running" && !stop) return { running: true, size: Number(size) };
			if (status === "running") await this.run(STOP, [DIR(key)]);
			const home = this.kv.get<Home>("home")!;
			// A CLI without a login can exit before printing any structured result.
			if (!stop && (status === "11" || (status !== "0" && (await this.run("agy login --status >/dev/null")).exitCode === 1))) {
				this.kv.put("home", { ...home, ended: true });
				return { running: false, size: 0, error: RECONNECT };
			}
			const error = status === "0" || stop ? undefined
				: status === "10" ? "Gemini reached its plan limit. Try again after your quota resets. Extra credits are off."
				: status === "12" ? "Gemini 4 Neon isn’t available on this account. Choose a paid Google AI Pro or Ultra plan."
				: "Antigravity couldn’t finish this turn. Check the workspace before retrying.";
			return { running: false, size: 0, error };
		});
	}

	private async removeTurn(run: Run, abort: boolean) {
		const args = [DIR(run.key)];
		if (abort) {
			if ((await this.run(STATUS, args)).text.startsWith("running")) await this.run(STOP, args);
			// On a first turn the CLI may have created history before the session read its init event.
			const { text } = await this.run('head -n 1 "$1/out.jsonl"', args);
			const init = text && JSON.parse(text);
			if (init?.subtype === "init") this.kv.put(`conversation:${run.session}`, init.session_id);
		}
		await this.run('rm -rf -- "$1"', args);
	}

	release(key: string, abort: boolean, conversation?: string) {
		return this.exclusive(async () => {
			const active = this.workspace(key);
			if (active) {
				await this.removeTurn(active, abort);
				const home = this.kv.get<Home>("home")!;
				if (!home.ended) {
					await this.save(home.connectedAt);
					if (conversation) this.kv.put(`conversation:${active.session}`, conversation);
				}
			}
			this.kv.delete(`run:${key}`);
		});
	}

	forget(session?: string) {
		return this.exclusive(async () => {
			if (!session) return;
			const run = this.active().find(run => run.session === session);
			if (run) {
				if (this.machine.running) await this.removeTurn(run, true);
				this.kv.delete(`run:${run.key}`);
			}
			const conversation = this.kv.get<string>(`conversation:${session}`);
			const home = this.kv.get<Home>("home");
			if (conversation && home && this.info()?.state === "connected") {
				if (!this.machine.running) await this.start(home.disk);
				else await this.keepAlive();
				const cleaned = await this.run('agy conversations clean --yes "$1"', [conversation]);
				if (cleaned.exitCode) throw new Error("Couldn’t remove the Antigravity conversation.");
				await this.save(home.connectedAt);
			}
			this.kv.delete(`conversation:${session}`);
		});
	}

	alarm() {
		return this.exclusive(async () => {
			const due = this.kv.get<number>("due");
			if (due && Date.now() < due) return this.ctx.storage.setAlarm(due);
			if (this.machine.running) await this.machine.destroy();
			this.kv.delete("login");
			for (const run of this.active()) this.kv.delete(`run:${run.key}`);
		});
	}
}

// Stateless Streamable HTTP MCP. Only the private runner can resolve a turn key to a project.
export class WorkspaceEgress extends WorkerEntrypoint<Env, { runner: string }> {
	async fetch(request: Request) {
		const url = new URL(request.url);
		if (!this.ctx.props?.runner || url.hostname !== HOST || !/^\/[a-f0-9-]{36}$/.test(url.pathname)) return new Response(null, { status: 404 });
		if (request.method !== "POST") return new Response(null, { status: 405 });
		const runner = this.env.GEMINI.get(this.env.GEMINI.idFromString(this.ctx.props.runner));
		const run = await runner.workspace(url.pathname.slice(1));
		if (!run || !enabled(this.env, run.user)) return new Response(null, { status: 404 });
		const { method, id, params } = await request.json<{ method: string; id?: number | string; params?: { name?: string; arguments?: { command?: unknown } } }>();
		if (id === undefined) return new Response(null, { status: 202 });
		const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
		if (method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "tiny", version: "1" } });
		if (method === "ping") return reply({});
		if (method === "tools/list") return reply({ tools: [{ name: "bash", description: "Run Bash in the remote /workspace. Use job for work longer than 110 seconds.",
			inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } }] });
		if (method === "tools/call" && params?.name === "bash") {
			const command = params.arguments?.command;
			if (typeof command !== "string" || !command || command.includes("\0") || new TextEncoder().encode(command).length > 100_000) {
				return reply({ isError: true, content: [{ type: "text", text: "Send a command up to 100,000 bytes." }] });
			}
			const result = await this.env.SESSION.getByName(run.session).neonShell(run.user, run.key, command);
			return reply(result ?? { isError: true, content: [{ type: "text", text: "This turn has ended." }] });
		}
		return Response.json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
	}
}
