// One session: a Durable Object that owns one container, the session's event log, and the open page streams.
//
// A turn is one run of the stock Claude Code CLI inside the container. It runs detached from this object and
// writes its events to a file, so the turn survives this object being evicted or redeployed. This object
// follows that file, copies the events into its SQLite log, and forwards them to open pages.
import { DurableObject } from "cloudflare:workers";
import { CHECKOUT, GIT_HOST, PREBUILD } from "./checkout";
import { ANTHROPIC_HOST, GITHUB_HOSTS, SCHEDULES_HOST, THREADS_HOST } from "./egress";
import { LineReader, classify, toStored, type Line } from "./events";
import { MCP_HOST } from "./mcp";
import type { Preferences, Project, Setup } from "./projects";
import { SCHEDULED_RUN, SYSTEM_PROMPT, THREAD } from "./prompt";
import { replyOf, type ThreadReply } from "./threads";

// `timezone` is where the person who sent it is. The Worker keeps it for the account; the session does not use it.
// `agent` is set for a message the agent of a thread's session wrote, instead of the person.
export type Message = Preferences & { text: string; branch?: string; timezone?: string; agent?: boolean };
export type Connections = { on: string[] } | { off: string[] };
// What starts a session without the person writing its first message: a schedule's run, or a session's thread.
export type Origin = "schedule" | "thread";

// Builders share the container image with sessions, but have their own machines, no session owner,
// and no entry in the registry's session list. They never run Claude or restore a user's disk.
type Source = Pick<Project, "id" | "repo" | "accountCheckout">;
type Build = { user: string; source: Source; image: string; at: number };
type Base = { snapshot: string; image: string; at: number };
type BaseRequest = { maintenance?: boolean; failed?: string };
const DAY_MS = 86_400_000;

export function projectBase(env: Env, user: string, source: Source, options?: BaseRequest) {
	const { id, repo, accountCheckout } = source;
	return env.SESSION.getByName(`project:${user}:${id}:${repo}:${accountCheckout}`).projectBase(user, { id, repo, accountCheckout }, options);
}

// The turn in progress. `offset` is how many bytes of its output file are already in the log.
type Turn = { id: string; n: number; offset: number; stopping: boolean };

type Client = { controller: ReadableStreamDefaultController<Uint8Array>; cursor: number; caughtUp: boolean; stalledTicks: number };

const TURN_TICK_MS = 15_000;
// A container with no turn running is saved and stopped after this long.
const IDLE_STOP_MS = 10 * 60_000;
// Cloudflare's own stop for a container this object stopped looking after. Longer than both timers above.
const INACTIVITY_MS = 20 * 60_000;
const KEEP_ALIVE_MS = 5_000;
const STALLED_TICKS = 12;
const STREAM_BUFFER_BYTES = 1 << 20;
const REPLAY_BATCH = 100;

const TURNS_DIR = "/var/lib/tiny-harness/turns";

// What every command this object runs in the container sees. No value here is a credential:
// the placeholder host is answered by the Worker, which adds the real token outside the container.
const CONTAINER_ENV = {
	HOME: "/root",
	ANTHROPIC_BASE_URL: `http://${ANTHROPIC_HOST}`,
	CLAUDE_CODE_OAUTH_TOKEN: "placeholder",
	// gh runs only with a token. GitHubEgress replaces this one with the session's GitHub connection.
	GH_TOKEN: "placeholder",
	// Node keeps its own list of certificate authorities, which lacks the one that signs intercepted HTTPS.
	NODE_EXTRA_CA_CERTS: "/etc/ssl/certs/ca-certificates.crt",
	CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
	IS_SANDBOX: "1",
};

// $1 turn directory, $2 Claude session ID, then the claude command. Standard input is the user's message.
// Starts the turn in its own process session and returns once the turn's wrapper has recorded its PID.
const LAUNCH = `
dir=$1; shift
mkdir -p "$dir" && cat > "$dir/input" && : > "$dir/out.jsonl" || exit 1
setsid bash -c '
	dir=$1; session=$2; shift 2
	echo $$ > "$dir/wrapper.pid"
	# Claude Code refuses --session-id for a conversation that exists, and --resume for one that does not.
	if find "$HOME/.claude/projects" -name "$session.jsonl" 2>/dev/null | grep -q .; then mode=--resume; else mode=--session-id; fi
	"$@" "$mode" "$session" < "$dir/input" > "$dir/out.jsonl" 2> "$dir/err.log" &
	echo $! > "$dir/pid"
	wait $!
	echo $? > "$dir/exit.tmp"
	mv "$dir/exit.tmp" "$dir/exit"
' turn "$dir" "$@" > /dev/null 2>&1 < /dev/null &
for _ in $(seq 50); do [ -s "$dir/wrapper.pid" ] && exit 0; sleep 0.1; done
exit 1
`;

// A process that has exited stays in the process table until its parent collects it, so "exists" is not "alive".
const ALIVE = `alive() { [ -n "$1" ] && [ -d "/proc/$1" ] && ! grep -q "^State:[[:space:]]*Z" "/proc/$1/status" 2>/dev/null; }`;

// $1 turn directory, $2 first byte to print (counting from 1). Prints the turn's output as it is written
// and ends shortly after the turn does. It may miss the last bytes; READ_REST prints from any offset to the end.
const FOLLOW = `
${ALIVE}
tail -c "+$2" -f -s 0.2 "$1/out.jsonl" &
wrapper=$(cat "$1/wrapper.pid")
while [ ! -f "$1/exit" ] && alive "$wrapper"; do sleep 0.2; done
sleep 0.5
kill $!
`;
const READ_REST = `exec tail -c "+$2" "$1/out.jsonl"`;

// Prints the turn's exit code, "running", or "gone" when the turn died without recording an exit code.
// The wrapper is checked first: once it is dead, an exit code it wrote is already on disk.
const STATUS = `
${ALIVE}
alive "$(cat "$1/wrapper.pid" 2>/dev/null)" && state=running || state=gone
if [ -f "$1/exit" ]; then cat "$1/exit"; else echo $state; fi
`;

// Trusts the certificate authority that signs the HTTPS this container sends to GitHubEgress. Cloudflare makes a
// new one for every container, so this runs on each start and again when this object reattaches to a container.
const TRUST_CA = `
ca=/etc/cloudflare/certs/cloudflare-containers-ca.crt
trusted=/usr/local/share/ca-certificates/cloudflare-containers-ca.crt
[ -f "$ca" ] || exit 0
cmp -s "$ca" "$trusted" || { cp "$ca" "$trusted" && update-ca-certificates >/dev/null; }
`;

// Asks Claude Code to stop, and kills the turn's whole process session when it has not stopped in 10 seconds.
// The request is SIGTERM because a shell starts its background commands with SIGINT ignored.
const STOP = `
kill -TERM "$(cat "$1/pid")" 2>/dev/null
for _ in $(seq 100); do [ -f "$1/exit" ] && exit 0; sleep 0.1; done
kill -KILL -- "-$(cat "$1/wrapper.pid")" 2>/dev/null
echo 137 > "$1/exit.tmp" && mv "$1/exit.tmp" "$1/exit"
`;

const encoder = new TextEncoder();
const frame = (json: string, seq?: number) => encoder.encode(`${seq === undefined ? "" : `id: ${seq}\n`}data: ${json}\n\n`);
const KEEP_ALIVE = encoder.encode(": keep-alive\n\n");

export class Session extends DurableObject<Env> {
	private readonly sql: SqlStorage;
	private readonly kv: SyncKvStorage;
	private turn: Turn | undefined;
	// The task that follows the running turn's output. At most one exists.
	private following: Promise<void> | undefined;
	private queue: Promise<unknown> = Promise.resolve();
	private readonly clients = new Set<Client>();
	private keepAlive: ReturnType<typeof setInterval> | undefined;
	// The last few things that went wrong in this object since it started, shown by view().
	private readonly problems: string[] = [];

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.sql = ctx.storage.sql;
		this.kv = ctx.storage.kv;
		this.sql.exec("CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, json TEXT NOT NULL)");
		this.turn = this.kv.get<Turn>("turn");
		// A container that outlived this object keeps running, but its link to the outbound handlers may not.
		if (ctx.container?.running) {
			void ctx.blockConcurrencyWhile(async () => {
				await this.intercept();
				await this.container.setInactivityTimeout(INACTIVITY_MS);
				await this.trustCa();
			});
		}
	}

	// ---- Called by the Worker ----

	// `failed` is set when the turn was recorded but could not start, which the session's log explains.
	async send(message: Message, id: string): Promise<{ accepted: true; turn: number; failed?: true } | { accepted: false; reason: string; code?: string }> {
		return this.exclusive(async () => {
			await this.settle();
			if (this.turn) return { accepted: false, reason: "A turn is running. Stop it or wait for it to finish." };

			const n = (this.kv.get<number>("turns") ?? 0) + 1;
			const setup = this.kv.get<Setup>("setup");
			// If the first machine stopped before its first snapshot, the replacement needs a checkout too.
			const needsCheckout = setup?.repo && (n === 1 || (!this.container.running && !this.snapshotId()));
			if (needsCheckout) {
				if (n === 1 && message.branch) setup.branch = message.branch;
				this.kv.put("setup", setup);
				try {
					await this.checkout(setup);
				} catch (error) {
					this.problem("checkout", error);
					if (this.container.running) await this.container.destroy();
					return { accepted: false, code: "checkout", reason: `Couldn’t open ${setup.repo} on ${setup.branch}. Check the branch and GitHub access.` };
				}
			}
			this.kv.put("turns", n);
			this.kv.put("name", id);
			this.kv.delete("inspectOnly");
			// A schedule's run starts with the message the person saved, sent by the harness.
			const scheduled = n === 1 && this.kv.get<boolean>("scheduled") === true;
			const origin: Origin | undefined = scheduled ? "schedule" : this.kv.get<boolean>("thread") ? "thread" : undefined;
			this.kv.put<Preferences>("preferences", { model: message.model, effort: message.effort });
			this.append({ type: "harness.user", turn: n, text: message.text, model: message.model, effort: message.effort, ...(scheduled ? { scheduled } : {}), ...(message.agent ? { agent: true } : {}) });
			try {
				if (!needsCheckout) await this.ensureContainer();
				const launched = await this.run(LAUNCH, [turnDir(n), this.claudeSession(), ...claudeCommand(message, setup, origin)], { stdin: message.text, cwd: "/workspace" });
				if (launched.exitCode !== 0) throw new Error(`The turn did not start: ${launched.text.slice(0, 500)}`);
			} catch (error) {
				this.append({ type: "harness.turn_end", turn: n, exitCode: null, error: String(error) });
				return { accepted: true, turn: n, failed: true };
			}
			this.turn = { id, n, offset: 0, stopping: false };
			this.kv.put("turn", this.turn);
			await this.ctx.storage.setAlarm(Date.now() + TURN_TICK_MS);
			await this.reportRunning(id, true);
			this.follow();
			return { accepted: true, turn: n };
		});
	}

	async stop(): Promise<{ stopping: boolean }> {
		const turn = this.turn;
		if (!turn || !this.container.running) return { stopping: false };
		turn.stopping = true;
		this.kv.put("turn", turn);
		await this.run(STOP, [turnDir(turn.n)]);
		return { stopping: true };
	}

	async view() {
		this.follow();
		return {
			setup: this.kv.get<Setup>("setup"),
			started: this.kv.get<number>("turns") !== undefined,
			connections: this.connections(),
			running: Boolean(this.turn),
			stopping: this.turn?.stopping ?? false,
			container: this.container.running,
			lastSeq: this.lastSeq(),
			snapshot: this.snapshotId(),
			problems: this.problems,
		};
	}

	// The saved disk the next start restores, if there is one. Snapshot cleanup must never delete it.
	snapshotId(): string | undefined {
		return this.kv.get<ContainerSnapshot>("snapshot")?.id;
	}

	mcpAccess() {
		return { scope: this.kv.get<Setup>("setup")?.scope, choice: this.connections() };
	}

	// Projects opt into named connections. Standalone sessions keep their original opt-out behavior.
	connections(): Connections {
		const on = this.kv.get<string[]>("mcp-on");
		return on ? { on } : { off: this.kv.get<string[]>("mcp-off") ?? [] };
	}

	setConnections(choice: Connections): Connections {
		if ("on" in choice) {
			this.kv.put("mcp-on", choice.on);
			this.kv.delete("mcp-off");
		} else {
			this.kv.put("mcp-off", choice.off);
			this.kv.delete("mcp-on");
		}
		return choice;
	}

	// Called by the MCP gateway for every tool call, so the log shows what was called even when the
	// command that made the call hid it.
	async recordMcp(call: { server: string; tool: string; ok: boolean; ms: number; arguments: string; error?: string }): Promise<void> {
		this.append({ type: "harness.mcp", ...call });
	}

	// Called by the schedules gateway when the agent proposes a schedule or a change to one, so the conversation
	// shows a card where the person starts or dismisses it.
	async recordSchedule(proposal: { schedule: string; proposal: string; change: boolean; name: string; when: string; prompt: string }): Promise<void> {
		this.append({ type: "harness.schedule", ...proposal });
	}

	// The person started or dismissed a proposal, so its card says so on every device.
	async recordScheduleAnswer(proposal: string, started: boolean): Promise<void> {
		if (this.owner()) this.append({ type: "harness.schedule_answer", proposal, started });
	}

	// Called by the threads gateway when the agent starts a thread, writes to one again, or deletes one, so the
	// conversation shows it and the page learns that the list of sessions changed.
	async recordThread(thread: { thread: string; name: string; again: boolean; deleted?: true }): Promise<void> {
		this.append({ type: "harness.thread", ...thread });
	}

	// What a thread of this session starts from: the same repository, branch, and connections, and the model and
	// effort of its latest message. `id` is the session's ID in its account's registry, and `thread` is true for
	// a session that is itself a thread, which starts none.
	threadBase(): { id: string | undefined; thread: boolean; setup: Setup | undefined; connections: Connections; preferences: Partial<Preferences> } {
		return {
			id: this.kv.get<string>("name") ?? this.turn?.id,
			thread: this.kv.get<boolean>("thread") === true,
			setup: this.kv.get<Setup>("setup"),
			connections: this.connections(),
			preferences: this.kv.get<Preferences>("preferences") ?? {},
		};
	}

	// How the latest turn went and what the agent said last, for the session that started this thread.
	reply(): ThreadReply {
		// A turn's result and end are the last events of its log, but for a name or a note that came after.
		const rows = this.sql.exec<{ json: string }>("SELECT json FROM events ORDER BY seq DESC LIMIT 30").toArray();
		return replyOf(rows.map((row) => JSON.parse(row.json)), { running: Boolean(this.turn), started: this.kv.get<number>("turns") !== undefined });
	}

	// What a schedule proposed from this session starts from: the session's project, and the model and effort of
	// its latest message.
	scheduleDefaults(): Partial<Preferences> & { scope?: string } {
		return { scope: this.kv.get<Setup>("setup")?.scope, ...this.kv.get<Preferences>("preferences") };
	}

	// The account the session belongs to. The Worker sets it when it creates the session.
	owner(): string | undefined {
		return this.kv.get<string>("owner");
	}

	// `origin` marks a session a schedule or another session's agent starts, whose first message the harness sends.
	setOwner(user: string, setup?: Setup, off?: string[], origin?: Origin): void {
		this.kv.put("owner", user);
		if (origin === "schedule") this.kv.put("scheduled", true);
		if (origin === "thread") this.kv.put("thread", true);
		if (setup) {
			this.kv.put("setup", setup);
			this.setConnections({ on: setup.connections });
		} else if (off) this.setConnections({ off });
	}

	// ---- Called by the operator API (/ops), for whoever runs the harness to find what went wrong ----

	// Everything the session keeps about itself, besides the event log.
	diagnosis() {
		const log = this.sql.exec<{ count: number; first: number | null; last: number | null }>("SELECT COUNT(*) AS count, MIN(at) AS first, MAX(at) AS last FROM events").one();
		return {
			owner: this.owner(),
			turns: this.kv.get<number>("turns") ?? 0,
			turn: this.turn ?? null,
			container: this.container.running,
			idleSince: this.kv.get<number>("idleSince") ?? null,
			claudeSession: this.kv.get<string>("claudeSession") ?? null,
			snapshot: this.kv.get<ContainerSnapshot>("snapshot") ?? null,
			connections: this.connections(),
			log: { events: log.count, lastSeq: this.lastSeq(), first: log.first, last: log.last },
			problems: this.problems,
		};
	}

	events(after: number, limit: number): { seq: number; at: number; event: unknown }[] {
		return this.sql
			.exec<{ seq: number; at: number; json: string }>("SELECT seq, at, json FROM events WHERE seq > ? ORDER BY seq LIMIT ?", after, limit)
			.toArray()
			.map((row) => ({ seq: row.seq, at: row.at, event: JSON.parse(row.json) }));
	}

	// Runs a command in the session's machine, as its turns do. A stopped machine starts from the last saved state
	// and, unless a turn runs meanwhile, is stopped again later without being saved, so looking around never
	// changes what the next turn starts from.
	async shell(command: string, timeoutMs: number): Promise<{ exitCode: number; text: string }> {
		if (!this.owner()) throw new Error("No such session.");
		await this.exclusive(async () => {
			if (this.container.running) return;
			await this.ensureContainer();
			this.kv.put("inspectOnly", true);
			this.kv.put("idleSince", Date.now());
			if (!this.turn) await this.ctx.storage.setAlarm(Date.now() + IDLE_STOP_MS);
		});
		return this.run(command, [], { cwd: "/workspace", timeoutMs });
	}

	// Tells the page the session's name, which arrives after its first message.
	async announceTitle(title: string): Promise<void> {
		this.append({ type: "harness.title", title });
	}

	async erase(): Promise<void> {
		await this.exclusive(async () => {
			for (const client of this.clients) client.controller.close();
			this.clients.clear();
			if (this.container.running) await this.container.destroy();
			await this.ctx.storage.deleteAlarm();
			await this.ctx.storage.deleteAll();
			this.turn = undefined;
		});
	}

	// The page's event stream: every stored event after `after`, then events as they happen.
	async fetch(request: Request): Promise<Response> {
		this.follow();
		const after = Number(new URL(request.url).searchParams.get("after")) || 0;
		let client: Client;
		const stream = new ReadableStream<Uint8Array>(
			{
				start: (controller) => {
					client = { controller, cursor: after, caughtUp: false, stalledTicks: 0 };
					this.clients.add(client);
					this.keepAlive ??= setInterval(() => this.tickClients(), KEEP_ALIVE_MS);
				},
				// Runs whenever the page has room for more. Stored events always come from the log, in order.
				pull: (controller) => {
					if (client.caughtUp) return;
					const rows = this.sql.exec<{ seq: number; json: string }>("SELECT seq, json FROM events WHERE seq > ? ORDER BY seq LIMIT ?", client.cursor, REPLAY_BATCH).toArray();
					for (const row of rows) controller.enqueue(frame(row.json, row.seq));
					if (rows.length > 0) client.cursor = rows[rows.length - 1].seq;
					else {
						client.caughtUp = true;
						controller.enqueue(frame(JSON.stringify({ type: "harness.caught_up", running: Boolean(this.turn) })));
					}
				},
				cancel: () => this.drop(client),
			},
			new ByteLengthQueuingStrategy({ highWaterMark: STREAM_BUFFER_BYTES }),
		);
		return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" } });
	}

	async alarm(): Promise<void> {
		const build = this.kv.get<Build>("build");
		if (build) return this.prebuild(build);
		// An alarm that throws is retried only a few times, so this one never throws and always decides its successor.
		try {
			await this.tick();
		} catch (error) {
			this.problem("alarm", error);
			await this.ctx.storage.setAlarm(Date.now() + TURN_TICK_MS);
		}
	}

	// ---- Turn lifecycle ----

	// The project list can show background work without opening every session or its event stream. How a turn
	// ended is how a schedule's run went.
	private async reportRunning(id: string, running: boolean, outcome?: { ok: boolean; stopped: boolean }): Promise<void> {
		const user = this.owner();
		if (user && id) await this.env.REGISTRY.getByName(user).setRunning(id, running, outcome).catch((error) => this.problem("session list", error));
	}

	private async tick(): Promise<void> {
		if (this.turn) {
			if (this.container.running) await this.container.setInactivityTimeout(INACTIVITY_MS);
			this.follow();
			await this.ctx.storage.setAlarm(Date.now() + TURN_TICK_MS);
			return;
		}
		if (!this.container.running) return;
		const due = (this.kv.get<number>("idleSince") ?? 0) + IDLE_STOP_MS;
		if (Date.now() < due) {
			await this.ctx.storage.setAlarm(due);
			return;
		}
		await this.exclusive(async () => {
			if (this.turn || !this.container.running) return;
			if (!this.kv.get<boolean>("inspectOnly")) await this.snapshot();
			this.kv.delete("inspectOnly");
			await this.container.destroy();
		});
	}

	// Makes sure the running turn's output is being followed. Safe to call at any time.
	private follow(): void {
		if (!this.turn || this.following) return;
		// finally() runs after this assignment even when followTurn() has nothing to wait for.
		this.following = this.followTurn(this.turn).finally(() => {
			this.following = undefined;
		});
	}

	// Follows the turn's output until it stops arriving, then closes the turn if it has ended.
	// When it has not, for example after a failed read, the next alarm calls follow() again.
	private async followTurn(turn: Turn): Promise<void> {
		try {
			if (this.container.running) await this.read(turn, FOLLOW);
		} catch (error) {
			this.problem("following the turn", error);
		}
		await this.exclusive(() => this.settle()).catch((error) => this.problem("settling the turn", error));
	}

	// Copies the turn's output from its current offset into the log, until the command ends.
	private async read(turn: Turn, script: string): Promise<void> {
		const process = await this.container.exec(["bash", "-c", script, "read", turnDir(turn.n), String(turn.offset + 1)], { stderr: "ignore" });
		const reader = new LineReader(turn.offset);
		for await (const chunk of process.stdout as ReadableStream<Uint8Array>) this.ingest(turn, reader.push(chunk));
	}

	// Runs without awaiting, so the stored events and the stored offset are written together or not at all.
	private ingest(turn: Turn, lines: Line[]): void {
		if (lines.length === 0) return;
		for (const line of lines) {
			if (line.text.trim() !== "") {
				let event: unknown;
				try {
					event = JSON.parse(line.text);
				} catch {
					event = undefined;
				}
				if (typeof event !== "object" || event === null || Array.isArray(event)) {
					event = { type: "harness.notice", message: line.text.slice(0, 2000) };
				}
				const disposition = classify(event as Record<string, unknown>);
				if (disposition === "store") this.appendJson(toStored(event as Record<string, unknown>));
				else if (disposition === "live") this.publish(frame(line.text));
			}
			turn.offset = line.end;
		}
		this.kv.put("turn", turn);
	}

	// Closes the recorded turn if it has ended. Call it inside exclusive().
	private async settle(): Promise<void> {
		const turn = this.turn;
		if (!turn) return;

		if (!this.container.running) {
			this.append({
				type: "harness.turn_end",
				turn: turn.n,
				exitCode: null,
				lost: true,
				error: "The container stopped during this turn. The next message starts from the files and conversation saved after the previous turn.",
			});
			this.turn = undefined;
			this.kv.delete("turn");
			await this.reportRunning(turn.id, false, { ok: false, stopped: false });
			return;
		}

		const dir = turnDir(turn.n);
		const status = (await this.run(STATUS, [dir])).text.trim();
		if (status === "running") return;
		await this.read(turn, READ_REST);
		const exitCode = status === "gone" ? null : Number(status);
		const error = exitCode === 0 ? undefined : (await this.run(`tail -c 2000 "$1/err.log"`, [dir])).text.trim() || undefined;
		await this.run(`rm -rf "$1"`, [dir]);

		this.append({ type: "harness.turn_end", turn: turn.n, exitCode, stopped: turn.stopping || undefined, error });
		this.turn = undefined;
		this.kv.delete("turn");
		this.kv.put("idleSince", Date.now());
		await this.ctx.storage.setAlarm(Date.now() + IDLE_STOP_MS);
		await this.reportRunning(turn.id, false, { ok: exitCode === 0, stopped: turn.stopping });
		try {
			await this.snapshot();
		} catch (error) {
			this.append({ type: "harness.notice", message: `Saving the container after turn ${turn.n} failed: ${String(error)}` });
		}
	}

	// ---- Project builders ----

	// A full clone covers all branches. Refresh a week-old base in the background while it still works.
	// Maintenance seeds existing projects once, without repeatedly rebuilding inactive or inaccessible ones.
	async projectBase(user: string, source: Source, options: BaseRequest = {}): Promise<string | undefined> {
		const image = this.container.images.base;
		const now = Date.now();
		const base = this.kv.get<Base>("base");
		const failed = base && base.snapshot === options.failed;
		if (failed) this.kv.delete("base");
		const current = base && !failed && base.image === image && now - base.at < 29 * DAY_MS ? base : undefined;
		if (current && now - current.at < 7 * DAY_MS) return current.snapshot;

		// Coalesce parallel requests and back off after a failed clone.
		const last = this.kv.get<Build>("build");
		if (last && options.maintenance) return current?.snapshot;
		if (last && !failed && last.image === image && now - last.at < 10 * 60_000) return current?.snapshot;
		this.kv.put<Build>("build", { user, source, image, at: now });
		await this.ctx.storage.setAlarm(now);
		return current?.snapshot;
	}

	private async prebuild(build: Build): Promise<void> {
		const { user, source } = build;
		try {
			// A queued request may have come from a session whose project has since changed.
			const project = (await this.env.REGISTRY.getByName(user).projects()).find((p) => p.id === source.id);
			if (!project || project.archived || project.repo !== source.repo || project.accountCheckout !== source.accountCheckout) return;
			if (this.container.running) await this.container.destroy();
			await this.ensureContainer();
			await this.git(user, source.repo, source.accountCheckout);
			const snapshot = await this.container.snapshotContainer({ name: `tiny-harness-project-${Date.now()}` });
			this.kv.put<Base>("base", { at: Date.now(), image: this.container.images.base, snapshot: snapshot.id });
			console.log({ prebuild: source.id, ms: Date.now() - build.at, bytes: snapshot.size });
		} catch (error) {
			this.problem("prebuild", error);
		} finally {
			if (this.container.running) await this.container.destroy();
		}
	}

	// ---- Container ----

	// Grant the Git read only during the initial checkout. Do not record a message or launch Claude
	// until it succeeds, so the user can fix a branch and retry in the same session.
	private async checkout({ repo, branch, scope, accountCheckout }: Setup): Promise<void> {
		const user = this.owner();
		if (!user) throw new Error("No session owner");
		const started = Date.now();
		let base: string | undefined;
		if (scope && !this.container.running && !this.snapshotId()) {
			const source = { id: scope, repo, accountCheckout };
			try {
				base = await projectBase(this.env, user, source);
				if (base) await this.ensureContainer(base);
			} catch (error) {
				// Only a disposable project base may fall back to a fresh clone.
				this.problem("project base", error);
				if (this.container.running) await this.container.destroy();
				if (base) this.ctx.waitUntil(projectBase(this.env, user, source, { failed: base }));
				base = undefined;
			}
		}
		if (!base) await this.ensureContainer();
		const choice = this.connections();
		const github = scope ? accountCheckout : "on" in choice && choice.on.includes("github");
		await this.git(user, repo, github, branch);
		console.log({ checkout: base ? "fetch" : "clone", project: scope, ms: Date.now() - started });
	}

	private async git(user: string, repo: string, github: boolean, branch?: string): Promise<void> {
		await this.container.interceptOutboundHttp(GIT_HOST, this.ctx.exports.GitEgress({ props: { user, repo, github } }));
		try {
			const result = await this.run(branch ? CHECKOUT : PREBUILD, branch ? [repo, branch] : [repo], { cwd: "/workspace", timeoutMs: 300_000 });
			if (result.exitCode !== 0) throw new Error(`Git exited with ${result.exitCode}`);
		} finally {
			await this.container.interceptOutboundHttp(GIT_HOST, this.ctx.exports.GitEgress({ props: { user, repo: "", github: false } }));
		}
	}

	private get container(): Container {
		const container = this.ctx.container;
		if (!container) throw new Error("This Durable Object has no container configured");
		return container;
	}

	private async intercept(): Promise<void> {
		const user = this.owner();
		if (!user) return;
		await this.container.interceptOutboundHttp(ANTHROPIC_HOST, this.ctx.exports.AnthropicEgress({ props: { user } }));
		await this.container.interceptOutboundHttp(MCP_HOST, this.ctx.exports.McpEgress({ props: { session: this.ctx.id.toString(), user } }));
		await this.container.interceptOutboundHttp(SCHEDULES_HOST, this.ctx.exports.SchedulesEgress({ props: { session: this.ctx.id.toString(), user } }));
		await this.container.interceptOutboundHttp(THREADS_HOST, this.ctx.exports.ThreadsEgress({ props: { session: this.ctx.id.toString(), user } }));
		const github = this.ctx.exports.GitHubEgress({ props: { session: this.ctx.id.toString(), user } });
		for (const host of GITHUB_HOSTS) await this.container.interceptOutboundHttps(host, github);
	}

	private async trustCa(): Promise<void> {
		const result = await this.run(TRUST_CA, [], { timeoutMs: 120_000 });
		if (result.exitCode !== 0) this.problem("certificate authority", result.text.slice(0, 500));
	}

	// Starts the container from the last saved state, or from the image for a new session.
	// A saved state that fails to restore is an error: starting from the image instead would silently drop the user's files.
	private async ensureContainer(base?: string): Promise<void> {
		const container = this.container;
		if (container.running) return;
		await this.intercept();
		const snapshot = this.snapshotId() ?? base;
		container.start({
			...(snapshot ? { containerSnapshot: { id: snapshot } } : { image: container.images.base }),
			instance: "standard-1",
			enableInternet: true,
			entrypoint: ["tini", "--", "sleep", "infinity"],
		});
		await container.setInactivityTimeout(INACTIVITY_MS);
		if (this.owner()) this.ctx.waitUntil(container.monitor().then(() => this.problem("container", "exited"), (error: unknown) => this.problem("container", error)));
		// exec() waits for a container that is still starting.
		await this.trustCa();
	}

	private async snapshot(): Promise<void> {
		this.kv.put("snapshot", await this.container.snapshotContainer({ name: `tiny-harness-${Date.now()}` }));
	}

	private async run(script: string, args: string[], options: { stdin?: string; cwd?: string; timeoutMs?: number } = {}): Promise<{ exitCode: number; text: string }> {
		const process = await this.container.exec(["bash", "-c", script, "harness", ...args], {
			cwd: options.cwd ?? "/",
			env: CONTAINER_ENV,
			stderr: "combined",
			signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
			...(options.stdin === undefined ? {} : { stdin: new Response(options.stdin).body as ReadableStream }),
		});
		const output = await process.output();
		return { exitCode: output.exitCode, text: new TextDecoder().decode(output.stdout) };
	}

	private problem(where: string, error: unknown): void {
		console.error(where, String(error));
		this.problems.push(`${new Date().toISOString()} ${where}: ${String(error)}`);
		if (this.problems.length > 10) this.problems.shift();
	}

	// Runs tasks that start, save, or stop the container one at a time, in the order they were requested.
	private exclusive<T>(task: () => Promise<T>): Promise<T> {
		const result = this.queue.then(task, task);
		this.queue = result.catch(() => undefined);
		return result;
	}

	// One Claude Code conversation per session, created on the first turn.
	private claudeSession(): string {
		let id = this.kv.get<string>("claudeSession");
		if (!id) {
			id = crypto.randomUUID();
			this.kv.put("claudeSession", id);
		}
		return id;
	}

	// ---- Event log and page streams ----

	private append(event: Record<string, unknown>): void {
		this.appendJson(JSON.stringify(event));
	}

	private appendJson(json: string): void {
		const { seq } = this.sql.exec<{ seq: number }>("INSERT INTO events (at, json) VALUES (?, ?) RETURNING seq", Date.now(), json).one();
		const bytes = frame(json, seq);
		for (const client of this.clients) {
			if (client.caughtUp && roomIn(client)) {
				this.enqueue(client, bytes);
				client.cursor = seq;
			} else {
				// The page is behind. Its next pull reads this event from the log.
				client.caughtUp = false;
			}
		}
	}

	// Forwards an event that is not stored, such as partial output, to the pages that are up to date.
	private publish(bytes: Uint8Array): void {
		for (const client of this.clients) if (client.caughtUp && roomIn(client)) this.enqueue(client, bytes);
	}

	private tickClients(): void {
		for (const client of this.clients) {
			if (roomIn(client)) {
				client.stalledTicks = 0;
				if (client.caughtUp) this.enqueue(client, KEEP_ALIVE);
			} else if (++client.stalledTicks >= STALLED_TICKS) {
				// A page that has read nothing for a minute is gone. It reconnects from its last event if it is not.
				this.drop(client);
				try {
					client.controller.close();
				} catch {}
			}
		}
	}

	private enqueue(client: Client, bytes: Uint8Array): void {
		try {
			client.controller.enqueue(bytes);
		} catch {
			this.drop(client);
		}
	}

	private drop(client: Client): void {
		this.clients.delete(client);
		if (this.clients.size === 0 && this.keepAlive !== undefined) {
			clearInterval(this.keepAlive);
			this.keepAlive = undefined;
		}
	}

	private lastSeq(): number {
		return this.sql.exec<{ seq: number | null }>("SELECT MAX(seq) AS seq FROM events").one().seq ?? 0;
	}
}

const turnDir = (n: number) => `${TURNS_DIR}/${n}`;

const roomIn = (client: Client) => (client.controller.desiredSize ?? 0) > 0;

// Stock Claude Code, one prompt, the shell as its only tool, events as JSON lines.
function claudeCommand(message: Message, setup?: Setup, origin?: Origin): string[] {
	const prompt = SYSTEM_PROMPT + (origin === "schedule" ? SCHEDULED_RUN : origin === "thread" ? THREAD : "");
	return [
		"claude", "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
		"--tools", "Bash",
		"--system-prompt", setup?.instructions ? `${prompt}\n# Project instructions\n\n${setup.instructions}` : prompt,
		"--setting-sources", "",
		"--strict-mcp-config",
		"--permission-mode", "bypassPermissions",
		"--model", message.model,
		"--effort", message.effort,
	];
}
