// Hears of what happens in a service, for the workflows that wait for it (happenings.ts): subscribes to the events of a
// connected MCP server, and receives what the server or any other service sends. Each request is checked here and handed
// to the account's registry, which starts the run. Every workflow has an address and a secret of its own. Both follow
// from the deployment's key, so neither is stored.
import { InsufficientScopeError, ProtocolError, SdkHttpError, type Client } from "@modelcontextprotocol/client";
import { EventsClientExtension, verifyWebhookRequest } from "@modelcontextprotocol/client/ext/events";
import { SubscribeEventsResultSchema, UnsubscribeEventsResultSchema } from "@modelcontextprotocol/core/ext/events";
import { appsOf } from "./catalog";
import { openSignedLink, signedLink } from "./chart";
import { doubt, eventText, misfit, parseBody, readAt, titleOf, type Arguments, type HappeningRule, type McpRule } from "./happenings";
import { redact } from "./mcp";
import { connectionTo, refusedSignIn, withClient, type Connection } from "./mcpClient";
import { connectionRegistry } from "./projects";
import { secretEnvironment } from "./secrets";
import { githubWebhook, type Happened } from "./triggers";

const PURPOSES = { webhook: "webhook/v1", mcp: "mcp-event/v1" } as const;
export type Kind = keyof typeof PURPOSES;
const MAX_BODY = 1_000_000;
const DAY_MS = 24 * 3_600_000;

// What a server keeps for a workflow: which event with which arguments, until when, and what is wrong with it, if anything.
export type Subscription = { server: string; name: string; arguments?: Arguments; url: string; id: string; renewAt: number; fails?: number; trouble?: string };
// What a workflow waits for, and what the server knows of it.
export type Listening = { rule: HappeningRule; project: string | null; subscription?: Subscription };
const wants = ({ server, name, arguments: args = {} }: Subscription | McpRule) => JSON.stringify([server, name, args]);
export const subscribed = (had: Subscription, rule: McpRule) => wants(had) === wants(rule);

export const addressOf = async (env: Env, kind: Kind, user: string, schedule: string, origin: string) => `${origin}/hooks/${await signedLink(env.MCP_KEY, PURPOSES[kind], user, schedule)}`;

// In the form Standard Webhooks and MCP ask for, and good as plain text for everyone else.
export async function secretOf(env: Env, schedule: string) {
	const bytes = new TextEncoder(), key = await crypto.subtle.importKey("raw", bytes.encode(env.MCP_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	return `whsec_${btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes.encode(`tiny-harness/webhook-secret/v1:${schedule}`)))))}`;
}

// The agent writes this where a service wants the secret, and the MCP gateway puts the secret there on the way out.
export const placeholder = (schedule: string) => `{{webhook-secret:${schedule}}}`;
export const PLACEHOLDERS = /\{\{webhook-secret:([0-9a-f-]{36})\}\}/g;

// ---- Events of an MCP server ----

export const withEvents = <T>(server: Connection, use: (events: EventsClientExtension, client: Client) => Promise<T>) => {
	const events = new EventsClientExtension();
	return withClient(server, async client => events.supported ? use(events, client) : undefined, [events]);
};

// Some servers want some of the arguments in the request's headers too (SEP-2243).
function mirrored(schema: Record<string, unknown>, args: object = {}) {
	const headers: Record<string, string> = {};
	for (const [key, property] of Object.entries((schema.properties ?? {}) as Record<string, Record<string, unknown>>)) {
		const name = property?.["x-mcp-header"], value = (args as Record<string, unknown>)[key];
		if (typeof name !== "string" || !["string", "number", "boolean"].includes(typeof value)) continue;
		const text = String(value);
		headers[`Mcp-Param-${name}`] = /^[!-~]([ -~]*[!-~])?$/.test(text) && !text.startsWith("=?") ? text : `=?base64?${btoa(String.fromCharCode(...new TextEncoder().encode(text)))}?=`;
	}
	return headers;
}

async function reach(env: Env, user: string, project: string | null, name: string, fresh = false) {
	const usable = await env.REGISTRY.getByName(user).usableIn(user, project ?? undefined, appsOf(env));
	const registry = env.REGISTRY.getByName(connectionRegistry(user, project ?? undefined)), found = usable.includes(name) ? await registry.mcpOpen(name) : undefined;
	return found && connectionTo(env, registry, name, found, fresh);
}

// The event a rule names, or why nobody can subscribe to it as the rule says.
async function offered(events: EventsClientExtension, { server, name, arguments: args = {} }: McpRule) {
	const found = (await events.list()).events.find(event => event.name === name), schema = found?.inputSchema as { required?: unknown; properties?: object } | undefined;
	if (!found) return { error: `${server} has no event named ${name}.` };
	if (!found.delivery.includes("webhook")) return { error: `${server} can’t send ${name} to an address, which a workflow needs.` };
	const missing = Array.isArray(schema?.required) ? schema.required.filter(key => !Object.hasOwn(args, key)) : [];
	return missing.length ? { error: `${name} also needs ${missing.join(", ")} in its arguments.` } : found;
}

// Tells the agent while it can still correct a rule, since the person's answer may come when it is long done.
export async function refusal(env: Env, user: string, project: string | null, rule: McpRule): Promise<string | undefined> {
	let secrets = {};
	try {
		const opened = await reach(env, user, project, rule.server);
		if (!opened) return `No MCP server named ${JSON.stringify(rule.server)} is available in this project. Run tiny mcp list.`;
		secrets = opened.secrets;
		const found = await withEvents(opened.server, events => offered(events, rule));
		if (!found || "error" in found) return `${found ? found.error : `${rule.server} offers no events.`} Run tiny mcp events ${rule.server}, or use a webhook: see tiny workflows --help.`;
	} catch (error) {
		return trouble(error, rule.server, secrets);
	}
}

// What went wrong, for the person. The server's own words say more than any of ours, without what they may repeat.
export function trouble(error: unknown, server: string, secrets: Record<string, string> = {}): string {
	if (refusedSignIn(error)) return `Sign in to ${server} again, under Connections.`;
	if (InsufficientScopeError.isInstance(error) || (SdkHttpError.isInstance(error) && error.status === 403)) return `The sign-in to ${server} doesn’t cover its events. Connect it again and allow them.`;
	if (ProtocolError.isInstance(error)) return `${server} refused: ${redact(error.message, secrets).replace(/[\s\p{Cc}]+/gu, " ").slice(0, 200)}`;
	return `Couldn’t reach ${server}. Try again.`;
}

// Subscribes, or renews when the server has the subscription already. A server may end it with the token that asked for
// it, so this asks with a fresh one. Otherwise each renewal would run into the same end. `again` says that a failure is
// no error yet, because another try follows.
export async function subscribe(env: Env, user: string, project: string | null, schedule: string, rule: McpRule, origin: string, again = false): Promise<Subscription | { error: string }> {
	const { server, name, arguments: args } = rule;
	let secrets: Record<string, string> = {};
	try {
		const opened = await reach(env, user, project, server, true);
		if (!opened) return { error: `Connect ${server}${project ? ", and leave it on in this project," : ""} to start runs from what happens there.` };
		secrets = opened.secrets;
		const url = await addressOf(env, "mcp", user, schedule, origin), secret = await secretOf(env, schedule);
		return await withEvents(opened.server, async (events, client) => {
			const found = await offered(events, rule);
			if ("error" in found) return { error: found.error as string };
			const { id, refreshBefore } = await client.request({ method: "events/subscribe", params: { name, ...(args && { arguments: args }), delivery: { mode: "webhook", url, secret }, ttlMs: null } },
				SubscribeEventsResultSchema, { headers: mirrored(found.inputSchema, args), timeout: 30_000 });
			const left = refreshBefore ? Date.parse(refreshBefore) - Date.now() : DAY_MS / 0.6;
			return { server, name, ...(args && { arguments: args }), url, id, renewAt: Date.now() + Math.max(20_000, (Number.isFinite(left) ? left : 0) * 0.6) };
		}) ?? { error: `${server} offers no events.` };
	} catch (error) {
		console[again ? "warn" : "error"](JSON.stringify({ events: "subscribing failed", server, name, error: redact(String(error), secrets).slice(0, 300) }));
		return { error: trouble(error, server, secrets) };
	}
}

// One that stays behind does no harm: it lapses by itself, and what it sends names a workflow that no longer listens.
export async function unsubscribe(env: Env, user: string, project: string | null, { server, name, arguments: args, url }: Subscription): Promise<void> {
	try {
		const opened = await reach(env, user, project, server);
		if (opened) await withEvents(opened.server, async (events, client) => {
			const found = (await events.list()).events.find(event => event.name === name);
			await client.request({ method: "events/unsubscribe", params: { name, ...(args && { arguments: args }), delivery: { url } } }, UnsubscribeEventsResultSchema, { headers: mirrored(found?.inputSchema ?? {}, args) });
		});
	} catch (error) {
		console.error(JSON.stringify({ events: "a subscription stayed behind", server, name, error: String(error).slice(0, 300) }));
	}
}

// ---- What arrives ----

// In words, for the run's log, with the payload for its steps.
export function toldOf(rule: HappeningRule, payload: unknown, headers?: Headers): Happened {
	const title = titleOf(rule, payload, headers), source = rule.event === "mcp" ? rule.server[0].toUpperCase() + rule.server.slice(1) : rule.from;
	return { text: `${source}: ${title || rule.when}`, title, vars: { EVENT: eventText(payload) } };
}

const say = (text: string, status = 200) => new Response(`${text}\n`, { status, headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" } });

// The service shows these answers beside each delivery, where it shows them at all.
export async function receive(request: Request, env: Env, link: string): Promise<Response> {
	for (const kind of ["mcp", "webhook"] as const) {
		const [user, schedule] = await openSignedLink(env.MCP_KEY, PURPOSES[kind], link) ?? [];
		if (user && schedule) return kind === "mcp" ? mcpEvent(request, env, user, schedule) : webhook(request, env, user, schedule);
	}
	return request.method === "POST" ? githubWebhook(request, env, link) : say("Not found", 404);
}

async function mcpEvent(request: Request, env: Env, user: string, schedule: string) {
	const secret = await secretOf(env, schedule), registry = env.REGISTRY.getByName(user);
	const found = await verifyWebhookRequest(request, { forSubscription: () => [secret], pending: () => [secret] });
	if (found.kind === "rejected" || found.kind === "verification") return found.response;
	const { rule, subscription }: Partial<Listening> = await registry.listens(schedule, "mcp") ?? {};
	if (!rule || rule.event !== "mcp") return say("This workflow is gone.", 410);
	// It can be faster than the answer to our own request. The server tries again.
	if (!subscription) return say("Not subscribed yet.", 503);
	if (subscription.id !== found.subscriptionId) return say("This workflow waits for something else now.");
	if (found.kind !== "event") {
		// The server let go of the subscription, or lost some events. The workflow's list says so.
		const ended = found.kind === "terminated";
		await registry.arrived(schedule, "mcp", { delivery: found.webhookId, event: { text: "", title: "", vars: {} }, reason: ended ? "The service ended the subscription. It starts again by itself." : "The service may have skipped some events." });
		if (ended) await registry.renewSoon(schedule);
		return say("Noted.");
	}
	const { eventId, data } = found.event;
	await registry.arrived(schedule, "mcp", { delivery: eventId, event: toldOf(rule, data), reason: misfit(rule, data) });
	return say("Received.", 202);
}

// Some services first ask whether the address is theirs to use, and want back what they sent.
const asked = (payload: unknown) => typeof payload === "object" && payload !== null && "challenge" in payload && typeof payload.challenge === "string" && Object.keys(payload).length <= 3 ? payload.challenge.slice(0, 1000) : undefined;

async function webhook(request: Request, env: Env, user: string, schedule: string) {
	const query = new URL(request.url).searchParams, registry = env.REGISTRY.getByName(user);
	const { rule, project = null }: Partial<Listening> = await registry.listens(schedule, "webhook") ?? {};
	if (!rule || rule.event !== "webhook") return say("This workflow is gone.", 410);
	const echo = query.get("hub.challenge") ?? query.get("challenge") ?? query.get("validationToken");
	if (echo) return new Response(echo.slice(0, 1000), { headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" } });
	if (request.method !== "POST") return say("Ready. Send events here with POST.");
	const body = Number(request.headers.get("content-length")) > MAX_BODY ? undefined : new Uint8Array(await request.arrayBuffer());
	const nothing = { text: "", title: "", vars: {} };
	if (!body || body.length > MAX_BODY) {
		await registry.arrived(schedule, "webhook", { delivery: crypto.randomUUID(), event: nothing, reason: "It was larger than 1 MB." });
		return say("Up to 1 MB.", 413);
	}
	const { headers } = request, payload = parseBody(headers.get("content-type") ?? "", new TextDecoder().decode(body)), challenge = asked(payload);
	if (challenge !== undefined) return Response.json({ challenge }, { headers: { "x-content-type-options": "nosniff" } });

	const secret = rule.secret ? await projectSecret(env, user, project, rule.secret) : await secretOf(env, schedule);
	const why = secret ? await doubt(rule.check, { method: request.method, url: request.url, headers, body }, secret) : `The project has no secret named ${rule.secret}.`;
	if (why) {
		// Nobody knows who sent this, so nothing of it is kept.
		await registry.arrived(schedule, "webhook", { delivery: crypto.randomUUID(), event: nothing, reason: `Refused. ${why}` });
		return say(why, 401);
	}
	const [named] = rule.id ? readAt(rule.id, payload, headers) : [headers.get("webhook-id") ?? undefined];
	const digest = async () => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", body)), byte => byte.toString(16).padStart(2, "0")).join("");
	const reason = misfit(rule, payload, headers);
	await registry.arrived(schedule, "webhook", { ...(named === undefined || named === null ? { delivery: await digest(), brief: true } : { delivery: String(named).slice(0, 200) }), event: toldOf(rule, payload, headers), reason });
	return reason ? say(reason) : say("Received.", 202);
}

async function projectSecret(env: Env, user: string, project: string | null, name: string) {
	const sealed = project ? await env.REGISTRY.getByName(user).sealedSecret(user, project, name) : undefined;
	return sealed && (await secretEnvironment(env.MCP_KEY, sealed.vault, project!, sealed.records))[name];
}
