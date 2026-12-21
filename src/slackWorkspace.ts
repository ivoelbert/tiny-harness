// One bot installation per Slack workspace. Channel links and thread choices live beside the grant, so a
// signed event never needs to search accounts or trust an account, project or session ID in message text.
import { DurableObject } from "cloudflare:workers";
import { appsOf } from "./catalog";
import { connectionRegistry, type Project } from "./projects";
import { LEGACY_MODEL, type Preferences } from "./providers";
import type { SessionInfo } from "./registry";
import { fallbackTitle } from "./title";
import { seal, unseal } from "./vault";

type Installation = { id: string; name: string; user: string; member: string; bot: string; origin: string };
type Installed = Installation & { sealed: string; version: string };
type Channel = { id: string; name: string; is_private?: boolean; is_archived?: boolean; is_member?: boolean; is_mpim?: boolean };
type Link = { project: string; channel: string; name: string; locked: number };
type SlackMessage = { ts: string; thread_ts?: string; text?: string; user: string; bot_id?: string; files?: { name?: string; permalink?: string }[] };
type Event = SlackMessage & { type: string; subtype?: string; channel: string; channel_type?: string; inviter?: string };
type Request = { channel: string; root: string; ts: string; text: string; invite?: boolean; choice?: string; connect?: boolean; reply?: { member: string; session: string } };
type Pin = { project: string; session?: string };
type Delivery = { project: string; session: string; progress?: string; turn?: number };
type Job = { id: string; thread: string; data: string; state: string; created: number };
const DAY = 86_400_000;
const HEADS = "SELECT min(rowid) FROM inbox WHERE state NOT IN ('done','pick') GROUP BY thread";
const direct = (channel: string) => channel.startsWith("D");
const show = (c: Channel) => ({ id: c.id, name: c.name, private: !!c.is_private });
const plain = (text: string) => ({ type: "plain_text", text, emoji: true });
const INTERRUPTED_START = "I lost contact while starting this request. Check your sessions before trying again.";
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function namedProject(projects: Project[], text: string) {
	const named = projects.filter(p => {
		const name = p.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		return new RegExp(`(?<![\\p{L}\\p{N}_])${name}(?![\\p{L}\\p{N}_])`, "iu").test(text);
	});
	return named.length === 1 ? named[0] : undefined;
}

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
	if (response.status === 429 && method === "conversations.replies") throw new HistoryLimit(Number(response.headers.get("retry-after")));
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
		this.sql.exec("CREATE TABLE IF NOT EXISTS links (project TEXT, channel TEXT, name TEXT, locked INTEGER, PRIMARY KEY(project,channel))");
		this.sql.exec("CREATE TABLE IF NOT EXISTS pins (thread TEXT PRIMARY KEY, project TEXT, session TEXT)");
		this.sql.exec("CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, thread TEXT, data TEXT, state TEXT, created INTEGER, retry INTEGER DEFAULT 0)");
	}

	private installation() { return this.kv.get<Installed>("install"); }

	private changes = 0;

	async install(info: Installation, token: string) {
		const sealed = await seal(this.env.MCP_KEY, `slack:${info.id}`, token);
		const previous = this.installation();
		if (previous && (previous.user !== info.user || previous.member !== info.member)) return false;
		// Register before persisting a grant so a concurrent deletion can always find it.
		const version = this.changes;
		if (!await this.env.REGISTRY.getByName(info.user).slackTeam(info.id, true) || version !== this.changes) return false;
		this.changes++;
		this.kv.put("install", { ...info, sealed, version: crypto.randomUUID() });
		return true;
	}

	cancelPending(user: string) {
		if (this.installation()?.user !== user) return;
		this.kv.put("suspended", user);
		this.sql.exec("UPDATE inbox SET state = 'done', data = '' WHERE state <> 'done'");
	}

	async disconnect(user: string) {
		if (this.kv.get("suspended") === user) this.kv.delete("suspended");
		const current = this.installation();
		if (current && current.user !== user) return;
		this.changes++;
		if (!current) return;
		this.kv.delete("install");
		this.sql.exec("DELETE FROM links");
		this.sql.exec("DELETE FROM pins");
		this.sql.exec("DELETE FROM inbox");
		await this.ctx.storage.deleteAlarm();
		await this.env.REGISTRY.getByName(user).slackTeam(current.id, false);
	}

	workspace(user: string, project: string) {
		const current = this.installation();
		if (!current || current.user !== user) return;
		const links = this.sql.exec<Link>("SELECT * FROM links WHERE project = ? ORDER BY name", project).toArray();
		return { id: current.id, name: current.name, channels: links.map(link => ({ id: link.channel, name: link.name, private: !!link.locked })) };
	}

	private token(current: Installed) {
		return unseal(this.env.MCP_KEY, `slack:${current.id}`, current.sealed);
	}

	async channels(user: string, cursor: string) {
		const current = this.installation();
		if (!current || current.user !== user) throw new Error("No Slack connection.");
		const token = await this.token(current);
		// A bot can be invited to private conversations the installer cannot see. List their intersection.
		const page = await slack<{ channels: Channel[] }>(token, "users.conversations", { user: current.member, types: "public_channel,private_channel", exclude_archived: "true", limit: "200", cursor });
		return { channels: page.channels.map(show), next: page.response_metadata?.next_cursor ?? "" };
	}

	async setChannel(user: string, project: string, channel: string, add: boolean) {
		const current = this.installation();
		if (!current || current.user !== user) throw new Error("No Slack connection.");
		if (!add) {
			this.sql.exec("DELETE FROM links WHERE channel = ? AND project = ?", channel, project);
			// Keep event IDs for retries. A late follow-up on a disconnected thread must not switch projects.
			this.sql.exec(`UPDATE inbox SET state = 'done', data = '' WHERE thread LIKE ? AND
				(state = 'pick' OR thread IN (SELECT thread FROM pins WHERE project = ?))`, `${channel}:%`, project);
			this.sql.exec("UPDATE pins SET session = NULL WHERE thread LIKE ? AND project = ?", `${channel}:%`, project);
			return;
		}
		const token = await this.token(current);
		const { channel: info } = await slack<{ channel: Channel }>(token, "conversations.info", { channel });
		if (!info.name || info.is_archived || info.is_mpim || (info.is_private && !info.is_member)) throw new Error("Invite Tiny first.");
		if (info.is_private) {
			let cursor = "";
			for (;;) {
				const page = await slack<{ members: string[] }>(token, "conversations.members", { channel, cursor, limit: "200" });
				if (page.members.includes(current.member)) break;
				cursor = page.response_metadata?.next_cursor ?? "";
				if (!cursor) throw new Error("Join the channel first.");
			}
		}
		if (!info.is_member) await slack(token, "conversations.join", { channel });
		if (current.version !== this.installation()?.version) throw new Error("Workspace changed.");
		this.sql.exec("INSERT OR REPLACE INTO links VALUES (?, ?, ?, ?)", project, channel, info.name, Number(!!info.is_private));
	}

	// Acknowledge Slack only once the event and its wakeup are durable. Never persist other people's chatter.
	async receive(id: string, event: Event) {
		const current = this.installation();
		if (!current) return;
		if (event.type === "app_uninstalled") return this.disconnect(current.user);
		const { channel, ts, user } = event;
		if (!channel) return;
		if (event.type === "member_left_channel" && (user === current.bot || user === current.member)) {
			this.sql.exec("DELETE FROM links WHERE channel = ?", channel);
			this.sql.exec("DELETE FROM pins WHERE thread LIKE ?", `${channel}:%`);
			this.sql.exec("UPDATE inbox SET state = 'done', data = '' WHERE thread LIKE ?", `${channel}:%`);
			return;
		}
		const invite = event.type === "member_joined_channel" && user === current.bot && event.inviter === current.member;
		if (!invite) {
			if (!user || user === current.bot || event.bot_id || (event.subtype && event.subtype !== "file_share") || !ts) return;
			if (direct(channel) ? event.type !== "message" || event.channel_type !== "im" : event.type !== "app_mention") return;
		}
		// Don't queue a new message during revocation for delivery after a
		// later reinvitation. A fresh sign-in resumes normal dispatch.
		if (this.kv.get("suspended") === current.user) {
			if (!await this.env.REGISTRY.getByName(current.user).invited() || current.version !== this.installation()?.version) return;
			this.kv.delete("suspended");
		}
		const root = invite ? id : event.thread_ts ?? ts;
		const text = (event.text ?? "").replaceAll(`<@${current.bot}>`, "").trim();
		const data: Request = { channel, root, ts, text, invite };
		if (!invite && user !== current.member) {
			if (direct(channel) || root === ts || !text) return;
			// A queued reply belongs only to the session that was linked when it arrived.
			const session = this.pin(`${channel}:${root}`)?.session;
			if (!session) return;
			data.reply = { member: user, session };
		}
		if (this.sql.exec("INSERT OR IGNORE INTO inbox (id, thread, data, state, created) VALUES (?, ?, ?, 'ready', ?)", id, `${channel}:${root}`, JSON.stringify(data), Date.now()).rowsWritten) {
			await this.ctx.storage.setAlarm(Date.now());
		}
	}

	async choose(member: string, channel: string, id: string, project: string) {
		if (this.installation()?.member !== member) return;
		const [job] = this.sql.exec<Job>("SELECT * FROM inbox WHERE id = ? AND state = 'pick'", id).toArray();
		if (!job || !job.thread.startsWith(`${channel}:`) || job.created < Date.now() - 600_000) return;
		const request: Request = JSON.parse(job.data);
		this.sql.exec("UPDATE inbox SET state = 'ready', data = ? WHERE id = ?", JSON.stringify({ ...request, choice: project }), id);
		await this.ctx.storage.setAlarm(Date.now());
	}

	private projects(channel: string) {
		return this.sql.exec<Link>("SELECT project FROM links WHERE channel = ?", channel).toArray().map(link => link.project);
	}

	private pin(thread: string) {
		return this.sql.exec<Pin>("SELECT project, session FROM pins WHERE thread = ?", thread).toArray()[0];
	}

	// An in-app report must still belong to this installation, project and exact thread.
	async report(user: string, thread: string, session: string, text: string) {
		const current = this.installation();
		const pin = this.pin(thread);
		if (!current || current.user !== user || pin?.session !== session) return false;
		const [channel, root] = thread.split(":");
		const row = await this.env.REGISTRY.getByName(user).projectSession(pin.project, session);
		if (!row || row.deleteAt) return false;
		const token = await this.token(current);
		if (current.version !== this.installation()?.version || this.pin(thread)?.session !== session) return false;
		await slack(token, "chat.postMessage", { channel, thread_ts: root, markdown_text: escape(text), unfurl_links: false, unfurl_media: false });
		return true;
	}

	private async process(job: Job, current: Installed, token: string) {
		const { id, thread } = job;
		const { user, member, origin } = current;
		const registry = this.env.REGISTRY.getByName(user);
		const [channel, root] = thread.split(":");
		const dm = direct(channel);
		const active = () => current.version === this.installation()?.version && this.sql.exec("SELECT 1 FROM inbox WHERE id = ? AND state <> 'done'", id).toArray().length > 0;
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
		const complete = async (progress: string | undefined, markdown_text: string) => {
			if (!active()) return;
			if (!progress) return post({ markdown_text });
			await slack(token, "chat.update", { channel, ts: progress, markdown_text, unfurl_links: false, unfurl_media: false });
		};
		const done = () => this.sql.exec("UPDATE inbox SET state = 'done', data = '' WHERE id = ?", id);
		try {
			if (job.state === "sent") {
				// Read only the Slack-requested turn. Later messages sent in the app stay private.
				const { project, session, turn, progress }: Delivery = JSON.parse(job.data);
				if (!await registry.projectSession(project, session)) {
					if (progress) await complete(progress, "This session is no longer available.");
					return done();
				}
				const target = this.env.SESSION.getByName(session);
				// Older in-flight deliveries stored the turn directly, before sessions recorded Slack events.
				const result = turn ? await target.reply(turn) : await target.slackResult(id);
				if (!result) {
					await complete(progress, `${INTERRUPTED_START} [Open session](${origin}/s/${session})`);
					return done();
				}
				if (result.state === "running") return;
				const text = result.state === "done" ? escape(result.reply?.slice(0, 3200) || "Finished.") : result.state === "stopped" ? "Stopped." : "I couldn’t finish this task.";
				await complete(progress, `${text}\n\n[Open session](${origin}/s/${session})`);
				return done();
			}
			if (job.state === "starting") {
				await post(INTERRUPTED_START, true);
				return done();
			}
			const request: Request = JSON.parse(job.data);
			const projects = (await registry.projects()).filter(p => !p.archived);
			if (!active()) return;
			const linked = this.projects(channel);
			const setup = !dm && !linked.length;
			if (request.invite && !setup) return done();
			const choices = dm || setup ? projects : projects.filter(p => linked.includes(p.id));
			const pin = this.pin(thread);
			if (request.reply && (setup || pin?.session !== request.reply.session)) return done();
			const chosen = pin?.project ?? request.choice;
			if (pin && (setup || (request.choice && request.choice !== pin.project))) {
				await post("This thread was linked to a different project. Start a new thread to choose another.", true);
				return done();
			}
			const project = chosen ? choices.find(p => p.id === chosen) : setup ? undefined : choices.length === 1 ? choices[0] : namedProject(choices, request.text);
			if (!project || (setup && !request.connect)) {
				if (chosen || !choices.length) {
					await post("That project isn’t available. Open Channels in an active project to connect it.", true);
					return done();
				}
				const text = setup ? "Which project should I connect here? Only you can start a session. Anyone can then mention me in that thread to request changes." : "Which project should I use for this thread?";
				this.sql.exec("UPDATE inbox SET state = 'pick', data = ? WHERE id = ?", JSON.stringify({ ...request, connect: setup }), id);
				await post(text, true, [{ type: "section", text: plain(text) }, { type: "actions", block_id: id, elements: [{
					type: "static_select", action_id: "tiny_project", placeholder: plain("Choose a project"),
					options: choices.slice(0, 100).map(p => ({ text: plain(p.name), value: p.id })),
				}] }]);
				return;
			}
			if (setup) await this.setChannel(user, project.id, channel, true);
			if (!active()) return;
			if (request.invite || !request.text) {
				await post(`I’m ready to help with ${escape(project.name)}. Mention @Tiny with a question or a task.`, true);
				return done();
			}
			this.sql.exec("INSERT OR IGNORE INTO pins VALUES (?, ?, NULL)", thread, project.id);
			let session: SessionInfo | undefined = pin?.session ? await registry.projectSession(project.id, pin.session) : undefined;
			if (session?.deleteAt) session = undefined;
			if (request.reply && !session) return done();
			if (session?.running) {
				// Wait behind a private turn without ever mistaking its answer for a Slack reply.
				this.sql.exec("UPDATE inbox SET retry = ? WHERE id = ?", Date.now() + 5000, id);
				await setStatus("is finishing the previous request…");
				return;
			}
			const model = session ? session.model ?? LEGACY_MODEL : await registry.defaultModel(user, project.id);
			const choice: Preferences = { model, effort: session?.effort ?? "high" };
			const { provider, error } = await registry.requirePlan(user, model);
			if (!provider) {
				await post(`${error} ${session ? "Open" : "You can also change the project’s default model in"} <${origin}|tiny-harness>, then ask me again.`, true);
				return done();
			}
			if (!active()) return;
			clearStatus = !!await setStatus("is looking into it…");
			if (!active()) return;
			const history = await this.history(token, current, request);
			if (!active()) return;
			const slackThread = `https://app.slack.com/client/${current.id}/${channel}/thread/${channel}-${root}`;
			if (!session) {
				const connections = await this.env.REGISTRY.getByName(connectionRegistry(user, project.id)).mcpUsable(appsOf(this.env));
				if (!active()) return;
				const created = await registry.create({ projectId: project.id, connections, ...choice }, { slackThread, title: fallbackTitle(request.text) });
				if (!created) return done();
				session = created.session;
				await this.env.SESSION.getByName(session.id).setOwner(user, { setup: created.setup, provider });
			}
			if (!active()) return;
			this.sql.exec("UPDATE pins SET session = ? WHERE thread = ?", session.id, thread);
			// Publish the link before checkout. Once dispatch begins never replay the request after eviction.
			const link = `${origin}/s/${session.id}`;
			const progress = await post(`I’m looking into it. <${link}|Follow along ↗>`);
			if (!active()) return;
			this.sql.exec("UPDATE inbox SET state = 'sent', data = ? WHERE id = ?", JSON.stringify({ project: project.id, session: session.id, progress }), id);
			const result = await this.env.SESSION.getByName(session.id).send({ text: request.text, slack: { team: current.id, thread, event: id, history, member: request.reply?.member }, ...choice }, session.id);
			if (!active()) return;
			if (!result.accepted || !result.turn) {
				await complete(progress, `I couldn’t start this request. [Check the session](${link}) and try again.`);
				return done();
			}
			await registry.touch(session.id, undefined, slackThread);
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
			if (clearStatus && current.version === this.installation()?.version) await setStatus("");
		}
	}

	private async history(token: string, current: Installed, request: Request) {
		if (request.root === request.ts) return "[]";
		const { messages } = await slack<{ messages: SlackMessage[] }>(token, "conversations.replies", { channel: request.channel, ts: request.root, latest: request.ts, limit: "100" });
		const prior = messages.filter(m => m.ts < request.ts);
		const recent = prior.length > 20 ? [prior[0], ...prior.slice(-19)] : prior;
		return JSON.stringify(recent.map(m => ({
			author: m.user === current.member ? "owner" : m.user === current.bot ? "Tiny" : m.user,
			text: m.text?.slice(0, 2000), files: m.files?.slice(0, 5).map(f => ({ name: f.name, link: f.permalink })),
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
			// Leave the inbox intact for the next alarm if access cannot be checked.
			const invited = await this.env.REGISTRY.getByName(current.user).invited().catch(() => undefined);
			if (invited === undefined) return;
			if (!invited) return this.cancelPending(current.user);
			const token = await this.token(current);
			await Promise.all(jobs.map(job => this.process(job, current, token)));
		}
		const [next] = this.sql.exec<{ due: number }>(`SELECT min(CASE state WHEN 'done' THEN created + ? WHEN 'pick' THEN created + 600000 WHEN 'sent' THEN max(retry, ?) ELSE max(retry, ?) END) AS due
			FROM inbox WHERE state IN ('done','pick') OR rowid IN (${HEADS})`, DAY, Date.now() + 5000, Date.now()).toArray();
		if (next?.due) await this.ctx.storage.setAlarm(next.due);
	}
}
