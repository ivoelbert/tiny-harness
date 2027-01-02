// The Worker: signs people in with Google or GitHub, and routes API requests to the account's registry and its
// session Durable Objects. Files in public/ are served before this code runs, and they hold no secrets.
import type { DeletionRequest, InvitationChange } from "./accounts";
import { artifactApi, publicArtifact } from "./artifacts";
import { billingConfig } from "./billing";
import { spendingRefusal } from "./spending";
import { appsOf } from "./catalog";
import { chartPage, openChartLink } from "./chart";
import { repositories } from "./checkout";
import { dictate } from "./dictation";
import { privateHome } from "./runner";
import { macToken } from "./mac";
import { readNamespaceUsage } from "./namespaceUsage";
import { validName, validateServer } from "./mcp";
import { CLIENT_DOCUMENT_PATH, clientDocument, serverOfState } from "./oauth";
import { connectionRegistry, parseProject, parseSession, prebuilt, serverNames, validBranch, validRole, withoutScripts, type Project } from "./projects";
import { PROVIDERS as MODEL_PROVIDERS, LEGACY_MODEL, enabled, modelChoices, planFor, plansFor, preferences, sessionPreferences, type Preferences } from "./providers";
import { addressOf, receive, secretOf } from "./listen";
import { happening, parseSchedule, timed, validTimezone } from "./schedules";
import { secretChange } from "./secrets";
import { acceptInvitation, accessTo, invitationsFor, managedHost, openInvitation, sharedCalendar, sharedRuns, sharedSchedules, sharedSessions, sharedWorkflows, waitingInvites, type Access, type Person } from "./sharing";
import { projectBase, projectTools, type Message, type Session } from "./session";
import { checkPush, pushKey } from "./push";
import { releaseNews } from "./releases";
import { slackApi, slackNative, slackWebhook } from "./slack";
import {
	PROVIDERS,
	appsFor,
	avatarAllowed,
	beginSignIn,
	clearFlowCookie,
	clearSessionCookie,
	finishSignIn,
	isProvider,
	NATIVE_CALLBACK,
	nativeChallenge,
	nativeGrant,
	parseSessionToken,
	redeemGrant,
	safeNext,
	sameText,
	sessionCookie,
	sessionOf,
	type Refusal,
} from "./signin";
import { cleanUp, cleanupConfig } from "./snapshots";
import { TITLE_LENGTH, nameFor } from "./title";
import { moved, sessionOfName, WEB_VIEW, webPath, webName, webRequest, webView } from "./webPreview";

export { Spending } from "./spending";
export { Accounts } from "./accounts";
export { Artifact } from "./artifacts";
export { GitEgress } from "./checkout";
export { ArtifactsEgress, GitHubEgress, MacEgress, McpEgress, SchedulesEgress, SecretsEgress, ThreadsEgress, ToolsEgress, WebEgress } from "./egress";
export { Claude, Codex, Gemini, WorkspaceEgress } from "./runner";
export { Registry } from "./registry";
export { Session } from "./session";
export { Slack } from "./slackWorkspace";

const MAX_MESSAGE_CHARS = 1_000_000;

const json = (value: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(value, { status, headers: { "cache-control": "no-store", ...headers } });

const accessUnavailable = () => json({ error: "Couldn’t check account access. Try again." }, 503);

const redirect = (location: string, cookies: string[] = []) => {
	const headers = new Headers({ location, "cache-control": "no-store", "referrer-policy": "no-referrer" });
	for (const cookie of cookies) headers.append("set-cookie", cookie);
	return new Response(null, { status: 302, headers });
};

// The account of the browser that sent the request, from its session cookie.
async function signedInUser(request: Request, env: Env): Promise<string | undefined> {
	const session = sessionOf(request);
	if (!session) return undefined;
	return (await env.REGISTRY.getByName(session.user).authenticate(session.secret)) ? session.user : undefined;
}

// A request that changes something must come from this site's own page. The cookie is SameSite=Lax, which already
// keeps other sites' forms from sending it; this also refuses a request whose Origin says it came from elsewhere.
const sameOrigin = (request: Request, url: URL) => {
	const origin = request.headers.get("origin");
	return origin === null || origin === url.origin;
};

// The clients resize and flatten clipboard images to JPEG before sending them. Never pass a
// client-supplied URL, path or content type to a CLI.
function jpeg(value: unknown, limit: number): value is string {
	return typeof value === "string" && value.length <= limit && value.length % 4 === 0
		&& /^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(value) && atob(value.slice(-8)).endsWith("\xff\xd9");
}

const uuid = (id: unknown): id is string => typeof id === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id);

function parseContent(body: unknown): Pick<Message, "text" | "images"> | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const { text, images } = body as Record<string, unknown>;
	if (images !== undefined && (!Array.isArray(images) || images.length > 4 || images.some(image => !jpeg(image?.data, 1_000_000) || !jpeg(image?.preview, 24_000)))) return undefined;
	if (typeof text !== "string" || (!text.trim() && !images?.length) || text.length > MAX_MESSAGE_CHARS) return undefined;
	return { text, ...(images?.length && { images: images.map(({ data, preview }) => ({ data, preview })) }) };
}

function parseMessage(body: unknown, defaults: Partial<Preferences>): Message | undefined {
	const content = parseContent(body);
	if (!content) return undefined;
	const { model = defaults.model ?? LEGACY_MODEL, effort = defaults.effort ?? "high", branch, timezone, followupId } = body as Record<string, unknown>;
	if (branch !== undefined && !validBranch(branch)) return undefined;
	const choice = { model, effort };
	if (!sessionPreferences(choice, defaults.model)) return undefined;
	const message: Message = { ...content, ...choice, branch, timezone: validTimezone(timezone) ? timezone : undefined };
	if (followupId !== undefined) {
		if (!uuid(followupId)) return undefined;
		message.followupId = followupId;
	}
	return message;
}

// A message can name people in the session's project, or invited to it, with `mentions`. With `chat` it is for them
// alone. The agent does not run, so it needs no plan, model or machine. `owner` is the account that has the session.
type Named = { to?: Person[]; chat: boolean; tell: () => Promise<void> };
async function namedIn(env: Env, owner: string, id: string, from: string, body: unknown): Promise<Named | Response> {
	const { mentions, chat = false } = (body ?? {}) as Record<string, unknown>;
	const wrong = json({ error: "Choose who to send this to." }, 400);
	if (typeof chat !== "boolean") return wrong;
	if (mentions === undefined || (Array.isArray(mentions) && !mentions.length)) return chat ? wrong : { chat, tell: async () => {} };
	if (!Array.isArray(mentions) || mentions.length > 50 || mentions.some(person => typeof person !== "string")) return wrong;
	const theirs = env.REGISTRY.getByName(owner);
	const found = await theirs.named(owner, id, from, mentions);
	if ("error" in found) return json(found, 409);
	return { to: found.people, chat, tell: async () => theirs.mention(owner, id, found.people, (await env.REGISTRY.getByName(from).profile())?.name ?? "Someone in your project") };
}

// “@Ana does this look right?” is called “Does this look right?”.
function withoutGreeting(text: string, to: Person[]) {
	const names = to.flatMap(({ name }) => [name, name.split(/\s+/)[0], name.split("@")[0]]).map(name => `@${name}`.toLowerCase()).sort((a, b) => b.length - a.length);
	let rest = text.trim();
	for (let name; (name = names.find(name => rest.toLowerCase().startsWith(name)));) rest = rest.slice(name.length).replace(/^[\s,:]+/, "");
	return rest ? rest[0].toUpperCase() + rest.slice(1) : text;
}

async function sendChat(env: Env, ctx: ExecutionContext, owner: string, id: string, by: Person | undefined, { to, tell }: Named, body: unknown): Promise<Response> {
	const content = parseContent(body);
	const { followupId } = (body ?? {}) as Record<string, unknown>;
	if (!content || !uuid(followupId)) return json({ error: "Send text or images." }, 400);
	const session = env.SESSION.getByName(id), theirs = env.REGISTRY.getByName(owner);
	const result = await session.chat({ id: followupId, by, to: to!, text: content.text, previews: content.images?.map(image => image.preview) });
	if (result.accepted) {
		await tell();
		if (await theirs.touch(id)) {
			ctx.waitUntil((async () => {
				const { model = LEGACY_MODEL } = await theirs.preferencesFor(id) ?? {};
				const title = await nameFor(session, model, content.text, { wake: true, fallback: withoutGreeting(content.text, to!) });
				if (await theirs.setTitle(id, title)) await session.announceTitle(title);
			})());
		}
	}
	return json(result, 202);
}

async function prepareProjects(env: Env, user: string, projects: Project[], maintenance = false) {
	let active = projects.filter((p) => prebuilt(p) && !p.archived);
	// A clone that needs the person's GitHub waits for it. Failing first would hold back the one that works.
	if (!maintenance && active.some((p) => p.accountCheckout) && !await env.REGISTRY.getByName(user).signedInTo("github")) active = active.filter((p) => !p.accountCheckout);
	return Promise.all(active.map((project) => projectBase(env, user, project, { maintenance })));
}

async function cleanUpSnapshots(env: Env) {
	const accounts = env.ACCOUNTS.getByName("main");
	const report = await cleanUp(cleanupConfig(env), async () => {
		const users = await accounts.users();
		const lists = await Promise.all(users.map(async (user) => {
			const registry = env.REGISTRY.getByName(user);
			const [sessions, projects] = await Promise.all([registry.list(), registry.projects()]);
			const current = await Promise.all(sessions.map((session) => env.SESSION.getByName(session.id).savedDisks()));
			// A change to the enabled plans or invitations must not make an account's home disposable.
			const homes = await Promise.all(MODEL_PROVIDERS.map(({ id }) => privateHome(env, id).getByName(user).savedDisk()));
			const bases = await prepareProjects(env, user, projects, true);
			return [...current.flat(), ...homes.filter(id => id !== undefined), ...bases.filter(id => id !== undefined)];
		}));
		return lists.flat();
	});
	console.log("snapshot cleanup", JSON.stringify(report));
	await accounts.recordCleanup(report);
}

// Browser sign-in: /auth/providers, /auth/<provider>, /auth/<provider>/callback, /auth/signout, /auth/avatar.
async function handleAuth(request: Request, env: Env, url: URL, step: string | undefined, sub: string | undefined): Promise<Response> {
	const apps = appsFor(env);
	const key = env.MCP_KEY;
	if (step === "providers" && !sub) {
		return json({ providers: (Object.keys(PROVIDERS) as (keyof typeof PROVIDERS)[]).filter((provider) => apps[provider]).map((provider) => ({ id: provider, title: PROVIDERS[provider].title })) });
	}
	// What an invitation's link says before its reader signs in. The ID is the only way to ask.
	if (step === "invitation" && sub && request.method === "GET") {
		const invitation = await openInvitation(env, sub).catch(() => null);
		if (invitation === null) return accessUnavailable();
		return invitation ? json(invitation) : json({ error: "This invitation has ended. Ask for a new one." }, 404);
	}
	if (step === "signout" && !sub && request.method === "POST") {
		if (!sameOrigin(request, url)) return json({ error: "Forbidden" }, 403);
		const session = sessionOf(request);
		if (session) await env.REGISTRY.getByName(session.user).signOut(session.secret);
		return json({ signedOut: true }, 200, { "set-cookie": clearSessionCookie() });
	}
	// The account's picture, fetched here because the page loads nothing from other sites.
	if (step === "avatar" && !sub) {
		const user = await signedInUser(request, env).catch(() => null);
		if (user === null) return accessUnavailable();
		const avatar = user && (await env.REGISTRY.getByName(user).profile())?.avatar;
		if (!avatar || !avatarAllowed(avatar)) return new Response(null, { status: 404 });
		const response = await fetch(avatar, { redirect: "manual", cf: { cacheTtl: 86_400 } }).catch(() => undefined);
		const type = response?.headers.get("content-type") ?? "";
		if (!response?.ok || !/^image\/(png|jpeg|gif|webp)$/.test(type)) return new Response(null, { status: 404 });
		// The page names the picture it wants, so a browser may keep that one. The bare address, which the apps use,
		// answers for whoever is signed in, so nothing may keep it for the next person.
		return new Response(response.body, { headers: { "content-type": type, "cache-control": url.searchParams.get("of") === avatar ? "private, max-age=86400" : "no-store" } });
	}
	// The Mac app trades the grant its sign-in ended with, and the verifier only it holds, for that sign-in.
	if (step === "native" && sub === "token" && request.method === "POST") {
		const { grant, verifier } = ((await request.json().catch(() => null)) ?? {}) as { grant?: unknown; verifier?: unknown };
		const token = typeof grant === "string" && typeof verifier === "string" ? await redeemGrant(key, grant, verifier) : undefined;
		const session = token && parseSessionToken(token);
		const active = session && await env.REGISTRY.getByName(session.user).authenticate(session.secret).catch(() => null);
		if (active === null) return accessUnavailable();
		if (!active) return json({ error: "This sign-in has ended. Sign in again." }, 400);
		return json({ token });
	}
	if (!isProvider(step) || request.method !== "GET") return new Response("Not found\n", { status: 404 });
	const provider = step;
	const app = apps[provider];
	if (!app) return redirect(`/signin?error=unavailable`);
	if (!sub) {
		const started = await beginSignIn(provider, app, url.origin, url.searchParams.get("next") ?? "/", key);
		return redirect(started.url, [started.cookie]);
	}
	if (sub !== "callback") return new Response("Not found\n", { status: 404 });
	const finished = await finishSignIn(provider, app, request, key);
	// A sign-in the Mac app started ends at the app, with its refusal or its grant, instead of at the page.
	const back = (refused: Refusal, next: string) => nativeChallenge(next) ? redirect(`${NATIVE_CALLBACK}?error=${refused}`, [clearFlowCookie()]) : redirect(`/signin?${new URLSearchParams({ error: refused, ...(next !== "/" ? { next } : {}) })}`, [clearFlowCookie()]);
	if ("refused" in finished) return back(finished.refused, finished.next);
	let account, secret;
	try {
		account = await env.ACCOUNTS.getByName("main").signIn(finished.identity);
		if ("refused" in account) return back(account.refused, finished.next);
		secret = await env.REGISTRY.getByName(account.user).signedIn(finished.identity, account.user, account.generation);
		if (!secret) return back("not-invited", finished.next);
	} catch {
		return back("failed", finished.next);
	}
	const challenge = nativeChallenge(finished.next);
	if (challenge) return redirect(`${NATIVE_CALLBACK}?${new URLSearchParams({ grant: await nativeGrant(key, `${account.user}.${secret}`, challenge) })}`, [clearFlowCookie()]);
	return redirect(safeNext(finished.next), [clearFlowCookie(), sessionCookie(account.user, secret)]);
}

// An allowlist secret update has no webhook. Check dormant accounts on the existing cron
// and let the operator apply the new list immediately, without waiting for client traffic.
async function reconcileAccess(env: Env) {
	const users = await env.ACCOUNTS.getByName("main").users();
	await Promise.all(users.map(user => env.ACCOUNTS.getByName("main").reconcile(user)));
}

// The operator can inspect sessions and retry outstanding account cleanup.
// Answer only to OPERATOR_KEY, a Worker secret, and to anyone else as if this API did not exist.
async function handleOps(request: Request, env: Env, url: URL, collection?: string, id?: string, action?: string, extra?: string): Promise<Response> {
	const key = (env as { OPERATOR_KEY?: string }).OPERATOR_KEY;
	const given = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
	if (!key || !sameText(given, key)) return new Response("Not found\n", { status: 404 });
	console.log(JSON.stringify({ ops: request.method, path: url.pathname }));
	const method = request.method;
	if (url.pathname === "/ops/snapshot-cleanup" && method === "GET") {
		const last = await env.ACCOUNTS.getByName("main").lastCleanup();
		const status = !cleanupConfig(env) ? "disabled"
			: !last || last.status === "disabled" || Date.now() - last.startedAt > 60 * 60_000 ? "stale"
			: last.status;
		return json({ status, last: last ?? null });
	}
	if (method === "POST" && (url.pathname === "/ops/accounts/preview" || url.pathname === "/ops/accounts/delete")) {
		const body = await request.json<DeletionRequest>().catch(() => null);
		try {
			const result = await env.ACCOUNTS.getByName("main").accountDeletion(body, id === "delete");
			return json(result, result.status);
		} catch {
			return json({ error: "Couldn’t confirm completion. Preview again and retry only the same account ID." }, 503);
		}
	}
	if (url.pathname === "/ops/access/owner" && method === "POST") {
		const body = await request.json<{ email?: string }>().catch(() => null);
		const result = body?.email && await env.ACCOUNTS.getByName("main").setOwner(body.email);
		if (result === "deleting") return json({ error: "This account is being deleted." }, 409);
		if (result === "pending") return json({ error: "Finish cleanup through /ops/access before restoring this owner." }, 409);
		if (!result) return json({ error: "Enter one verified email address." }, 400);
		return json({ configured: true });
	}
	if (url.pathname === "/ops/access" && method === "POST") {
		try {
			await reconcileAccess(env);
			return json({ checked: true });
		} catch {
			return accessUnavailable();
		}
	}
	if (url.pathname === "/ops/push" && method === "GET") {
		try {
			return json(await checkPush(await env.ACCOUNTS.getByName("main").pushToken()));
		} catch (error) {
			return json({ status: "unreadable", error: String(error) });
		}
	}
	if (url.pathname === "/ops/codex" && method === "POST") {
		try {
			return json(await env.SESSION.get(env.SESSION.newUniqueId()).checkCodex());
		} catch (error) {
			return json({ error: error instanceof Error ? error.message : String(error) }, 502);
		}
	}
	if (collection !== "sessions" || extra) return json({ error: "Not found" }, 404);

	// Every account's sessions, the most recently used first.
	if (!id && method === "GET") {
		const users = await env.ACCOUNTS.getByName("main").users();
		const lists = await Promise.all(
			users.map(async (user) => {
				const registry = env.REGISTRY.getByName(user);
				const [profile, sessions] = await Promise.all([registry.profile(), registry.list()]);
				return sessions.map((session) => ({ ...session, account: { id: user, email: profile?.email ?? null } }));
			}),
		);
		return json(lists.flat().sort((a, b) => b.updatedAt - a.updatedAt));
	}
	if (!id) return json({ error: "Not found" }, 404);
	const session = env.SESSION.getByName(id);
	const state = await session.diagnosis();
	if (!state.owner) return json({ error: "No such session." }, 404);

	if (!action && method === "GET") {
		const registry = env.REGISTRY.getByName(state.owner);
		const [profile, sessions, plans] = await Promise.all([registry.profile(), registry.list(), registry.planStates(state.owner)]);
		return json({ id, ...sessions.find((entry) => entry.id === id), account: { id: state.owner, ...profile, ...plans }, ...state });
	}
	// The stored log, as the page replays it: GET .../events?after=<seq>&limit=<n>.
	if (action === "events" && method === "GET") {
		const after = Number(url.searchParams.get("after")) || 0;
		const limit = Math.min(1000, Number(url.searchParams.get("limit")) || 200);
		return json(await session.events(after, limit));
	}
	// A command in the session's machine: POST .../shell with {"command", "timeoutMs"}.
	if (action === "shell" && method === "POST") {
		const { command, timeoutMs } = ((await request.json().catch(() => null)) ?? {}) as { command?: unknown; timeoutMs?: unknown };
		if (typeof command !== "string" || command === "") return json({ error: "Send JSON with command, and optionally timeoutMs." }, 400);
		const limit = Math.min(600_000, typeof timeoutMs === "number" && timeoutMs > 0 ? timeoutMs : 60_000);
		try {
			const { exitCode, text } = await session.shell(command, limit);
			const MAX = 2_000_000;
			return json({ exitCode, output: text.slice(-MAX), truncated: text.length > MAX });
		} catch (error) {
			return json({ error: error instanceof Error ? error.message : String(error) }, 502);
		}
	}
	return json({ error: "Not found" }, 404);
}

// A file of a reply, or the page that explores a chart's data.
async function replyFile(request: Request, env: Env, session: DurableObjectStub<Session>, id: string) {
	const { searchParams } = new URL(request.url);
	if (searchParams.has("chart")) {
		const chart = await session.chart(id);
		return chart ? chartPage(env, chart) : new Response(null, { status: 404 });
	}
	return session.attachment(id, request.headers.get("Range"), searchParams.has("preview"), searchParams.has("download"));
}

// Public: a chart Tiny posted to Slack, as a page or as the picture Slack shows. Only the harness can sign a link.
async function postedChart(env: Env, url: URL, name: string) {
	const [, link, picture] = /^([\w-]{64})(\.png)?$/.exec(name) ?? [];
	const ids = link && await openChartLink(env.MCP_KEY, link);
	const session = ids && env.SESSION.getByName(ids.session);
	const chart = session && await session.chart(ids.file);
	if (!chart) return new Response("This chart is no longer available.\n", { status: 404, headers: { "cache-control": "no-store" } });
	if (!picture) return chartPage(env, chart, { picture: `${url.origin}/c/${link}.png`, frame: "'none'" });
	const saved = await session.attachment(ids.file, null, false, false);
	const headers = new Headers(saved.headers);
	headers.set("cache-control", "public, max-age=3600");
	headers.set("cross-origin-resource-policy", "cross-origin");
	headers.set("x-robots-tag", "noindex");
	return new Response(saved.body, { status: saved.status, headers });
}

// What someone else in the project can do with a shared session. It runs on its owner's plan and connections,
// so they read, write, stop and fork, and nothing else.
// What someone answers a workflow's question, or that a run which failed should go on.
async function workflowAnswer(session: DurableObjectStub<Session>, body: unknown, by?: Person): Promise<Response> {
	const { request, pick, note, resume } = (body ?? {}) as Record<string, unknown>;
	if (resume !== true && (typeof request !== "string" || typeof pick !== "string" || (note !== undefined && (typeof note !== "string" || note.length > 4000)))) return json({ error: "Choose one of the answers." }, 400);
	const result = resume === true ? await session.continueFlow() : await session.answerFlow(request as string, pick as string, (note as string | undefined)?.trim() || undefined, by);
	return json(result, "error" in result ? 409 : 200);
}

async function sharedSession(request: Request, env: Env, ctx: ExecutionContext, user: string, id: string, access: Extract<Access, { role: "member" }>, action?: string, extra?: string): Promise<Response> {
	const url = new URL(request.url), { method } = request, { owner } = access;
	const session = env.SESSION.getByName(id);
	const [mine, theirs] = [env.REGISTRY.getByName(user), env.REGISTRY.getByName(owner.id)];
	if (!action && method === "GET") return json(await session.view());
	if (action === "stream" && method === "GET") {
		const headers = new Headers(request.headers);
		headers.set("x-guest", JSON.stringify({ user, session: id }));
		return session.fetch(new Request(request, { headers }));
	}
	if (action === "files" && extra && method === "GET") return replyFile(request, env, session, extra);
	if (action === "stop" && method === "POST") return json(await session.stop());
	if (action === "fork" && method === "POST") {
		const { turn, model, effort } = (await request.json().catch(() => null) ?? {}) as { turn?: number; model?: string; effort?: string };
		if (!turn || !Number.isSafeInteger(turn) || turn < 1) return json({ error: "Choose a completed reply." }, 400);
		const choice = { model: model ?? await mine.defaultModel(user, access.projectId), effort: effort ?? "high" };
		if (!preferences(choice, plansFor(env, user))) return json({ error: "Choose an available model." }, 400);
		const [source] = await sharedSessions(env, user, { id });
		if (!source) return json({ error: "No such session" }, 404);
		return paid(async () => {
			const fork = await mine.forkShared(user, source, turn, choice);
			if (!fork) return json({ error: "Couldn’t restore the conversation and files for this reply." }, 409);
			return json(fork, "error" in fork ? 409 : 201);
		});
	}
	if (action === "messages" && method === "POST") {
		const defaults = await theirs.preferencesFor(id);
		const body = await request.json().catch(() => null) as object | null;
		const name = (await mine.profile())?.name ?? "A project member";
		const named = await namedIn(env, owner.id, id, user, body);
		if (named instanceof Response) return named;
		if (named.chat) return sendChat(env, ctx, owner.id, id, { id: user, name }, named, body);
		const plan = planFor(defaults?.model ?? LEGACY_MODEL, plansFor(env, owner.id));
		if (!defaults || defaults.archived || !plan) return json({ error: `${owner.name} needs to choose an available model. Fork a reply to continue on your own plan.` }, 409);
		// The owner's choice of model stands, whatever this person's app shows.
		const message = parseMessage({ ...body, model: defaults.model ?? LEGACY_MODEL, effort: defaults.effort ?? "high" }, defaults);
		if (!message || (message.images && !plan.images)) return json({ error: "Send text or images." }, 400);
		if ((await theirs.requirePlan(owner.id, message.model)).error) {
			return json({ error: `${owner.name}’s ${plan.name} plan is disconnected. Fork a reply to continue on your own plan.`, code: "owner-plan" }, 409);
		}
		const { timezone: _timezone, branch: _branch, ...sent } = message;
		const result = await session.send({ ...sent, by: { id: user, name }, to: named.to }, id);
		if (result.accepted) await named.tell();
		if (result.accepted && await theirs.touch(id, { origin: url.origin })) {
			ctx.waitUntil((async () => {
				const title = await nameFor(session, message.model, message.text);
				if (await theirs.setTitle(id, title)) await session.announceTitle(title);
			})());
		}
		return json(result, 202);
	}
	// They could tell the agent the same in a message, so they can answer the workflow too.
	if (action === "workflow" && method === "POST") {
		if ((await theirs.preferencesFor(id))?.archived) return json({ error: "Restore the session first." }, 409);
		const name = (await mine.profile())?.name ?? "A project member";
		return paid(async () => workflowAnswer(session, await request.json().catch(() => null), { id: user, name }));
	}
	return json({ error: `Only ${owner.name} can do that. Fork the session to work on your own copy.` }, 403);
}

// An app in a tab of its own asks here who has it open, and only its owner goes back to it.
async function webReturn(request: Request, env: Env, url: URL, app: string) {
	const user = await signedInUser(request, env).catch(() => null);
	if (user === null) return accessUnavailable();
	if (!user) return redirect("/signin?next=" + encodeURIComponent(url.pathname + url.search));
	const id = sessionOfName(app);
	let link;
	try { link = id && await env.SESSION.get(env.SESSION.idFromString(id)).webReturn(user, url.origin, app, webPath(url.searchParams)); } catch {}
	return link ? moved(link) : new Response("This preview has ended. Open the app from its session.\n", { status: 404, headers: { "cache-control": "no-store" } });
}

// Spend refusals from private runner setup and forks can cross a Durable Object boundary.
async function paid(action: () => Promise<Response>) {
	try {
		return await action();
	} catch (error) {
		if (spendingRefusal(error)) return json({ error: error.message }, 409);
		throw error;
	}
}

export default {
	async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
		ctx.waitUntil(reconcileAccess(env));
		ctx.waitUntil(env.ACCOUNTS.getByName("main").retireClaudeLogins());
		ctx.waitUntil(cleanUpSnapshots(env));
	},

	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		// First of all, before any page, file or route of the harness: a name on the preview domain is a session's app.
		const app = webName(env, url);
		if (app !== undefined) return webRequest(request, env, url, app);
		const [root, collection, id, action, extra] = url.pathname.split("/").filter(Boolean);
		// Apple verifies the apps before handing them session links. Leave sign-in and every other path on the web.
		if (url.pathname === "/.well-known/apple-app-site-association" && (request.method === "GET" || request.method === "HEAD")) {
			return Response.json({ applinks: { details: [{
				appIDs: ["MHPUSV6BZN.dev.tinyharness.mac", "MHPUSV6BZN.dev.tinyharness.ios"],
				components: [{ "#": "no_universal_links", exclude: true }, { "/": "/s/?*" }],
			}] } }, { headers: { "cache-control": "public, max-age=3600" } });
		}
		// Public: how the harness describes itself to OAuth providers that take a URL as the client ID.
		if (url.pathname === CLIENT_DOCUMENT_PATH && request.method === "GET") {
			return Response.json(clientDocument(url.origin), { headers: { "cache-control": "public, max-age=3600" } });
		}
		if (root === "auth") return handleAuth(request, env, url, collection, id);
		if (root === "ops") return handleOps(request, env, url, collection, id, action, extra);
		if (url.pathname === "/releases" && request.method === "POST") return releaseNews(request, env, url.origin);
		if (url.pathname === "/slack/events" && request.method === "POST") return slackWebhook(request, env);
		// A cloud Mac that shows an app. The session it names checks the key that Mac was given.
		if (root === "preview" && collection && !id) {
			if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("Not found\n", { status: 404 });
			let session: DurableObjectId;
			try { session = env.SESSION.idFromString(collection); } catch { return new Response("Not found\n", { status: 404 }); }
			const headers = { Upgrade: "websocket", authorization: request.headers.get("authorization") ?? "" };
			return env.SESSION.get(session).fetch(new Request("https://session/preview", { headers }));
		}
		if (root === "hooks" && collection && !id && ["GET", "HEAD", "POST"].includes(request.method)) return receive(request, env, collection);
		if (root === "c" && collection && !id && request.method === "GET") return postedChart(env, url, collection);
		if (root === "pub" && collection && !id && request.method === "GET") return publicArtifact(env, url, collection);
		// The addresses of a session, an artifact, a project and the calendar, and the sign-in page, are the page itself;
		// the page decides what to show.
		const page = ((root === "s" || root === "a" || root === "p" || root === "join") && collection && !id) || ((root === "projects" || root === "schedules" || root === "workflows" || root === "artifacts") && !id) || (root === "signin" && !collection);
		if (page && (request.method === "GET" || request.method === "HEAD")) {
			return env.ASSETS.fetch(new Request(new URL("/", url), request));
		}
		// The page around a web preview. It holds nothing of anyone's: what it shows it asks for below, signed in.
		if (url.pathname === WEB_VIEW && request.method === "GET") return webView(env, url);
		if (root === "web-preview" && collection && !id && request.method === "GET") return webReturn(request, env, url, collection);
		if (root !== "api") {
			// The files of the page. They come last here because wrangler.jsonc has every request pass this Worker.
			const file = request.method === "GET" || request.method === "HEAD" ? await env.ASSETS.fetch(request as Request<unknown, any>) : undefined;
			return file && file.status !== 404 ? file : new Response("Not found\n", { status: 404 });
		}
		const native = slackNative(url);
		if (native) return native;
		const user = await signedInUser(request, env).catch(() => null);
		if (user === null) return accessUnavailable();
		if (!user && request.method === "GET" && /^\/api\/claude\/terminal\/[a-f0-9-]{36}\/$/.test(url.pathname)) {
			return redirect("/signin?next=" + encodeURIComponent(url.pathname));
		}
		if (!user) return json({ error: "Sign in to continue." }, 401);
		if (request.method !== "GET" && !sameOrigin(request, url)) return json({ error: "Forbidden" }, 403);
		if (collection === "slack" && !action) return slackApi(request, url, env, user, id);
		const scope = collection === "mcp" || collection === "oauth" ? url.searchParams.get("project") : null;
		if (scope !== null && !(await env.REGISTRY.getByName(user).projects()).some((project) => project.id === scope)) {
			return json({ error: "No such project." }, 404);
		}
		// GitHub is the person's one connection, so signing in to it always happens in their account.
		const github = scope !== null && ((collection === "mcp" && id === "github") || (collection === "oauth" && id === "finish"));
		const account = env.REGISTRY.getByName(user);
		const registry = env.REGISTRY.getByName(connectionRegistry(user, scope ?? undefined));
		const plans = plansFor(env, user);
		const method = request.method;
		if (collection === "dictation" && !id && method === "POST") {
			const { status, ...result } = await dictate(request, env, user);
			return json(result, status);
		}
		if (collection === "repositories" && !id && method === "GET") {
			const page = Number(url.searchParams.get("page") ?? "1");
			const search = url.searchParams.get("q")?.trim() ?? "";
			if (!Number.isSafeInteger(page) || page < 1 || search.length > 140) return json({ error: "Check the search and page number." }, 400);
			const result = await repositories(env, user, page, search);
			return json(result, "error" in result ? 502 : 200);
		}

		if (collection === "invitations" && !id && (method === "GET" || method === "POST")) {
			const directory = env.ACCOUNTS.getByName("main");
			try {
				const result = method === "GET" ? await directory.invitationList(user)
					: await directory.changeInvitation(user, await request.json<InvitationChange>().catch(() => null));
				return json(result, result.status);
			} catch {
				return accessUnavailable();
			}
		}

		// Each enabled plan reports only the signed-in account’s connection.
		if (collection === "me" && !id && method === "GET") {
			// An invitation that can't be read now shows the next time the page asks.
			const [profile, states, invitations] = await Promise.all([registry.profile(), registry.planStates(user), invitationsFor(env, user).catch(() => [])]);
			let admin: boolean;
			try { admin = await env.ACCOUNTS.getByName("main").isAdmin(user); }
			catch { return accessUnavailable(); }
			return json({
				id: user, profile: profile ?? null, providers: plans, ...states, mac: macToken(env) ? true : undefined, push: pushKey(env) ? true : undefined,
				admin, billing: admin && !!billingConfig(env), invitations,
			});
		}

		// Where Apple reaches the iPhone that asks. It is kept with its sign-in and goes when that does.
		if (collection === "devices" && !id && method === "PUT") {
			const { token } = await request.json<{ token?: unknown }>().catch(() => null) ?? {};
			if (typeof token !== "string" || !/^[0-9a-f]{64,200}$/.test(token)) return json({ error: "Send the iPhone’s device token." }, 400);
			await registry.addDevice(sessionOf(request)!.secret, token);
			return json({ added: true });
		}

		if (collection === "invitation" && id && !action) {
			if (method === "POST") {
				const joined = await acceptInvitation(env, user, id);
				return json(joined, "error" in joined ? 409 : 200);
			}
			if (method === "DELETE") return json({ dismissed: await env.ACCOUNTS.getByName("main").settleInvite(user, id) });
			return json({ error: "Method not allowed" }, 405);
		}

		if (collection === "codex" && enabled(env, user, collection) && !action) {
			const codex = env.CODEX.getByName(user);
			if (method === "POST" && !id) return paid(async () => json(await codex.prepareCodex(user, "start")));
			if (method === "POST" && (id === "check" || id === "cancel")) {
				const body = await request.json<{ attempt?: unknown }>().catch(() => null);
				if (typeof body?.attempt !== "string") return json({ step: "refused", reason: "expired" });
				const attempt = body.attempt;
				return paid(async () => json(await codex.prepareCodex(user, id, attempt)));
			}
			if (!id && method === "DELETE") {
				await codex.disconnect();
				return json({ removed: true });
			}
		}

		if (collection === "gemini" && enabled(env, user, collection) && !action) {
			const gemini = env.GEMINI.getByName(user);
			if (!id && method === "POST") {
				const { reset } = (await request.json().catch(() => null) ?? {}) as { reset?: unknown };
				return paid(async () => json(await gemini.open(user, typeof reset === "number" ? reset : undefined)));
			}
			if (id === "code" && method === "POST") {
				const { attempt, code } = await request.json<{ attempt?: unknown; code?: unknown }>().catch(() => null) ?? {};
				if (typeof attempt !== "string" || !/^[a-f0-9-]{36}$/.test(attempt)) return json({ step: "refused", reason: "expired" });
				const value = typeof code === "string" && /^[\w./~+-]{8,2048}$/.test(code) ? code : undefined;
				return paid(async () => json(await gemini.paste(user, attempt, value)));
			}
			if (!id && method === "DELETE") {
				await gemini.disconnect();
				return json({ removed: true });
			}
		}

		if (collection === "billing" && (!id || id === "cloudflare" || id === "namespace") && !action && (method === "GET" || method === "PUT")) {
			try {
				if (!billingConfig(env) || !await env.ACCOUNTS.getByName("main").isAdmin(user)) return json({ error: "Not found" }, 404);
			} catch { return accessUnavailable(); }
			const usageToken = (env as { NAMESPACE_USAGE_TOKEN?: string }).NAMESPACE_USAGE_TOKEN;
			if (id === "namespace") {
				if (method !== "GET" || !usageToken) return json({ error: "Not found" }, 404);
				try { return json(await readNamespaceUsage(usageToken)); }
				catch { return json({ error: "Couldn’t load Mac usage from Namespace." }, 502); }
			}
			// Older clients require estimated amounts and describe a different limit.
			if (!id) return json({ error: "Spending now covers Cloudflare only. Reload the page or update the app to view or change the limit." }, 409);
			let limit: number | null | undefined;
			if (method === "PUT") {
				const body = await request.json<{ limitCents?: number | null }>().catch(() => null);
				limit = body?.limitCents;
				if (limit !== null && (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 0 || limit > 9_999_999_999)) {
					return json({ error: "Enter a USD amount with up to two decimal places." }, 400);
				}
			}
			try {
				const bill = await env.SPENDING.getByName("main").billing(limit);
				return json({ ...bill, namespaceUsage: !!usageToken });
			} catch {
				return json({ error: "Couldn’t load spending. Try again in a moment." }, 502);
			}
		}

		if (collection === "claude") {
			const claude = env.CLAUDE.getByName(user);
			if (!action && method === "POST" && id === "start") return paid(async () => json(await claude.prepareClaude(user, "start")));
			if (!action && method === "POST" && (id === "status" || id === "cancel")) {
				const { attempt } = (await request.json<{ attempt?: unknown }>().catch(() => null)) ?? {};
				if (typeof attempt !== "string") return json({ step: "refused", reason: "expired" });
				return paid(async () => json(await claude.prepareClaude(user, id, attempt)));
			}
			if (!action && method === "POST" && (!id || id === "check")) return paid(async () => json(await claude.prepareClaude(user)));
			if (!id && method === "DELETE") {
				await claude.disconnect();
				return json({ removed: true });
			}
			if (method === "GET" && id === "terminal" && /^\/api\/claude\/terminal\/[a-f0-9-]{36}\/(ws|token)?$/.test(url.pathname)) {
				if (extra === "ws" && (request.headers.get("Origin") !== url.origin || request.headers.get("Upgrade")?.toLowerCase() !== "websocket")) {
					return new Response(null, { status: 403 });
				}
				// Authorize every request with the current account. Never forward its cookie or query parameters.
				return claude.fetch(new Request("http://terminal" + url.pathname, {
					headers: extra === "ws" ? { Upgrade: "websocket", "Sec-WebSocket-Protocol": "tty" } : {},
				}));
			}
			return json({ error: "Not found" }, 404);
		}

		// MCP servers. GET lists the built-in servers and the user's own. A credential goes in with PUT and no route returns it.
		if (collection === "mcp" && !action) {
			if (!id && method === "GET") return json(await account.connectionsIn(user, scope ?? undefined, appsOf(env)));
			if (github && method === "PUT") return json({ error: "GitHub is on in every project." }, 400);
			// The path holds the name the user gave the server, such as GlideOS; it is stored under a key derived from it.
			if (id && method === "PUT") {
				let title: string;
				try {
					title = decodeURIComponent(id);
				} catch {
					return json({ error: "The server was not saved: the name is not valid text." }, 400);
				}
				const checked = validateServer(title, await request.json().catch(() => null));
				if (!checked.ok) return json({ error: `The server was not saved: ${checked.reason}.` }, 400);
				await registry.mcpPut(checked.key, checked.title, checked.server);
				return json({ saved: checked.key, title: checked.title });
			}
			if (id && method === "DELETE" && validName(id)) {
				await registry.mcpRemove(id);
				return json({ deleted: id });
			}
			return json({ error: "Not found" }, 404);
		}
		// OAuth sign-in to an MCP server. It starts and ends in the user's browser, and both ends need the session
		// cookie: the provider sends the browser to a static page, which passes what it received to "finish".
		// The Mac app starts with {"native": true}. The page then hands what it received to the app instead, and the
		// app calls "finish" with its bearer token (newState() in oauth.ts).
		if (collection === "mcp" && id && method === "POST" && !extra && validName(id)) {
			if (action === "signin") {
				const { native } = ((await request.json().catch(() => null)) ?? {}) as { native?: unknown };
				const started = await (github ? account : registry).oauthStart(id, url.origin, appsOf(env), native === true);
				return json(started, "url" in started ? 200 : 400);
			}
			if (action === "signout") {
				await (github ? account : registry).oauthSignOut(id);
				return json({ signedOut: id });
			}
		}
		if (collection === "oauth" && id === "finish" && method === "POST" && !action) {
			const { query } = ((await request.json().catch(() => null)) ?? {}) as { query?: unknown };
			const answer = typeof query === "string" ? query.slice(0, 8192) : "";
			const mine = github && serverOfState(new URLSearchParams(answer).get("state") ?? "") === "github";
			const finished = await (mine ? account : registry).oauthFinish(answer, appsOf(env));
			return json(finished, "server" in finished ? 200 : 400);
		}
		if (collection === "projects" && id && action === "secrets" && !extra) {
			if (!(await registry.projects()).some(project => project.id === id)) return json({ error: "No such project." }, 404);
			if (method === "GET") return json({ secrets: await registry.secretList(id, user) });
			if (method !== "POST") return json({ error: "Method not allowed" }, 405);
			if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? "")) return json({ error: "Send JSON." }, 415);
			if (Number(request.headers.get("content-length")) > 32_768) return json({ error: "Secret too large." }, 413);
			const body = await request.json<Record<string, unknown>>().catch(() => null);
			const ephemeral = body?.action === "ephemeral";
			const change = await secretChange(env.MCP_KEY, ephemeral ? user : await registry.secretVault(user, id), id, body);
			if ("error" in change) return json(change, 400);
			const result = change.action === "ephemeral"
				? await env.SESSION.getByName(change.session).shareSecret(user, id, change)
				: await registry.changeSecret(id, change, user);
			if ("error" in result) return json(result, 409);
			if (change.session && change.request) {
				await env.SESSION.getByName(change.session).recordSecretAnswer(change.request, change.action, body?.resume === true);
			}
			return json(result);
		}
		// Tools only come from the card in a conversation (answerTool), so there is no route that adds one.
		if (collection === "projects" && id && action === "tools" && (extra ? method === "DELETE" : method === "GET")) {
			const project = extra ? await registry.changeTools(user, id, { remove: extra }) : (await registry.projects()).find(item => item.id === id);
			if (!project) return json({ error: "No such project." }, 404);
			if ("error" in project) return json(project, 409);
			const tools = project.tools ?? [];
			const states = tools.length ? await projectTools(env, user, project) : {};
			ctx.waitUntil(prepareProjects(env, user, [project]));
			return json({ tools: tools.map(tool => ({ ...tool, ...states[tool.id] })) });
		}
		// A new icon has a new version, so a picture is kept for good once it is read.
		if (collection === "projects" && id && action === "icon" && !extra && method === "GET") {
			const picture = await registry.projectIcon(user, id);
			if (!picture) return json({ error: "This project has no icon." }, 404);
			return new Response(picture as Uint8Array<ArrayBuffer>, { headers: { "content-type": "image/png", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin",
				"cache-control": url.searchParams.has("v") ? "private, max-age=31536000, immutable" : "no-store" } });
		}
		if (collection === "projects" && id && action === "members") {
			if (!extra && method === "POST") {
				const { email, role } = (await request.json().catch(() => null) ?? {}) as { email?: unknown; role?: unknown };
				if (role !== undefined && !validRole(role)) return json({ error: "Choose Developer or Admin." }, 400);
				const invited = await registry.invite(user, id, email, role);
				if ("error" in invited) return json(invited, 409);
				const project = (await registry.projects()).find(item => item.id === id)!;
				return json({ ...withoutScripts(project), invites: await env.ACCOUNTS.getByName("main").projectInvites(project.owner?.id ?? user, id) }, 201);
			}
			if (extra && method === "PUT") {
				const { role } = (await request.json().catch(() => null) ?? {}) as { role?: unknown };
				if (!validRole(role)) return json({ error: "Choose Developer or Admin." }, 400);
				const result = await registry.setRole(user, id, extra, role);
				return json(result, "error" in result ? 409 : 200);
			}
			if (extra && method === "DELETE") {
				const result = await registry.removeMember(user, id, extra);
				return json(result, "error" in result ? 409 : 200);
			}
			return json({ error: "Method not allowed" }, 405);
		}
		if (collection === "projects" && id && action === "invites" && extra && method === "DELETE") {
			const host = await managedHost(env, user, id);
			if (!host) return json({ error: "Only an admin can take back an invitation." }, 409);
			const withdrawn = await env.ACCOUNTS.getByName("main").withdrawInvite(host, id, extra, user);
			return withdrawn ? json({ withdrawn }) : json({ error: "This invitation was already answered." }, 409);
		}
		if (collection === "projects" && !action) {
			if (!id && method === "GET") {
				const projects = await registry.refreshShared(user);
				const invites = await waitingInvites(env, user, projects);
				ctx.waitUntil(prepareProjects(env, user, projects));
				return json(projects.map(withoutScripts).map(project => {
					const waiting = invites.filter(invite => invite.project === project.id);
					return waiting.length ? { ...project, invites: waiting } : project;
				}));
			}
			// The one setting that is each person's own.
			if (id && method === "PATCH") {
				const { defaultModel } = (await request.json().catch(() => null) ?? {}) as Partial<Project>;
				if (defaultModel === undefined || (defaultModel !== null && !planFor(defaultModel, plans))) return json({ error: "Choose an available default model." }, 400);
				const project = await registry.setDefaultModel(id, defaultModel);
				return json(withoutScripts(project), "error" in project ? 409 : 200);
			}
			if ((!id && method === "POST") || (id && method === "PUT")) {
				const data = parseProject(await request.json().catch(() => null), plans);
				if ("error" in data) return json(data, 400);
				if (data.mac && !macToken(env)) return json({ error: "Mac access is unavailable." }, 403);
				const project = id ? await registry.editProject(user, id, data) : await registry.saveProject(null, data);
				if (!("error" in project)) ctx.waitUntil(prepareProjects(env, user, [project]));
				return json(withoutScripts(project), "error" in project ? 409 : id ? 200 : 201);
			}
		}
		// Schedules. The person's own schedules and changes take effect at once. What the agent proposes through
		// its gateway (SchedulesEgress) waits here for "start" or "dismiss".
		if (collection === "schedules" && !extra) {
			const body = method === "GET" || method === "DELETE" ? null : await request.json().catch(() => null);
			// Other people's shared schedules are a separate list: only their owner can change or run them.
			const others = url.searchParams.has("shared");
			// What starts without a time is not on the calendar. Workflows have a list of their own.
			if (!id && method === "GET") return json((others ? await sharedSchedules(env, user) : await registry.schedules()).filter(({ settings, proposal }) => timed((settings ?? proposal!.settings).repeat)));
			if (id === "calendar" && !action && method === "GET") {
				const from = Number(url.searchParams.get("from"));
				const to = Number(url.searchParams.get("to"));
				if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to <= from) return json({ error: "Send from and to as times in milliseconds." }, 400);
				return json(others ? await sharedCalendar(env, user, from, to) : await registry.calendar(from, to));
			}
			if ((!id && method === "POST") || (id && !action && method === "PUT")) {
				const data = body as Partial<Preferences> & { projectId?: string } | null;
				const model = data && data.model === undefined ? await registry.defaultModel(user, typeof data.projectId === "string" ? data.projectId : null, id) : undefined;
				const stored = id ? (await registry.schedules()).find((schedule) => schedule.id === id)?.settings : undefined, approved = stored?.steps;
				// Only the agent writes what a workflow waits for in a service, and an older app sends back just a part of it.
				const settings = parseSchedule(approved && data ? { ...data, steps: approved, ...(happening(stored!.repeat) && { repeat: stored!.repeat }) } : body, plans, model, approved);
				if ("error" in settings) return json(settings, 400);
				const saved = await registry.scheduleSave(user, id ?? null, settings, { origin: url.origin });
				return json(saved, "error" in saved ? 409 : id ? 200 : 201);
			}
			if (id && !action && method === "PATCH") {
				const { shared } = (body ?? {}) as { shared?: unknown };
				if (typeof shared !== "boolean") return json({ error: "Choose private or shared." }, 400);
				const saved = await registry.scheduleShare(id, shared);
				return json(saved, "error" in saved ? 409 : 200);
			}
			if (id && !action && method === "DELETE") {
				await registry.scheduleRemove(id);
				return json({ deleted: id });
			}
			if (id && action === "runs" && method === "GET") {
				const before = Number(url.searchParams.get("before")) || Number.MAX_SAFE_INTEGER;
				return json(others ? await sharedRuns(env, user, id, before, 30) : await registry.runsOf(id, before, 30));
			}
			// Where a service sends what the workflow waits for, and what it signs with, for whoever adds them there by hand.
			if (id && action === "webhook" && method === "GET") {
				const { rule } = await registry.listens(id, "webhook") ?? {};
				if (rule?.event !== "webhook") return json({ error: "No such webhook." }, 404);
				return json({ url: await addressOf(env, "webhook", user, id, url.origin), from: rule.from, ...(rule.secret ? { name: rule.secret } : { secret: await secretOf(env, id) }) });
			}
			if (id && action === "arrived" && method === "GET") {
				const payload = await registry.payload(id, Number(url.searchParams.get("item")));
				return payload === undefined ? json({ error: "This is no longer kept." }, 404) : json({ payload });
			}
			if (id && action === "run" && method === "POST") {
				const run = await registry.scheduleRun(id);
				return json(run, "error" in run ? 409 : 202);
			}
			if (id && (action === "start" || action === "dismiss") && method === "POST") {
				const { proposal, shared, remove } = (body ?? {}) as { proposal?: unknown; shared?: unknown; remove?: unknown };
				const answered = await registry.scheduleAnswer(user, id, typeof proposal === "string" ? proposal : "", action === "start", typeof shared === "boolean" ? shared : undefined, remove === true, url.origin);
				if ("error" in answered) return json(answered, 409);
				// The session that proposed it shows the answer on its card. That session may be gone by now.
				const told = Promise.resolve().then(() => env.SESSION.get(env.SESSION.idFromString(answered.session)).recordScheduleAnswer(proposal as string, action === "start"));
				ctx.waitUntil(told.catch((error: unknown) => console.error("recording a schedule answer failed", String(error))));
				return json({ schedule: answered.schedule });
			}
			return json({ error: "Not found" }, 404);
		}
		// Workflows are schedules with steps, and change through the routes above. This is what their own page shows.
		if (collection === "workflows" && !id && method === "GET") return json(url.searchParams.has("shared") ? await sharedWorkflows(env, user) : await registry.workflows());
		if (collection === "artifacts" && !extra) return artifactApi(request, env, user, id, action);
		if (collection !== "sessions" || (extra && action !== "mac" && action !== "files")) return json({ error: "Not found" }, 404);
		if (!id) {
			// The list leaves out a schedule's runs and their threads unless asked, as clients from before runs were listed expect.
			if (method === "GET") {
				// A separate list, because older clients take every session they see to be the person's own.
				if (url.searchParams.has("shared")) return json(await registry.marked(await sharedSessions(env, user)));
				const sessions = await registry.list();
				if (url.searchParams.has("runs")) return json(sessions);
				const runs = new Set(sessions.filter((session) => session.run).map((session) => session.id));
				return json(sessions.filter((session) => !runs.has(session.id) && !runs.has(session.parentId ?? "")));
			}
			if (method === "POST") {
				const empty = !request.body || request.headers.get("content-length") === "0";
				const options = parseSession(empty ? {} : await request.json().catch(() => null), plans);
				if (!options) return json({ error: "Check the session settings and branch name." }, 400);
				if (options.projectId && !options.connections) {
					if (!(await registry.projects()).some((p) => p.id === options.projectId && !p.archived)) return json({ error: "No such project." }, 404);
					options.connections = await registry.usableIn(user, options.projectId, appsOf(env));
				}
				options.model ??= await registry.defaultModel(user, options.projectId);
				const plan = planFor(options.model, plans);
				if (!plan) return json({ error: "Choose an available project model." }, 409);
				const created = await registry.create(options);
				if (!created) return json({ error: "This project is no longer available." }, 404);
				const { session, setup } = created;
				await env.SESSION.getByName(session.id).setOwner(user, { provider: plan.id, setup, off: options.off });
				return json({ ...session, setup }, 201);
			}
			return json({ error: "Method not allowed" }, 405);
		}

		// A session exists for its owner and, once shared, for its project. A made-up ID never reaches a Durable Object.
		const access: Access | undefined = await accessTo(env, user, id);
		if (!access) return json({ error: "No such session" }, 404);
		// What a person read or muted is theirs, whoever owns the session.
		if (action === "mark" && method === "PUT" && !extra) {
			const { unread, muted } = await request.json<Record<string, unknown>>().catch(() => null) ?? {};
			if ((typeof unread === "boolean") === (typeof muted === "boolean")) return json({ error: "Send unread or muted." }, 400);
			await registry.mark(id, typeof unread === "boolean" ? { unread } : { muted: muted as boolean });
			return json({ marked: true });
		}
		// With `named`, what someone wrote to this person.
		if (action === "news" && method === "GET" && !extra) return json(await env.SESSION.getByName(id).news(url.searchParams.has("named") ? user : undefined));
		if (access.role === "member") return sharedSession(request, env, ctx, user, id, access, action, extra);
		const defaults = await registry.preferencesFor(id);
		if (!defaults) return json({ error: "No such session" }, 404);
		const session = env.SESSION.getByName(id);
		const plan = planFor(defaults.model ?? LEGACY_MODEL, plans);

		if (action === "files" && extra && method === "GET") return replyFile(request, env, session, extra);

		if (action === "connection" && method === "POST" && !extra) {
			const { request: card, action: answer } = await request.json<Record<string, unknown>>().catch(() => null) ?? {};
			if (typeof card !== "string" || (answer !== "use" && answer !== "dismiss")) return json({ error: "Choose Use or Dismiss." }, 400);
			const result = await session.answerConnection(card, answer);
			return json(result, "error" in result ? 409 : 200);
		}

		if (action === "approval" && method === "POST" && !extra) {
			const { request: card, choice } = await request.json<Record<string, unknown>>().catch(() => null) ?? {};
			if (typeof card !== "string" || typeof choice !== "string") return json({ error: "Choose one of the answers." }, 400);
			const result = await session.answerApproval(card, choice);
			return json(result, "error" in result ? 409 : 200);
		}

		if (action === "tool" && method === "POST" && !extra) {
			const { request: card, action: answer } = await request.json<Record<string, unknown>>().catch(() => null) ?? {};
			if (typeof card !== "string" || (answer !== "add" && answer !== "dismiss")) return json({ error: "Choose Add or Dismiss." }, 400);
			const result = await session.answerTool(card, answer);
			return json(result, "error" in result ? 409 : 200);
		}

		if (action === "workflow" && method === "POST" && !extra) {
			if (defaults.archived) return json({ error: "Restore the session first." }, 409);
			return paid(async () => workflowAnswer(session, await request.json().catch(() => null)));
		}

		if (action === "mac") {
			if (!macToken(env)) return json({ error: "Mac access is unavailable." }, 403);
			if (method === "POST" && extra === "access") {
				const { request: card, action: answer, resume } = await request.json<Record<string, unknown>>().catch(() => null) ?? {};
				if (typeof card !== "string" || (answer !== "enable" && answer !== "dismiss")) return json({ error: "Choose Enable Mac access or Dismiss." }, 400);
				const result = await session.answerMacRequest(card, answer, resume === true);
				return json(result, "error" in result ? 409 : 200);
			}
			if (method === "DELETE" && !extra) return await session.stopMac() ? json({ stopped: true }) : json({ error: "Couldn’t stop the Mac. Retrying." }, 502);
			const socket = method === "GET" && (extra === "socket" || extra === "preview") && request.headers.get("upgrade")?.toLowerCase() === "websocket";
			if (socket && request.headers.get("origin") !== url.origin) return json({ error: "Forbidden" }, 403);
			if (!socket && !(method === "POST" && (extra === "desktop" || extra === "heartbeat"))) return json({ error: "Not found" }, 404);
			// Only the session that owns the lease may open or relay a desktop.
			const headers = new Headers({ "X-Account": user });
			if (socket) headers.set("Upgrade", "websocket");
			return session.fetch(new Request(`https://session/mac/${extra}`, { headers }));
		}

		// How the session's web app is, and what its view needs to show it.
		if (action === "web" && method === "POST" && !extra) {
			const { opening, used } = await request.json<Record<string, unknown>>().catch(() => null) ?? {};
			const status = await session.webStatus(user, url.origin, { opening: opening === true, used: used === true });
			return status ? json(status) : json({ error: "No app is shown." }, 409);
		}

		if (action === "fork" && method === "POST") {
			if (!plan?.forks) return json({ error: "Forking is unavailable for this model." }, 409);
			const { turn } = (await request.json().catch(() => null) ?? {}) as { turn?: number };
			if (!turn || !Number.isSafeInteger(turn) || turn < 1) return json({ error: "Choose a completed reply." }, 400);
			return paid(async () => {
				const fork = await registry.fork(user, id, turn);
				return fork ? json(fork, 201) : json({ error: "Couldn’t restore the conversation and files for this reply." }, 409);
			});
		}
		if (!action && method === "GET") return json(await session.view());
		if (!action && method === "PATCH") {
			const data = (await request.json().catch(() => null)) ?? {};
			if ((data as { keep?: unknown }).keep === true) {
				return await registry.keep(id) ? json({ kept: true }) : json({ error: "This session can’t be kept." }, 409);
			}
			const { shared } = data as { shared?: unknown };
			if (typeof shared === "boolean") {
				const result = await registry.share(user, id, shared);
				return json(result, "error" in result ? 409 : 200);
			}
			const { archived } = data as { archived?: unknown };
			if (typeof archived === "boolean") {
				const result = await registry.archive(id, archived);
				return json(result, "error" in result ? 409 : 200);
			}
			if (plan && preferences(data, [plan])) {
				await registry.setPreferences(id, data);
				return json({ model: data.model, effort: data.effort });
			}
			const { title, projectId } = data as { title?: unknown; projectId?: unknown };
			if (projectId === null || typeof projectId === "string") {
				const moved = await registry.move(id, projectId);
				return "error" in moved ? json(moved, 409) : json({ projectId });
			}
			const name = typeof title === "string" ? title.trim().replace(/\s+/g, " ") : "";
			if (!name || name.length > TITLE_LENGTH) return json({ error: `Send {"title": "..."} with a name of 1 to ${TITLE_LENGTH} characters.` }, 400);
			await registry.rename(id, name);
			// Other open pages learn the name from the session's stream.
			await session.announceTitle(name);
			return json({ title: name });
		}
		if (!action && method === "DELETE") {
			await registry.erase(id);
			return json({ deleted: true });
		}
		if (action === "messages" && method === "POST") {
			if (defaults.archived) return json({ error: "Restore the session before sending a message." }, 409);
			const body = await request.json().catch(() => null);
			const named = await namedIn(env, user, id, user, body);
			if (named instanceof Response) return named;
			if (named.chat) return sendChat(env, ctx, user, id, undefined, named, body);
			const message = parseMessage(body, defaults);
			if (!plan) return json({ error: "This session’s model is no longer available." }, 409);
			if (!message || (message.images && !plan.images)) return json({ error: `Send text or images and choose a model for this session. ${modelChoices([plan])}` }, 400);
			if ((await registry.requirePlan(user, message.model)).error) return json({ error: `Connect ${plan.name} to send a message.`, code: `${plan.id}-missing` }, 409);
			// Don't name a session for a message that failed checkout and went back to the composer.
			const result = await session.send({ ...message, to: named.to }, id);
			if (result.accepted) await named.tell();
			// Where the person is, from their browser or else their address, for schedules the agent proposes.
			const timezone = message.timezone ?? (request.cf?.timezone as string | undefined);
			if (result.accepted && await registry.touch(id, { timezone, origin: url.origin })) {
				ctx.waitUntil(
					(async () => {
						const title = await nameFor(session, message.model, message.text);
						if (await registry.setTitle(id, title)) await session.announceTitle(title);
					})(),
				);
			}
			return json(result, 202);
		}
		if (action === "stop" && method === "POST") return json(await session.stop());
		if (action === "mcp" && method === "PUT") {
			const { on, off } = ((await request.json().catch(() => null)) ?? {}) as { on?: unknown; off?: unknown };
			if (serverNames(on) && off === undefined) return json(await session.setConnections({ on: [...new Set(on)] }));
			if (serverNames(off) && on === undefined) return json(await session.setConnections({ off: [...new Set(off)] }));
			return json({ error: "Choose which connections to turn on or off." }, 400);
		}
		if (action === "stream" && method === "GET") return session.fetch(request);
		return json({ error: "Not found" }, 404);
	},
} satisfies ExportedHandler<Env>;
