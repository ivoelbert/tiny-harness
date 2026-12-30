// One bot installation per Slack workspace, shared by every account that proved its Slack member through OAuth.
// Channels belong to a project, so any of its connected members can start work there. A thread is one session,
// owned by whoever started it. Links and choices live beside the grant, so a signed event never needs to search
// accounts or trust an account, project or session ID in message text.
import { DurableObject } from "cloudflare:workers";
import { appsOf } from "./catalog";
import { chartLink } from "./chart";
import { manages, type Project } from "./projects";
import { LEGACY_MODEL, type Preferences } from "./providers";
import type { SessionInfo } from "./registry";
import type { Release } from "./releases";
import type { PostedChart } from "./session";
import { managedHost, type Person } from "./sharing";
import { fromSlack, withoutLinks } from "./slackText";
import { fallbackTitle } from "./title";
import { seal, unseal } from "./vault";

type Installation = { id: string; name: string; bot: string; origin: string };
type Installed = Installation & { sealed: string };
// A Tiny account and the Slack member it speaks for. Each is linked at most once per workspace.
type Account = { user: string; member: string; version: string; suspended: number };
type Channel = { id: string; name: string; is_private?: boolean; is_archived?: boolean; is_member?: boolean; is_mpim?: boolean };
type Link = { project: string; channel: string; name: string; locked: number };
type SlackMessage = { ts: string; thread_ts?: string; text?: string; user: string; bot_id?: string; files?: { name?: string; permalink?: string }[]; username?: string; attachments?: { title?: string; text?: string; fallback?: string }[]; reply_count?: number };
type Event = SlackMessage & { type: string; subtype?: string; channel: string; channel_type?: string; inviter?: string };
// `news` is what a workflow posted to start the thread, when it asks for work there.
type Request = { channel: string; root: string; ts: string; text: string; news?: string; run?: string; invite?: boolean; choice?: string; connect?: boolean; reply?: { member: string; session: string; user?: string } };
type Pin = { user: string; project: string; session?: string };
// Work shows as Tiny's status in the thread, last set at `shown`. Where Slack refused one, `progress` is a message to edit.
// `asked` is the request's own message, and `posting` means its answer may already be in the thread.
type Delivery = { project: string; session: string; progress?: string; turn?: number; asked?: string; shown?: number; posting?: boolean };
type Job = { id: string; user: string; thread: string; data: string; state: string; created: number };
const DAY = 86_400_000;
const HEADS = "SELECT min(rowid) FROM inbox WHERE state NOT IN ('done','pick') GROUP BY thread";
const direct = (channel: string) => channel.startsWith("D");
const show = (c: Channel) => ({ id: c.id, name: c.name, private: !!c.is_private });
const plain = (text: string) => ({ type: "plain_text", text, emoji: true });
const WORKING = "is looking into it…";
const STATUS_REFRESH = 60_000; // Slack drops a status after two minutes.
// A session wakes its thread when a turn ends. This check is for a wake that got lost, and keeps the status showing.
// Threads share its times, so many at work don't add up to many alarms, which Cloudflare warns about.
const CHECK = 30_000;
const nextCheck = () => Math.ceil(Date.now() / CHECK + 0.5) * CHECK;
const INTERRUPTED_START = "I lost contact while starting this request. Check your sessions before trying again.";
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// Slack shows a picture only as a block of its own, so an answer with charts is cut at each of them. `text` is the
// same answer for a notification, and for when Slack can't load a picture.
function withCharts(reply: string, charts: { line: number; label: string; url: string }[], footer: string) {
	const lines = reply.split(/\r?\n/), blocks: unknown[] = [], text: string[] = [];
	let room = 3200, next = 0;
	const prose = (end: number) => {
		const part = escape(lines.slice(next, end).join("\n").trim().slice(0, room));
		room -= part.length;
		if (!part) return;
		blocks.push({ type: "markdown", text: part });
		text.push(part);
	};
	for (const { line, label, url } of charts) {
		if (room <= 0) break;
		prose(line);
		next = line + 1;
		blocks.push({ type: "image", image_url: `${url}.png`, alt_text: label },
			{ type: "context", elements: [{ type: "mrkdwn", text: `<${url}|Explore this chart ↗>` }] });
		text.push(`[${escape(label).replace(/[[\]]/g, "")}](${url})`);
	}
	if (room > 0) prose(lines.length);
	return { blocks: [...blocks, { type: "markdown", text: footer }], text: [...text, footer].join("\n\n") };
}

function namedProject(projects: Project[], text: string) {
	const named = projects.filter(p => {
		const name = p.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		return new RegExp(`(?<![\\p{L}\\p{N}_])${name}(?![\\p{L}\\p{N}_])`, "iu").test(text);
	});
	return named.length === 1 ? named[0] : undefined;
}

// Alerts from other apps often carry their words in attachments.
const words = ({ text, attachments = [] }: SlackMessage) => [text, ...attachments.map(a => [a.title, a.text ?? a.fallback].filter(Boolean).join("\n"))].filter(Boolean).join("\n").slice(0, 2000);
const filesOf = (m: SlackMessage) => m.files?.slice(0, 5).map(f => ({ name: f.name, link: f.permalink }));

class HistoryLimit extends Error {
	readonly until: number;
	constructor(seconds: number) {
		super("Slack thread history is rate limited.");
		this.until = Date.now() + (seconds || 60) * 1000;
	}
}

async function slack<T>(token: string, method: string, params: Record<string, unknown>, timeout = 12_000) {
	const read = method === "users.conversations" || (method.startsWith("conversations.") && method !== "conversations.join");
	const endpoint = `https://slack.com/api/${method}`;
	const response = await fetch(read ? `${endpoint}?${new URLSearchParams(params as Record<string, string>)}` : endpoint, {
		method: read ? "GET" : "POST", redirect: "manual", signal: AbortSignal.timeout(timeout),
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" },
		body: read ? undefined : JSON.stringify(params),
	});
	if (response.status === 429 && (method === "conversations.replies" || method === "conversations.history")) throw new HistoryLimit(Number(response.headers.get("retry-after")));
	const data = await response.json<T & { ok: boolean; error?: string; response_metadata?: { next_cursor?: string } }>();
	if (!response.ok || !data.ok) throw new Error(`Slack ${method}: ${data.error ?? response.status}`);
	return data;
}

export class Slack extends DurableObject<Env> {
	private readonly sql: SqlStorage;
	private readonly kv: SyncKvStorage;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.kv = ctx.storage.kv;
		this.sql = ctx.storage.sql;
		ctx.storage.transactionSync(() => this.migrate());
	}

	// Before members had their own accounts, the installer owned every thread. Keep them as they were.
	private migrate() {
		this.sql.exec("CREATE TABLE IF NOT EXISTS members (user TEXT PRIMARY KEY, member TEXT UNIQUE, version TEXT, suspended INTEGER DEFAULT 0)");
		this.sql.exec("CREATE TABLE IF NOT EXISTS links (project TEXT, channel TEXT, name TEXT, locked INTEGER, PRIMARY KEY(project,channel))");
		this.sql.exec("CREATE TABLE IF NOT EXISTS pins (thread TEXT PRIMARY KEY, project TEXT, session TEXT)");
		this.sql.exec("CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, thread TEXT, data TEXT, state TEXT, created INTEGER, retry INTEGER DEFAULT 0)");
		const legacy = this.kv.get<Installed & { user?: string; member?: string; version?: string }>("install");
		for (const table of ["pins", "inbox"]) {
			if (this.sql.exec<{ name: string }>(`PRAGMA table_info(${table})`).toArray().some(c => c.name === "user")) continue;
			this.sql.exec(`ALTER TABLE ${table} ADD COLUMN user TEXT`);
			this.sql.exec(`UPDATE ${table} SET user = ?`, legacy?.user ?? "");
		}
		if (legacy?.user && legacy.member) {
			const { user, member, version, ...install } = legacy;
			this.sql.exec("INSERT INTO members VALUES (?, ?, ?, ?)", user, member, version ?? crypto.randomUUID(), Number(this.kv.get("suspended") === user));
			this.kv.put("install", install);
		}
		this.kv.delete("suspended");
	}

	private installation() { return this.kv.get<Installed>("install"); }

	private account(user: string) {
		return this.sql.exec<Account>("SELECT * FROM members WHERE user = ?", user).toArray()[0];
	}

	private accountOf(member?: string) {
		return member ? this.sql.exec<Account>("SELECT * FROM members WHERE member = ?", member).toArray()[0] : undefined;
	}

	private changes = 0;

	// Only call with a member ID from Slack's own OAuth answer. It decides whose account a message runs in.
	async install(info: Installation & { user: string; member: string }, token: string) {
		const { user, member, ...install } = info;
		const sealed = await seal(this.env.MCP_KEY, `slack:${info.id}`, token);
		const taken = () => this.sql.exec("SELECT 1 FROM members WHERE (user = ?) <> (member = ?)", user, member).toArray().length > 0;
		if (taken()) return false;
		// Register before persisting a grant so a concurrent deletion can always find it.
		const version = this.changes;
		if (!await this.env.REGISTRY.getByName(user).slackTeam(info.id, true) || version !== this.changes || taken()) return false;
		this.kv.put("install", { ...install, sealed });
		this.sql.exec("INSERT OR REPLACE INTO members VALUES (?, ?, ?, 0)", user, member, crypto.randomUUID());
		return true;
	}

	cancelPending(user: string) {
		this.sql.exec("UPDATE members SET suspended = 1 WHERE user = ?", user);
		this.sql.exec("UPDATE inbox SET state = 'done', data = '' WHERE state <> 'done' AND user = ?", user);
	}

	// Forget one account and the channels of `projects` that nobody else is in. The rest stay for the other
	// members, and the bot token goes with the last account that used it.
	async disconnect(user: string, projects: string[] = []) {
		this.changes++;
		const current = this.installation();
		if (!current || !this.account(user)) return;
		for (const table of ["members", "pins", "inbox"]) this.sql.exec(`DELETE FROM ${table} WHERE user = ?`, user);
		for (const project of projects) this.sql.exec("DELETE FROM links WHERE project = ?", project);
		if (!this.sql.exec("SELECT 1 FROM members").toArray().length) {
			for (const table of ["links", "pins", "inbox"]) this.sql.exec(`DELETE FROM ${table}`);
			this.kv.delete("install");
			await this.ctx.storage.deleteAlarm();
		}
		await this.env.REGISTRY.getByName(user).slackTeam(current.id, false);
	}

	// The Worker checks that `user` is in `project` before asking for or changing its channels.
	workspace(user: string, project: string) {
		const current = this.installation();
		if (!current || !this.account(user)) return;
		const links = this.sql.exec<Link>("SELECT * FROM links WHERE project = ? ORDER BY name", project).toArray();
		return { id: current.id, name: current.name, channels: links.map(link => ({ id: link.channel, name: link.name, private: !!link.locked })) };
	}

	private token(current: Installed) {
		return unseal(this.env.MCP_KEY, `slack:${current.id}`, current.sealed);
	}

	async channels(user: string, cursor: string) {
		const current = this.installation();
		const account = this.account(user);
		if (!current || !account) throw new Error("No Slack connection.");
		const token = await this.token(current);
		// A bot can be invited to private conversations this member cannot see. List their intersection.
		const page = await slack<{ channels: Channel[] }>(token, "users.conversations", { user: account.member, types: "public_channel,private_channel", exclude_archived: "true", limit: "200", cursor });
		return { channels: page.channels.map(show), next: page.response_metadata?.next_cursor ?? "" };
	}

	async setChannel(user: string, project: string, channel: string, add: boolean) {
		const current = this.installation();
		const account = this.account(user);
		if (!current || !account) throw new Error("No Slack connection.");
		if (!add) {
			const threads = `${channel}:%`;
			this.sql.exec("DELETE FROM links WHERE channel = ? AND project = ?", channel, project);
			// Keep event IDs for retries. A late follow-up on a disconnected thread must not switch projects.
			this.sql.exec(`UPDATE inbox SET state = 'done', data = '' WHERE thread LIKE ? AND
				(state = 'pick' OR thread IN (SELECT thread FROM pins WHERE project = ?))`, threads, project);
			this.sql.exec("UPDATE pins SET session = NULL WHERE thread LIKE ? AND project = ?", threads, project);
			return;
		}
		const token = await this.token(current);
		const { channel: info } = await slack<{ channel: Channel }>(token, "conversations.info", { channel });
		if (!info.name || info.is_archived || info.is_mpim || (info.is_private && !info.is_member)) throw new Error("Invite Tiny first.");
		if (info.is_private) {
			let cursor = "";
			for (;;) {
				const page = await slack<{ members: string[] }>(token, "conversations.members", { channel, cursor, limit: "200" });
				if (page.members.includes(account.member)) break;
				cursor = page.response_metadata?.next_cursor ?? "";
				if (!cursor) throw new Error("Join the channel first.");
			}
		}
		if (!info.is_member) await slack(token, "conversations.join", { channel });
		if (account.version !== this.account(user)?.version) throw new Error("Workspace changed.");
		this.sql.exec("INSERT OR REPLACE INTO links VALUES (?, ?, ?, ?)", project, channel, info.name, Number(!!info.is_private));
	}

	// Acknowledge Slack only once the event and its wakeup are durable. Never persist other people's chatter.
	async receive(id: string, event: Event) {
		const current = this.installation();
		if (!current) return;
		if (event.type === "app_uninstalled") {
			for (const { user } of this.sql.exec<Account>("SELECT * FROM members").toArray()) await this.disconnect(user);
			return;
		}
		const { channel, ts, user } = event;
		if (!channel) return;
		if (event.type === "member_left_channel") {
			const members = this.sql.exec<Account>("SELECT * FROM members").toArray();
			const left = user === current.bot ? members : members.filter(m => m.member === user);
			for (const account of left) {
				this.sql.exec("DELETE FROM pins WHERE user = ? AND thread LIKE ?", account.user, `${channel}:%`);
				this.sql.exec("UPDATE inbox SET state = 'done', data = '' WHERE user = ? AND thread LIKE ?", account.user, `${channel}:%`);
			}
			// The project keeps its channel while someone else could still use it.
			if (left.length === members.length) this.sql.exec("DELETE FROM links WHERE channel = ?", channel);
			return;
		}
		const invite = event.type === "member_joined_channel" && user === current.bot;
		if (!invite) {
			if (!user || user === current.bot || event.bot_id || (event.subtype && event.subtype !== "file_share") || !ts) return;
			if (direct(channel) ? event.type !== "message" || event.channel_type !== "im" : event.type !== "app_mention") return;
		}
		const root = invite ? id : event.thread_ts ?? ts;
		const thread = `${channel}:${root}`;
		const text = fromSlack((event.text ?? "").replaceAll(`<@${current.bot}>`, "")).trim();
		const data: Request = { channel, root, ts, text, invite };
		const sender = this.accountOf(invite ? event.inviter : user);
		let account = sender;
		// A thread is one session. Whoever mentions Tiny continues it, in its owner's account. A queued reply
		// belongs only to the session that was linked when it arrived.
		const pin = this.pin(thread);
		if (pin?.session && pin.user !== sender?.user && this.account(pin.user)) {
			if (!text) return;
			account = this.account(pin.user);
			data.reply = { member: user, session: pin.session, user: sender?.user };
		}
		if (!account) return;
		// Don't queue a new message during revocation for delivery after a
		// later reinvitation. A fresh sign-in resumes normal dispatch.
		if (account.suspended) {
			if (!await this.env.REGISTRY.getByName(account.user).invited() || account.version !== this.account(account.user)?.version) return;
			this.sql.exec("UPDATE members SET suspended = 0 WHERE user = ?", account.user);
		}
		if (this.sql.exec("INSERT OR IGNORE INTO inbox (id, user, thread, data, state, created) VALUES (?, ?, ?, ?, 'ready', ?)", id, account.user, thread, JSON.stringify(data), Date.now()).rowsWritten) {
			await this.ctx.storage.setAlarm(Date.now());
		}
	}

	async choose(member: string, channel: string, id: string, project: string) {
		const account = this.accountOf(member);
		if (!account) return;
		const [job] = this.sql.exec<Job>("SELECT * FROM inbox WHERE id = ? AND user = ? AND state = 'pick'", id, account.user).toArray();
		if (!job || !job.thread.startsWith(`${channel}:`) || job.created < Date.now() - 600_000) return;
		const request: Request = JSON.parse(job.data);
		this.sql.exec("UPDATE inbox SET state = 'ready', data = ? WHERE id = ?", JSON.stringify({ ...request, choice: project }), id);
		await this.ctx.storage.setAlarm(Date.now());
	}

	private projects(channel: string) {
		return this.sql.exec<Link>("SELECT project FROM links WHERE channel = ?", channel).toArray().map(link => link.project);
	}

	private pin(thread: string) {
		return this.sql.exec<Pin>("SELECT * FROM pins WHERE thread = ?", thread).toArray()[0];
	}

	// An in-app report must still belong to this account, project and exact thread.
	async report(user: string, thread: string, session: string, text: string, answering = false) {
		const current = this.installation();
		const account = this.account(user);
		const pin = this.pin(thread);
		if (!current || !account || pin?.user !== user || pin.session !== session) return false;
		const [channel, root] = thread.split(":");
		const row = await this.env.REGISTRY.getByName(user).projectSession(pin.project, session);
		if (!row || row.deleteAt) return false;
		const token = await this.token(current);
		if (account.version !== this.account(user)?.version || this.pin(thread)?.session !== session) return false;
		await slack(token, "chat.postMessage", { channel, thread_ts: root, markdown_text: escape(text), unfurl_links: false, unfurl_media: false });
		// Slack takes the status away with each message, but the answer is still to come.
		if (answering) await slack(token, "assistant.threads.setStatus", { channel_id: channel, thread_ts: root, status: WORKING }, 2000).catch(() => null);
		return true;
	}

	// The bot reads the thread's own channel, where everyone who can mention it can read too. Messages are oldest first.
	async read(user: string, thread: string, session: string, { before, replies }: { before?: string; replies?: string }) {
		const current = this.installation();
		const linked = () => this.account(user) && this.pin(thread)?.user === user && this.pin(thread)?.session === session;
		if (!current || !linked()) return;
		const [channel, root] = thread.split(":");
		try {
			const { messages } = await slack<{ messages: SlackMessage[] }>(await this.token(current), replies ? "conversations.replies" : "conversations.history",
				{ channel, ...(replies ? { ts: replies, limit: "100" } : { latest: before ?? root, limit: "20" }) });
			if (!linked()) return;
			return { messages: (replies ? messages : messages.reverse()).map(m => ({
				ts: m.ts, author: m.user === current.bot ? "Tiny" : m.user ?? m.username ?? "app", text: words(m), files: filesOf(m), replies: m.reply_count,
			})) };
		} catch (error) {
			if (error instanceof HistoryLimit) return { error: `Slack is limiting reads. Try again in ${Math.ceil((error.until - Date.now()) / 1000)} seconds.` };
			console.error("Slack read failed", thread, String(error));
			return { error: "Slack couldn’t load these messages." };
		}
	}

	// A workflow's message, and what Tiny should do about it in the thread. The session's object checks that an approved
	// step asks. The work is queued like the owner's own mention, so the thread is theirs, and says what came of it on `run`,
	// the session that posts. Answers nothing if `project`
	// has no such channel here.
	async post(user: string, project: string, name: string, text: string, run: string, task?: string) {
		const current = this.installation();
		const find = () => this.account(user) && this.sql.exec<Link>("SELECT * FROM links WHERE project = ? AND (channel = ? OR name = ?)", project, name, name.replace(/^#/, "")).toArray()[0];
		const link = find();
		if (!current || !link) return;
		const token = await this.token(current);
		if (find()?.channel !== link.channel) return;
		const { channel } = link;
		const { ts } = await slack<{ ts: string }>(token, "chat.postMessage", { channel, markdown_text: escape(text), unfurl_links: false, unfurl_media: false });
		if (task && find()) {
			// The Worker has just checked that this account has access.
			this.sql.exec("UPDATE members SET suspended = 0 WHERE user = ?", user);
			const request: Request = { channel, root: ts, ts, text: task, news: text, run, choice: project };
			this.sql.exec("INSERT INTO inbox (id, user, thread, data, state, created) VALUES (?, ?, ?, ?, 'ready', ?)", `post:${channel}:${ts}`, user, `${channel}:${ts}`, JSON.stringify(request), Date.now());
			await this.ctx.storage.setAlarm(Date.now());
		}
		return { channel, ts };
	}

	// The thread's session ended a turn, so an answer may be ready or a waiting message can start.
	async wake(thread: string) {
		if (this.sql.exec("UPDATE inbox SET retry = 0 WHERE thread = ? AND state NOT IN ('done','pick')", thread).rowsWritten) await this.ctx.storage.setAlarm(Date.now());
	}

	// News of a release. The same ID edits its message.
	async release(channel: string, { id, text }: Release) {
		const current = this.installation();
		if (!current) throw new Error("Slack isn’t connected.");
		const token = await this.token(current);
		const all = () => this.kv.get<Record<string, { ts: string; text: string }>>("releases") ?? {};
		const said = all()[id];
		if (said?.text === text) return;
		const message = { channel, text, unfurl_links: false, unfurl_media: false };
		const { ts } = await slack<{ ts: string }>(token, said ? "chat.update" : "chat.postMessage", said ? { ...message, ts: said.ts } : message);
		this.kv.put("releases", Object.fromEntries(Object.entries({ ...all(), [id]: { ts, text } }).slice(-50)));
	}

	private async process(job: Job, current: Installed, account: Account, token: string) {
		const { id, thread } = job;
		const { origin } = current;
		const { user, member } = account;
		const registry = this.env.REGISTRY.getByName(user);
		const [channel, root] = thread.split(":");
		const dm = direct(channel);
		const linkedAccount = () => account.version === this.account(user)?.version;
		const active = () => linkedAccount() && this.sql.exec("SELECT 1 FROM inbox WHERE id = ? AND state <> 'done'", id).toArray().length > 0;
		const setStatus = (status: string) => slack(token, "assistant.threads.setStatus", { channel_id: channel, thread_ts: root, status }, 2000).catch(() => null);
		let clearStatus = false;
		const post = async (message: string | { markdown_text: string }, privateReply = false, blocks?: unknown[]) => {
			if (!active()) return;
			const ephemeral = privateReply && !dm;
			const response = await slack<{ ts?: string }>(token, ephemeral ? "chat.postEphemeral" : "chat.postMessage", {
				channel, user: ephemeral ? member : undefined, thread_ts: root === id ? undefined : root,
				...(typeof message === "string" ? { text: message, blocks } : message), unfurl_links: false, unfurl_media: false,
			});
			if (!ephemeral) clearStatus = false; // Slack clears it on a reply.
			return response.ts;
		};
		const complete = async (progress: string | undefined, markdown_text: string, blocks?: unknown[]) => {
			if (!active()) return;
			if (blocks) {
				// Slack loads each picture before it accepts the message. If it refuses, the text has links instead.
				const message = { channel, text: markdown_text, blocks, unfurl_links: false, unfurl_media: false };
				try {
					return void await slack(token, progress ? "chat.update" : "chat.postMessage", { ...message, ...(progress ? { ts: progress } : { thread_ts: root }) });
				} catch (error) {
					// Some channels allow no pictures.
					if (!/: (invalid_blocks|invalid_blocks_format|block_mismatch|posting_to_channel_denied)$/.test(String(error))) throw error;
					console.error("Slack refused a chart", id, String(error));
				}
			}
			if (!progress) return post({ markdown_text });
			await slack(token, "chat.update", { channel, ts: progress, markdown_text, unfurl_links: false, unfurl_media: false });
		};
		// The session is gone. A sender with their own account starts a new one, and anyone else can't.
		const handOver = (request: Request) => {
			if (!request.reply?.user || !this.account(request.reply.user)) return done();
			const { reply, ...own } = request;
			this.sql.exec("UPDATE pins SET session = NULL WHERE thread = ? AND session = ?", thread, reply.session);
			this.sql.exec("UPDATE inbox SET user = ?, data = ? WHERE id = ?", reply.user!, JSON.stringify(own), id);
		};
		const done = () => this.sql.exec("UPDATE inbox SET state = 'done', data = '' WHERE id = ?", id);
		try {
			if (job.state === "sent") {
				// Read only the Slack-requested turn. Later messages sent in the app stay private.
				const delivery: Delivery = JSON.parse(job.data);
				const { project, session, turn, progress } = delivery;
				const save = (change: Partial<Delivery>) => this.sql.exec("UPDATE inbox SET data = ? WHERE id = ? AND state = 'sent'", JSON.stringify({ ...delivery, ...change }), id);
				const link = `[Open session](${origin}/s/${session})`;
				const answer = async (text: string, blocks?: unknown[]) => {
					// Unlike an edit, a new message shows twice if it is sent again after a lost response. Look for it first.
					if (!progress && delivery.posting && await this.answered(token, current, channel, root, delivery)) return done();
					if (!progress) save({ posting: true });
					await complete(progress, text, blocks);
					done();
				};
				if (!await registry.projectSession(project, session)) return await answer("This session is no longer available.");
				// Set before asking, so a wake that comes meanwhile still counts.
				this.sql.exec("UPDATE inbox SET retry = ? WHERE id = ?", nextCheck(), id);
				const target = this.env.SESSION.getByName(session);
				// Older in-flight deliveries stored the turn directly, before sessions recorded Slack events.
				const result = turn ? await target.reply(turn) : await target.slackResult(id);
				if (!result) return await answer(`${INTERRUPTED_START} ${link}`);
				if (result.state === "running") {
					if (delivery.shown && Date.now() - delivery.shown >= STATUS_REFRESH) {
						save({ shown: Date.now() });
						await setStatus(WORKING);
					}
					return;
				}
				if (result.state === "stopped") {
					// Whoever stopped it knows, and it says nothing to the rest of the thread.
					if (progress) await slack(token, "chat.delete", { channel, ts: progress }).catch(error => console.error("Slack kept a progress note", id, String(error)));
					else await setStatus("");
					return done();
				}
				const posted: PostedChart[] = "charts" in result ? result.charts as PostedChart[] : [];
				if (posted.length) {
					// The links end with the session, so one with charts in Slack doesn't expire.
					await registry.keep(session);
					const charts = await Promise.all(posted.map(async ({ line, label, file }) => ({ line, label, url: `${origin}/c/${await chartLink(this.env.MCP_KEY, session, file)}` })));
					const { text, blocks } = withCharts(result.reply!, charts, link);
					return await answer(text, blocks);
				}
				return await answer(`${result.state === "done" ? escape(result.reply?.slice(0, 3200) || "Finished.") : "I couldn’t finish this task."}\n\n${link}`);
			}
			if (job.state === "starting") {
				await post(INTERRUPTED_START, true);
				return done();
			}
			const request: Request = JSON.parse(job.data);
			// Another person's session started in this thread while this message waited, so it goes there.
			const live = this.pin(thread);
			if (!request.reply && !request.invite && live?.session && live.user !== user && this.account(live.user)) {
				const reply = { member, session: live.session, user };
				return void this.sql.exec("UPDATE inbox SET user = ?, data = ? WHERE id = ?", live.user, JSON.stringify({ ...request, choice: undefined, reply }), id);
			}
			const all = await registry.projects();
			const projects = all.filter(p => !p.archived);
			if (!active()) return;
			// Other people's projects can use this channel too. This person has to connect one of theirs.
			const linked = this.projects(channel).filter(id => all.some(p => p.id === id));
			const setup = !dm && !linked.length;
			if (request.invite && !setup) return done();
			// Connecting a channel configures the project, so it takes an admin.
			const choices = dm ? projects : setup ? projects.filter(p => manages(p, user)) : projects.filter(p => linked.includes(p.id));
			const saved = this.pin(thread);
			// Taking over an ended thread keeps its project only for someone who is in it.
			const pin = saved?.user === user || choices.some(p => p.id === saved?.project) ? saved : undefined;
			if (request.reply && (setup || pin?.session !== request.reply.session)) return done();
			const chosen = pin?.project ?? request.choice;
			if (pin && (setup || (request.choice && request.choice !== pin.project))) {
				await post("This thread was linked to a different project. Start a new thread to choose another.", true);
				return done();
			}
			const project = chosen ? choices.find(p => p.id === chosen) : setup ? undefined : choices.length === 1 ? choices[0] : namedProject(choices, request.text);
			if (!project || (setup && !request.connect)) {
				if (chosen || !choices.length) {
					await post(setup && !chosen && projects.length ? "This channel isn’t connected to a project you’re in. Ask a project admin to connect it under Channels."
						: "That project isn’t available. Open Channels in an active project to connect it.", true);
					return done();
				}
				const text = setup ? "Which project should I connect here? Its members can see the sessions, and anyone can mention me in a thread you start to request changes on your behalf." : "Which project should I use for this thread?";
				this.sql.exec("UPDATE inbox SET state = 'pick', data = ? WHERE id = ?", JSON.stringify({ ...request, connect: setup }), id);
				await post(text, true, [{ type: "section", text: plain(text) }, { type: "actions", block_id: id, elements: [{
					type: "static_select", action_id: "tiny_project", placeholder: plain("Choose a project"),
					options: choices.slice(0, 100).map(p => ({ text: plain(p.name), value: p.id })),
				}] }]);
				return;
			}
			if (setup) {
				if (!await managedHost(this.env, user, project.id)) {
					await post(`Only an admin of ${escape(project.name)} can connect a channel to it.`, true);
					return done();
				}
				await this.setChannel(user, project.id, channel, true);
			}
			if (!active()) return;
			if (request.invite || !request.text) {
				await post(`I’m ready to help with ${escape(project.name)}. Mention @Tiny with a question or a task.`, true);
				return done();
			}
			this.sql.exec(`INSERT INTO pins (thread, project, session, user) VALUES (?, ?, NULL, ?)
				ON CONFLICT(thread) DO UPDATE SET project = excluded.project, session = NULL, user = excluded.user WHERE user <> excluded.user`, thread, project.id, user);
			let session: SessionInfo | undefined = pin?.session && pin.user === user ? await registry.projectSession(project.id, pin.session) : undefined;
			if (session?.deleteAt) session = undefined;
			if (request.reply && !session) return handOver(request);
			if (session?.running) {
				// Wait behind a private turn without ever mistaking its answer for a Slack reply.
				this.sql.exec("UPDATE inbox SET retry = ? WHERE id = ?", nextCheck(), id);
				await setStatus("is finishing the previous request…");
				return;
			}
			const model = session ? session.model ?? LEGACY_MODEL : await registry.defaultModel(user, project.id);
			const choice: Preferences = { model, effort: session?.effort ?? "high" };
			const { provider, error } = await registry.requirePlan(user, model);
			if (!provider) {
				await post(`${error} ${session ? "Open" : "You can also change your default model for the project in"} <${origin}|tiny-harness>, then ask me again.`, true);
				return done();
			}
			if (!active()) return;
			const shown = await setStatus(WORKING) ? Date.now() : undefined;
			clearStatus = !!shown;
			if (!active()) return;
			const history = await this.history(token, current, member, request);
			if (!active()) return;
			let by: Person | undefined, sender: string | undefined;
			if (request.reply) {
				const name = request.reply.user && (await this.env.REGISTRY.getByName(request.reply.user).profile())?.name;
				by = { id: request.reply.user ?? `slack:${request.reply.member}`, name: name || "Someone in Slack" };
				sender = name ? `${request.reply.member} (${JSON.stringify(name)})` : request.reply.member;
				if (!active()) return;
			}
			const slackThread = `https://app.slack.com/client/${current.id}/${channel}/thread/${channel}-${root}`;
			if (!session) {
				const connections = await registry.usableIn(user, project.id, appsOf(this.env));
				if (!active()) return;
				const created = await registry.create({ projectId: project.id, connections, ...choice }, { slackThread, title: fallbackTitle(withoutLinks(request.text)), shared: !dm });
				if (!created) return done();
				session = created.session;
				await this.env.SESSION.getByName(session.id).setOwner(user, { setup: created.setup, provider });
			}
			if (!active()) return;
			this.sql.exec("UPDATE pins SET session = ? WHERE thread = ?", session.id, thread);
			// Once dispatch begins never replay the request after eviction.
			const link = `${origin}/s/${session.id}`;
			const progress = shown ? undefined : await post(`I’m looking into it. <${link}|Follow along ↗>`);
			if (!active()) return;
			this.sql.exec("UPDATE inbox SET state = 'sent', retry = ?, data = ? WHERE id = ?", nextCheck(), JSON.stringify({ project: project.id, session: session.id, progress, asked: request.ts, shown } satisfies Delivery), id);
			const result = await this.env.SESSION.getByName(session.id).send({ text: request.text, by, slack: { team: current.id, thread, event: id, history, member: sender, news: !!request.news, run: request.run }, ...choice }, session.id);
			if (!active()) return;
			if (!result.accepted || !result.turn) {
				await complete(progress, `I couldn’t start this request. [Check the session](${link}) and try again.`);
				return done();
			}
			clearStatus = false; // It stays until the answer.
			await registry.touch(session.id, { slackThread, origin });
		} catch (error) {
			// Outside its home workspace Slack may allow just one history read per minute. Wait rather
			// than acting on “revert that” without the thread. No session has been started yet.
			if (error instanceof HistoryLimit && job.created > Date.now() - 600_000) {
				this.sql.exec("UPDATE inbox SET retry = ? WHERE id = ?", error.until, id);
				if (active() && await setStatus("is waiting for Slack to load this thread…")) clearStatus = false;
				return;
			}
			console.error("Slack request failed", id, String(error));
			const state = this.sql.exec<{ state: string }>("SELECT state FROM inbox WHERE id = ?", id).toArray()[0]?.state;
			if (state === "sent" || state === "starting" || !state) {
				this.sql.exec("UPDATE inbox SET retry = ? WHERE id = ?", Date.now() + 15_000, id);
				return;
			}
			await post("I couldn’t finish this request. Mention me again in this thread to retry.", true).catch(() => {});
			done();
		} finally {
			if (clearStatus && linkedAccount()) await setStatus("");
		}
	}

	// Whether the answer to `asked` reached the thread. Each one links to its session, and a thread answers one request at a time.
	private async answered(token: string, current: Installed, channel: string, root: string, { asked, session }: Delivery) {
		if (!asked) return false;
		const { messages } = await slack<{ messages: SlackMessage[] }>(token, "conversations.replies", { channel, ts: root, oldest: asked, limit: "100" });
		return messages.some(m => m.user === current.bot && m.ts > asked && m.text?.includes(`/s/${session}`));
	}

	private async history(token: string, current: Installed, member: string, request: Request) {
		if (request.news) return JSON.stringify([{ author: "Tiny", text: request.news }]);
		if (request.root === request.ts) return "[]";
		const { messages } = await slack<{ messages: SlackMessage[] }>(token, "conversations.replies", { channel: request.channel, ts: request.root, latest: request.ts, limit: "100" });
		const prior = messages.filter(m => m.ts < request.ts);
		const recent = prior.length > 20 ? [prior[0], ...prior.slice(-19)] : prior;
		return JSON.stringify(recent.map(m => ({
			author: m.user === member ? "owner" : m.user === current.bot ? "Tiny" : m.user,
			text: words(m), files: filesOf(m),
		})));
	}

	async alarm() {
		const current = this.installation();
		if (!current) return;
		this.sql.exec("DELETE FROM inbox WHERE (state = 'pick' AND created <= ?) OR created <= ?", Date.now() - 600_000, Date.now() - DAY);
		// Only the oldest unfinished message of a thread can run. Other threads don't wait for its work to end.
		const jobs = this.sql.exec<Job>(`SELECT * FROM inbox WHERE rowid IN (${HEADS}) AND retry <= ? ORDER BY rowid`, Date.now()).toArray();
		if (jobs.length) {
			await this.ctx.storage.setAlarm(Date.now() + 15_000);
			const token = await this.token(current);
			let unknown = false;
			await Promise.all([...new Set(jobs.map(job => job.user))].map(async user => {
				const account = this.account(user);
				if (!account) return;
				const invited = await this.env.REGISTRY.getByName(user).invited().catch(() => undefined);
				if (invited === false) return this.cancelPending(user);
				if (invited === undefined) { unknown = true; return; }
				await Promise.all(jobs.filter(job => job.user === user).map(job => this.process(job, current, account, token)));
			}));
			// Leave an inbox intact for the next alarm if its account's access cannot be checked.
			if (unknown) return;
		}
		const [next] = this.sql.exec<{ due: number }>(`SELECT min(CASE state WHEN 'done' THEN created + ? WHEN 'pick' THEN created + 600000 ELSE max(retry, ?) END) AS due
			FROM inbox WHERE state IN ('done','pick') OR rowid IN (${HEADS})`, DAY, Date.now()).toArray();
		if (next?.due) await this.ctx.storage.setAlarm(next.due);
	}
}
