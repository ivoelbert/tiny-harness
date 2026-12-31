import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { CLAUDE_CHECK, CLAUDE_HISTORY, CLAUDE_LOGIN, CLAUDE_STATUS, CLAUDE_TITLE, TERMINAL, claudeCommand, claudeInput, type ClaudeContext } from "./claudeTurn";
import { turnOutput } from "./events";
import { CODEX_DEVICE, CODEX_SOCKET, CODEX_SERVER, CODEX_TURN, START_CODEX, START_DEVICE } from "./privateCodex";
import { PRIVATE_FORK } from "./privateFork";
import { GEMINI_TITLE, LOGIN, NEON_TURN, PASTE } from "./privateGemini";
import { CODEX_PROMPT, NEON_PROMPT, originPrompt, projectPrompt } from "./prompt";
import { enabled, planFor, type Preferences, type Provider } from "./providers";
import { DETACH, FOLLOW, INTERRUPTED, READ_REST, SHELL_SECONDS, STATUS, STEER, STOP, TURNS_DIR, timed, type ShellReply } from "./process";
import type { Origin, Session } from "./session";
import { canWork } from "./signin";
import { checkRunning, checkSpending, spendingRefusal } from "./spending";
import { TITLE_PROMPT } from "./title";
import { savedDisk } from "./snapshots";
import { seal, unseal } from "./vault";

type Run = { user: string; session: string; key: string };
type Home = { connectedAt: number; savedAt: number; disk: string; ended?: boolean };
const HOST = "workspace.internal";
const IDLE = 10 * 60_000;
const DIR = (key: string) => `${TURNS_DIR}/${key}`;
const REFUSED = { step: "refused", reason: "failed" };
const CODEX_STATUS = 'codex login status 2>&1 | grep -q "Logged in using ChatGPT"';
export function privateHome(env: Env, provider: Provider) {
	switch (provider) {
		case "claude": return env.CLAUDE;
		case "gemini": return env.GEMINI;
		case "codex": return env.CODEX;
	}
}

// Give the unmodified CLI Linux's Secret Service. Only the keyring password crosses this boundary.
const UNLOCK = `
set -e
rm -rf -- "${TURNS_DIR}"
mkdir -p -m 700 "$XDG_RUNTIME_DIR"
rm -f "$XDG_RUNTIME_DIR/bus" "$XDG_RUNTIME_DIR/signed-in"
dbus-daemon --session --fork --address="$DBUS_SESSION_BUS_ADDRESS" </dev/null
gnome-keyring-daemon --unlock --components=secrets >/dev/null`;

abstract class PrivateRunner extends DurableObject<Env> {
	protected abstract get provider(): Provider;
	private get reconnect() {
		return `Reconnect ${this.provider === "codex" ? "ChatGPT" : this.provider === "claude" ? "Claude" : "Gemini"} under AI providers in Settings, then send your message again.`;
	}
	private readonly kv: SyncKvStorage;
	private readonly machine: Container;
	private queue: Promise<unknown> = Promise.resolve();
	private readonly since = Date.now();

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.kv = ctx.storage.kv;
		this.machine = ctx.container!;
		if (this.machine.running) void ctx.blockConcurrencyWhile(() => this.route());
	}

	private async eligible(user: string) {
		return enabled(this.env, user, this.provider)
			&& this.ctx.id.toString() === privateHome(this.env, this.provider).idFromName(user).toString()
			&& await canWork(this.env, user);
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
		return timed(timeout, async signal => {
			const process = await this.machine.exec(["bash", "-c", script, "agent", ...args], {
				cwd: "/agent", stderr: "ignore", signal,
				env: { HOME: "/root", LANG: "C.UTF-8", XDG_RUNTIME_DIR: "/run/agent",
					...(this.provider === "claude" ? { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" }
						: { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/agent/bus" }) },
				...(stdin === undefined ? {} : { stdin: new Response(stdin).body! }),
			});
			const { exitCode, stdout } = await process.output();
			return { exitCode, text: new TextDecoder().decode(stdout).trim() };
		});
	}

	private async requireSpendingAccess() {
		const reason = await checkSpending(this.env);
		if (reason) throw new Error(reason);
	}

	private async keepAlive(checked = false) {
		if (!checked) await this.requireSpendingAccess();
		const due = Date.now() + IDLE;
		this.kv.put("due", due);
		await this.ctx.storage.setAlarm(Math.min(due, Date.now() + 60_000));
		await this.machine.setInactivityTimeout(2 * IDLE);
	}

	// Setup may stay open without further browser requests.
	private async watchSetup(user: string) {
		this.kv.put("terminalOwner", user);
		await this.ctx.storage.setAlarm(Date.now() + 15_000);
	}

	private async start(disk?: string, cleanup = false) {
		if (!cleanup) await this.requireSpendingAccess();
		const claude = this.provider === "claude";
		const password = claude ? undefined : disk ? await unseal(this.env.MCP_KEY, "keyring", this.kv.get<string>("keyring")!) : crypto.randomUUID();
		if (!disk && password) this.kv.put("keyring", await seal(this.env.MCP_KEY, "keyring", password));
		await this.route();
		this.machine.start({ ...(disk ? { containerSnapshot: { id: disk } } : { image: this.machine.images.agent }),
			instance: "standard-1", enableInternet: true, entrypoint: ["tini", "--", "sleep", "infinity"] });
		// A sibling's checkpoint can contain turn files, but never live processes. Don't reuse their PIDs. Forget them only
		// now: start() throws if the machine was running after all, and then those turns are still at work.
		for (const run of this.active()) this.kv.delete(`run:${run.key}`);
		await this.keepAlive(true);
		const init = claude ? `rm -rf -- "${TURNS_DIR}" && mkdir -p -m 700 /run/agent && rm -f /run/agent/signed-in` : UNLOCK;
		if ((await this.run(init, [], password, 120_000)).exitCode) {
			await this.machine.destroy();
			throw new Error("Couldn’t start the private machine.");
		}
	}

	snapshotId() {
		return this.kv.get<Home>("home")?.disk;
	}

	savedDisk() {
		const home = this.kv.get<Home>("home");
		return home && savedDisk(home.disk, home.savedAt);
	}

	info() {
		const home = this.kv.get<Home>("home");
		if (!home) return null;
		const expired = !this.machine.running && Date.now() - home.savedAt >= 30 * 86_400_000;
		return { state: home.ended || expired ? "ended" : "connected", connectedAt: home.connectedAt };
	}

	// Only the CLI can confirm a login. Never save a failed attempt over the
	// previous home, or let a stale sheet check or cancel another device's login.
	prepareClaude(user: string, action: "start" | "status" | "cancel" | "terminal" = "terminal", attempt?: string) {
		return this.exclusive(async () => {
			if (this.provider !== "claude" || !await this.eligible(user)) return REFUSED;
			const claude = this.info();
			if (claude?.state === "connected") return { step: "connected", claude };
			if (this.machine.running && this.active().length) return { step: "refused", reason: "busy" };
			const terminal = this.kv.get<string>("terminal");
			const login = this.kv.get<string>("login");
			const valid = () => this.machine.running && Date.now() < this.kv.get<number>("due")!;
			const expired = { step: "refused", reason: "expired" };
			const stop = async (result = REFUSED) => {
				await this.endWarmPeriod();
				return result;
			};
			const finish = async () => {
				const savedAt = Date.now();
				const disk = await this.machine.snapshotContainer({ name: `tiny-harness-agent-${savedAt}` });
				if (!valid() || !await this.eligible(user)) return stop(expired);
				this.kv.put<Home>("home", { connectedAt: savedAt, savedAt, disk: disk.id });
				await this.endWarmPeriod();
				return { step: "connected", claude: this.info() };
			};
			try {
				if (action === "status" || action === "cancel") {
					if (!login || login !== attempt) return expired;
					if (action === "cancel") return stop({ step: "cancelled", reason: "cancelled" });
					if (!valid()) return stop(expired);
					await this.requireSpendingAccess();
					const status = await this.run(CLAUDE_CHECK);
					if (status.exitCode) return stop({ step: "refused", reason: "code" });
					if (status.text === "pending") return { step: "pending" };
					return await finish();
				}
				if (action === "terminal" && terminal && valid()) {
					if (login) return { step: "refused", reason: "busy" };
					await this.requireSpendingAccess();
					if (!(await this.run(`test -f /run/agent/signed-in || exit 1\n${CLAUDE_STATUS}`)).exitCode) return await finish();
					if (!(await this.run("pgrep -x ttyd >/dev/null")).exitCode) return { step: "terminal", path: terminal + "/" };
				}
				await this.endWarmPeriod();
				const home = this.kv.get<Home>("home");
				if (home && Date.now() - home.savedAt >= 30 * 86_400_000) await this.clear();
				await this.start(this.snapshotId());
				const id = crypto.randomUUID();
				const path = "/api/claude/terminal/" + id;
				const result = await this.run(action === "start" ? CLAUDE_LOGIN : TERMINAL, [path]);
				if (result.exitCode || !valid() || !await this.eligible(user)) return stop();
				if (action === "start" && !/^https:\/\/claude\.ai\/oauth\/authorize\?\S+$/.test(result.text)) return stop();
				this.kv.put("terminal", path);
				if (action === "start") this.kv.put("login", id);
				await this.watchSetup(user);
				return action === "start" ? { step: "open", url: result.text, attempt: id } : { step: "terminal", path: path + "/" };
			} catch (error) {
				await this.endWarmPeriod();
				if (spendingRefusal(error)) throw error;
				return REFUSED;
			}
		});
	}

	async fetch(request: Request) {
		const path = this.kv.get<string>("terminal");
		const user = this.kv.get<string>("terminalOwner");
		const url = new URL(request.url);
		if (this.provider !== "claude" || !path || !user || !await this.eligible(user) || !this.machine.running || this.info()?.state === "connected"
			|| (this.kv.get("login") && url.pathname !== path + "/ws")
			|| Date.now() >= this.kv.get<number>("due")! || ![path + "/", path + "/ws", path + "/token"].includes(url.pathname)) {
			return new Response("This terminal expired or belongs to another account. Return to tiny-harness and try again.", { status: 404 });
		}
		const upstream = await this.machine.getTcpPort(7681).fetch(request).catch(() => undefined);
		if (!upstream) return new Response("Return to tiny-harness and check the connection.", { status: 410 });
		if (upstream.webSocket) return upstream;
		const headers = new Headers(upstream.headers);
		headers.delete("set-cookie");
		headers.set("cache-control", "no-store");
		headers.set("referrer-policy", "no-referrer");
		headers.set("content-security-policy", "frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
		return new Response(upstream.body, { status: upstream.status, headers });
	}

	// One in-flight device login per account, shared by its devices. Checks and
	// cancellation never create a login or act on a later attempt.
	prepareCodex(user: string, action: "start" | "check" | "cancel", attempt?: string) {
		return this.exclusive(async () => {
			if (this.provider !== "codex" || !await this.eligible(user)) return REFUSED;
			const codex = this.info();
			if (codex?.state === "connected") return { step: "connected", codex };
			if (this.machine.running && this.active().length) return { step: "refused", reason: "busy" };
			const expired = { step: "refused", reason: "expired" };
			let pending = this.kv.get<string>("device");
			if (action !== "start" && (!pending || pending !== attempt)) return expired;
			const stop = async (result = REFUSED) => {
				await this.endWarmPeriod();
				return result;
			};
			if (action === "cancel") return stop({ step: "cancelled", reason: "cancelled" });
			const valid = () => this.machine.running && Date.now() < this.kv.get<number>("due")!;
			try {
				let state;
				if (pending && valid()) {
					// Check the cap without extending the fixed ten-minute deadline.
					const reason = await checkSpending(this.env);
					if (reason) throw new Error(reason);
					state = await this.run("cat /run/agent/device");
				} else {
					if (action !== "start") return stop(expired);
					// Always start clean, including on reconnect. Discard any old
					// app-server process but retain the last saved conversations.
					await this.endWarmPeriod();
					const home = this.kv.get<Home>("home");
					if (home && Date.now() - home.savedAt >= 30 * 86_400_000) await this.clear();
					await this.start(this.snapshotId());
					if ((await this.run(START_CODEX, CODEX_SERVER)).exitCode) return stop();
					pending = crypto.randomUUID();
					this.kv.put("device", pending);
					await this.watchSetup(user);
					state = await this.run(START_DEVICE, [CODEX_DEVICE, CODEX_SOCKET]);
				}
				if (!valid() || !await this.eligible(user)) return stop(expired);
				if (state.exitCode) return stop();
				if (/^[A-Z0-9]{3,6}-[A-Z0-9]{3,6}$/.test(state.text)) {
					return action === "check" ? { step: "pending" } : { step: "device", attempt: pending, code: state.text };
				}
				if (state.text !== "approved" || (await this.run(CODEX_STATUS)).exitCode) return stop();
				const savedAt = Date.now();
				const disk = await this.machine.snapshotContainer({ name: `tiny-harness-agent-${savedAt}` });
				if (!await this.eligible(user) || !valid()) return stop(expired);
				this.kv.put<Home>("home", { connectedAt: savedAt, savedAt, disk: disk.id });
				this.kv.delete("device");
				this.kv.delete("terminalOwner");
				return { step: "connected", codex: this.info() };
			} catch (error) {
				await this.endWarmPeriod();
				if (spendingRefusal(error)) throw error;
				return REFUSED;
			}
		});
	}

	open(user: string, reset?: number) {
		return this.exclusive(async () => {
			if (this.provider !== "gemini" || !await this.eligible(user)) return REFUSED;
			// Another device may have connected since this one read /me. Reset only the expired home it confirmed.
			const gemini = this.info();
			if (gemini && (gemini.state === "connected" || reset !== gemini.connectedAt)) return { step: gemini.state, gemini };
			if (this.machine.running && this.active().length) return REFUSED;
			await this.requireSpendingAccess();
			// Each dialog owns one CLI process. A stale tab must never feed a code
			// to its replacement. Only the attempt ID needs to survive eviction.
			await this.clear();
			try {
				await this.start();
				const { text, exitCode } = await this.run(LOGIN, [], undefined, 150_000);
				if (exitCode || !text.startsWith("https://accounts.google.com/") || !await this.eligible(user)) return REFUSED;
				await this.keepAlive();
				await this.watchSetup(user);
				const attempt = crypto.randomUUID();
				this.kv.put("login", attempt);
				return { step: "open", url: text, attempt };
			} finally {
				if (!this.kv.get("login")) await this.clear();
			}
		});
	}

	paste(user: string, attempt: string, code?: string) {
		return this.exclusive(async () => {
			if (this.provider !== "gemini" || !await this.eligible(user)) return REFUSED;
			const expired = { step: "refused", reason: "expired" };
			if (!attempt || this.kv.get("login") !== attempt) return expired;
			this.kv.delete("login");
			try {
				if (!code) return { step: "refused", reason: "code" };
				await this.requireSpendingAccess();
				const due = this.kv.get<number>("due");
				if (!this.machine.running || !due || Date.now() >= due) return expired;
				if ((await this.run(PASTE, [], code + "\n")).exitCode) return { step: "refused", reason: "code" };
				// The invitation or spending limit can change during the exchange.
				if (!await this.eligible(user)) return REFUSED;
				await this.keepAlive();
				await this.save(Date.now());
				this.kv.delete("terminalOwner");
				return { step: "connected", gemini: this.info() };
			} finally {
				if (!this.snapshotId()) await this.clear();
			}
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
		return this.machine.interceptOutboundHttp(HOST, this.ctx.exports.WorkspaceEgress({ props: { runner: this.ctx.id.toString(), provider: this.provider } }));
	}

	// Serialize changes to the shared home, not the lifetime of the detached CLI processes.
	launch(run: Run, { model, effort }: Preferences, text: string, origin?: Origin, images?: string[], context?: ClaudeContext, instructions?: string, notes = { all: "", news: "" }) {
		return this.exclusive(async () => {
			if (planFor(model)?.id !== this.provider || !await this.eligible(run.user) || this.info()?.state !== "connected") return this.reconnect;
			try {
				if (!this.machine.running) await this.start(this.snapshotId());
				else await this.keepAlive();
			} catch (error) {
				if (spendingRefusal(error)) return error.message;
				throw error;
			}
			const codex = this.provider === "codex";
			if (codex && (await this.run(START_CODEX, CODEX_SERVER)).exitCode) return "Codex couldn’t start. Try again.";
			this.kv.put(`run:${run.key}`, run);
			const conversation = this.kv.get<string>(`conversation:${run.session}`);
			const dir = DIR(run.key);
			// A conversation that starts over has none of the notes earlier turns brought.
			text = (conversation ? notes.news : notes.all) + text;
			if (this.provider === "claude") {
				if (!context) throw new Error("Missing workspace details.");
				const command = claudeCommand(conversation, dir, { model, effort }, `http://${HOST}/${run.key}`, context, origin, instructions);
				const input = !conversation && context.previous ? context.previous + text : text;
				const launched = await this.run(DETACH, [dir, ...command], claudeInput(input, images), 120_000);
				if (launched.exitCode) throw new Error("Claude Code did not start.");
				return;
			}
			const command = codex ? [CODEX_TURN, CODEX_SOCKET, model] : [NEON_TURN, "/opt/neon-turn.mjs", dir];
			const args = [dir, "node", "--input-type=module", "-e", ...command, effort, `http://${HOST}/${run.key}`, conversation ?? ""];
			const prompt = (codex ? CODEX_PROMPT : NEON_PROMPT) + originPrompt(origin) + projectPrompt(instructions);
			const launched = await this.run(DETACH, args, JSON.stringify({ dir, prompt, text, images }), 120_000);
			if (launched.exitCode) throw new Error("The agent did not start.");
		});
	}

	async suggestTitle(user: string, model: Preferences["model"], text: string, wake = false) {
		if ((!wake && !this.machine.running) || !await this.eligible(user) || planFor(model)?.id !== this.provider || this.info()?.state !== "connected") return;
		const woke = wake && await this.exclusive(async () => {
			if (this.machine.running || this.info()?.state !== "connected") return false;
			await this.start(this.snapshotId());
			if (this.provider === "codex") await this.run(START_CODEX, CODEX_SERVER);
			return true;
		});
		if (!this.machine.running) return;
		try {
			return await this.askTitle(model, text);
		} finally {
			// The CLI may have renewed its login, and no turn is there to save it. The name doesn't wait for that.
			if (woke) void this.exclusive(async () => {
				const home = this.kv.get<Home>("home");
				if (home && !home.ended && this.machine.running) await this.save(home.connectedAt);
			}).catch((error: unknown) => console.error("saving the private machine failed", this.provider, String(error)));
		}
	}

	private async askTitle(model: Preferences["model"], text: string) {
		if (this.provider === "claude") {
			const reply = await this.run(`set -o pipefail
timeout -k 2 12 "$@" | jq -er 'select(.is_error != true) | .result | strings'`, CLAUDE_TITLE, text, 15_000);
			return reply.exitCode ? undefined : reply.text;
		}
		const args = this.provider === "codex" ? [CODEX_TURN, CODEX_SOCKET, model, "low"] : [GEMINI_TITLE];
		const input = JSON.stringify({ title: true, prompt: TITLE_PROMPT, text });
		const reply = await this.run('exec timeout -k 2 15 node --input-type=module -e "$@"', args, input, 18_000);
		if (!reply.exitCode) return reply.text;
	}

	async steer(key: string, id: string, text: string, images: string[]): Promise<void> {
		await this.exclusive(async () => {
			if (!this.workspace(key) || (this.provider === "gemini" && images.length)) return;
			const result = this.provider === "claude"
				? await this.run('cat >> "$1/input"', [DIR(key)], claudeInput(text, images.length ? images : undefined, id))
				: await this.run(STEER, [DIR(key), id], JSON.stringify({ id, text, images }));
			if (result.exitCode) throw new Error("Couldn’t send the follow-up.");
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
			if (!this.workspace(key)) {
				// The logs otherwise can't tell a machine that stopped from a turn this object doesn't know.
				console.warn(JSON.stringify({ runner: "turn missing", provider: this.provider, session: this.kv.get<Run>(`run:${key}`)?.session, machine: this.machine.running, objectAgeMs: Date.now() - this.since }));
				return { running: false, size: 0, missing: true, error: "The private runner stopped. Check the workspace before retrying." };
			}
			// Output can arrive between alarms. Do not extend the machine on an
			// unsuccessful limit check, or block a stop on a billing read.
			const reason = stop ? undefined : await checkRunning(this.env);
			if (!stop && !reason) await this.keepAlive(true);
			const [status, size] = (await this.run(STATUS, [DIR(key)])).text.split(" ");
			if (status === "running" && !stop && !reason) return { running: true, size: Number(size) };
			if (status === "running") await this.run(STOP, [DIR(key)]);
			if (reason) return { running: false, size: Number(size), error: reason };
			const home = this.kv.get<Home>("home")!;
			// A CLI without a login can exit before printing any structured result.
			const codex = this.provider === "codex";
			const check = codex ? CODEX_STATUS : this.provider === "claude" ? CLAUDE_STATUS : "agy login --status >/dev/null";
			if (!stop && (status === "11" || (status !== "0" && (await this.run(check)).exitCode === 1))) {
				this.kv.put("home", { ...home, ended: true });
				return { running: false, size: 0, error: this.reconnect };
			}
			const error = status === "0" || stop ? undefined
				: this.provider === "claude" ? "Claude Code couldn’t finish this turn. Check the workspace before retrying."
				: codex ? status === "10" ? "Codex reached your plan limit. Try again after it resets."
					: status === "12" ? "This model isn’t available on your ChatGPT plan. Choose another GPT model."
					: "Codex couldn’t finish this turn. Check the workspace before retrying."
				: status === "10" ? "Gemini reached its plan limit. Try again after your quota resets. Extra credits are off."
				: status === "12" ? "Gemini 4 Neon isn’t available on this account. Choose a paid Google AI Pro or Ultra plan."
				: "Antigravity couldn’t finish this turn. Check the workspace before retrying.";
			return { running: false, size: 0, error };
		});
	}

	private async removeTurn(run: Run, abort: boolean) {
		const args = [DIR(run.key)];
		if (abort && (await this.run(STATUS, args)).text.startsWith("running")) await this.run(STOP, args);
		if (abort) {
			// On a first turn the CLI may have created history before the session read its init event.
			const { text } = await this.run('head -n 1 "$1/out.jsonl"', args);
			const init = turnOutput(text, this.provider);
			if (init.kind === "store" && init.conversation) this.kv.put(`conversation:${run.session}`, init.conversation);
		}
		await this.run('rm -rf -- "$1"', args);
	}

	private async history(conversation: string, point?: string) {
		const args = this.provider === "claude" ? [conversation] : [this.provider, conversation];
		if (point) args.push(point);
		const { exitCode, text } = await this.run('exec timeout 20 node --input-type=module - "$@"', args, this.provider === "claude" ? CLAUDE_HISTORY : PRIVATE_FORK);
		if (!exitCode && text && text !== conversation) return text;
	}

	release(key: string, abort: boolean, conversation?: string, completedTurn?: number) {
		return this.exclusive(async () => {
			const active = this.workspace(key);
			let point;
			if (active) {
				await this.removeTurn(active, abort);
				const home = this.kv.get<Home>("home")!;
				if (!home.ended) {
					if (conversation && completedTurn) {
						// A missing fork point must not prevent saving or resuming the original.
						point = await this.history(conversation).catch(() => undefined);
						if (!point) console.warn(this.provider, "No fork point for completed turn", active.session, completedTurn);
					}
					await this.save(home.connectedAt);
					if (conversation) this.kv.put(`conversation:${active.session}`, conversation);
					if (point) this.kv.put(`fork:${active.session}:${completedTurn}`, point);
				}
			}
			this.kv.delete(`run:${key}`);
			return !!point;
		});
	}

	// Fork just this conversation in the current home. Restoring an old home would roll back
	// every other session on the account, including turns still running there.
	fork(user: string, source: string, destination: string, turns: number[]) {
		return this.exclusive(async () => {
			const conversation = this.kv.get<string>(`conversation:${source}`);
			const point = this.kv.get<string>(`fork:${source}:${turns.at(-1)}`);
			const home = this.info();
			if (!await this.eligible(user) || !conversation || !point || home?.state !== "connected") return false;
			if (!this.machine.running) await this.start(this.snapshotId());
			else await this.keepAlive();
			const child = await this.history(conversation, point);
			if (!child) return false;
			this.kv.put(`conversation:${destination}`, child);
			// Reject a CLI that silently copied the latest turn instead of the selected one.
			if (await this.history(child) !== point) return false;
			await this.save(home.connectedAt);
			for (const turn of turns) {
				const marker = this.kv.get<string>(`fork:${source}:${turn}`);
				if (marker) this.kv.put(`fork:${destination}:${turn}`, marker);
			}
			return true;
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
				// Deletion is allowed even while paid work is paused.
				const cleanup = !this.machine.running;
				try {
					if (cleanup) await this.start(home.disk, true);
					const cleaned = await this.run(this.provider === "claude"
						? '[[ "$1" =~ ^[a-f0-9-]{36}$ ]] && rm -rf -- "$HOME/.claude/projects/-agent/$1.jsonl" "$HOME/.claude/projects/-agent/$1"'
						: this.provider === "codex" ? 'codex delete --force "$1"' : 'agy conversations clean --yes "$1"', [conversation]);
					if (cleaned.exitCode) throw new Error("Couldn’t remove the private conversation.");
					await this.save(home.connectedAt);
				} finally {
					if (cleanup) await this.endWarmPeriod();
				}
			}
			for (const [key] of this.kv.list({ prefix: `fork:${session}:` })) this.kv.delete(key);
			this.kv.delete(`conversation:${session}`);
		});
	}

	private async endWarmPeriod() {
		if (this.machine.running) await this.machine.destroy();
		this.kv.delete("device");
		this.kv.delete("login");
		this.kv.delete("terminal");
		this.kv.delete("terminalOwner");
		for (const run of this.active()) this.kv.delete(`run:${run.key}`);
	}

	sleep() {
		return this.exclusive(() => this.endWarmPeriod());
	}

	async alarm() {
		const reason = this.machine.running && await checkRunning(this.env);
		if (reason) {
			// Let each session stop its jobs and checkpoint before closing the
			// shared home. Session.stop calls back into status and release.
			await Promise.all(this.active().map(run => this.env.SESSION.getByName(run.session).pauseSpending(reason, run.key)));
		}
		return this.exclusive(async () => {
			if (reason && !this.active().length) return this.endWarmPeriod();
			const due = this.kv.get<number>("due");
			if (!due || Date.now() >= due) return this.endWarmPeriod();
			const user = this.kv.get<string>("terminalOwner");
			if (user || this.kv.get("terminal") || this.kv.get("login")) {
				if (!user || !await this.eligible(user)) return this.endWarmPeriod();
				return this.ctx.storage.setAlarm(Math.min(due, Date.now() + 15_000));
			}
			await this.ctx.storage.setAlarm(Math.min(due, Date.now() + 60_000));
		});
	}
}

export class Claude extends PrivateRunner {
	protected get provider() { return "claude" as const; }
}
export class Gemini extends PrivateRunner {
	protected get provider() { return "gemini" as const; }
}
export class Codex extends PrivateRunner {
	protected get provider() { return "codex" as const; }
}

// Stateless Streamable HTTP MCP. Only the private runner can resolve a turn key to a project.
export class WorkspaceEgress extends WorkerEntrypoint<Env, { runner: string; provider: Provider }> {
	async fetch(request: Request) {
		const url = new URL(request.url);
		if (!this.ctx.props?.runner || url.hostname !== HOST || !/^\/[a-f0-9-]{36}$/.test(url.pathname)) return new Response(null, { status: 404 });
		if (request.method !== "POST") return new Response(null, { status: 405 });
		const binding = privateHome(this.env, this.ctx.props.provider);
		const runner = binding.get(binding.idFromString(this.ctx.props.runner));
		const run = await runner.workspace(url.pathname.slice(1));
		if (!run || binding.idFromName(run.user).toString() !== this.ctx.props.runner || !enabled(this.env, run.user, this.ctx.props.provider) || !await canWork(this.env, run.user)) return new Response(null, { status: 404 });
		return workspaceTool(request, () => this.env.SESSION.getByName(run.session), run.user, run.key);
	}
}

// A deploy replaces the session's object while a command runs, often within a second. Ask the new one for the same command.
async function throughDeploys(run: (call: { id: string; again: boolean }) => ReturnType<Session["workspaceShell"]>): Promise<ShellReply | undefined> {
	const id = crypto.randomUUID(), until = Date.now() + SHELL_SECONDS * 1000 + 10_000;
	for (let tries = 0; ; tries++) {
		const since = Date.now();
		try {
			const result = await run({ id, again: tries > 0 });
			if (!result || !("lost" in result)) return result;
		} catch (error) {
			console.warn("asking for a command again", String(error));
		}
		// One that was waiting for a while was cut off by another deploy, not by a fault that lasts.
		if (Date.now() - since > 5_000) tries = 0;
		if (tries >= 12 || Date.now() > until) return { isError: true, content: [{ type: "text", text: INTERRUPTED }] };
		await new Promise(resolve => setTimeout(resolve, Math.min(200 * 2 ** tries, 2_000)));
	}
}

export async function workspaceTool(request: Request, session: () => DurableObjectStub<Session>, user: string, key: string) {
	const { method, id, params } = await request.json<{ method: string; id?: number | string; params?: { name?: string; arguments?: { command?: unknown; description?: unknown } } }>();
	if (id === undefined) return new Response(null, { status: 202 });
	const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
	if (method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "tiny", version: "1" } });
	if (method === "ping") return reply({});
	if (method === "tools/list") return reply({ tools: [{ name: "bash", description: "Run Bash in the remote /workspace. Use tiny job for work longer than 110 seconds. Run tiny --help for workspace commands.",
		inputSchema: { type: "object", properties: { command: { type: "string" },
			description: { type: "string", description: "What this command does, in 3 to 8 plain words the user sees while it runs, such as: Checking a match on the live site" } }, required: ["command", "description"] } }] });
	if (method === "tools/call" && params?.name === "bash") {
		const { command, description } = params.arguments ?? {};
		if (typeof command !== "string" || !command || command.includes("\0") || new TextEncoder().encode(command).length > 100_000) {
			return reply({ isError: true, content: [{ type: "text", text: "Send a command up to 100,000 bytes." }] });
		}
		const result = await throughDeploys(call => session().workspaceShell(user, key, command, typeof description === "string" ? description.trim().slice(0, 200) : undefined, call));
		return reply(result ?? { isError: true, content: [{ type: "text", text: "This turn has ended." }] });
	}
	return Response.json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
}
