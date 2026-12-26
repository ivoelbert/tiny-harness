import { callback, scopes } from "./slackApp";
import { managedHost } from "./sharing";
import { randomToken, sessionOf, sha256 } from "./signin";

type Config = { SLACK_CLIENT_ID?: string; SLACK_CLIENT_SECRET?: string; SLACK_SIGNING_SECRET?: string };
type Grant = { ok: boolean; team: { id: string; name: string }; authed_user: { id: string }; access_token: string; bot_user_id: string };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "cache-control": "no-store" } });
const back = (location: string) => new Response(null, { status: 302, headers: { location, "cache-control": "no-store", "referrer-policy": "no-referrer" } });

// ASWebAuthenticationSession has no harness cookie. Only hand the code back to the app; the authenticated
// finish request must still match the browser or app session that started the flow.
export function slackNative(url: URL): Response | undefined {
	if (url.pathname === callback && url.searchParams.get("state")?.startsWith("app.")) {
		return back(`tinyharness://slack?${url.searchParams}`);
	}
}

export async function slackApi(request: Request, url: URL, env: Env, user: string, path?: string) {
	const { SLACK_CLIENT_ID: client, SLACK_CLIENT_SECRET: secret, SLACK_SIGNING_SECRET: signing } = env as Config;
	const registry = env.REGISTRY.getByName(user);
	const { method } = request;
	const body = method === "GET" ? Object.fromEntries(url.searchParams) : await request.json<Record<string, unknown>>().catch(() => null);
	if (!body) return json({ error: "Check the Slack settings." }, 400);
	const { project, team, channel } = body;
	// Channels belong to the project, so everyone in it can see them and its admins change them.
	const known = async (active: boolean) => (await registry.projects()).some(p => p.id === project && !(active && p.archived));
	if (!path && method === "GET") {
		if (!await known(false)) return json({ error: "No such project." }, 404);
		const teams = await registry.slackTeams();
		const workspaces = await Promise.all(teams.map(id => env.SLACK.getByName(id).workspace(user, String(project))));
		return json({ ready: !!(client && secret && signing), workspaces: workspaces.filter(Boolean) });
	}
	if (path === "install" && method === "DELETE" && typeof team === "string") {
		const alone = (await registry.projects()).filter(p => !p.owner && !p.members?.length).map(p => p.id);
		await env.SLACK.getByName(team).disconnect(user, alone);
		return json({ ok: true });
	}
	if (!client || !secret || !signing) return json({ error: "Slack is unavailable. Try again later." }, 503);
	const redirect_uri = url.origin + callback;
	const flowHash = (state: string) => sha256(`${sessionOf(request)!.secret}:${state}`);
	if (path === "install" && method === "POST") {
		if (typeof project !== "string" || !await known(true)) return json({ error: "Choose an active project." }, 404);
		const state = (body.native === true ? "app." : "web.") + randomToken();
		await registry.slackStart(await flowHash(state), project);
		const params = new URLSearchParams({ client_id: client, scope: scopes.join(","), redirect_uri, state });
		return json({ url: `https://slack.com/oauth/v2/authorize?${params}` });
	}
	const native = path === "finish" && method === "POST";
	if (native || (path === "callback" && method === "GET")) {
		const query = native ? new URLSearchParams(String(body.query)) : url.searchParams;
		const state = query.get("state");
		const id = state?.startsWith(native ? "app." : "web.") && await registry.slackFinish(await flowHash(state));
		if (!id) return native ? json({ error: "Start again from Channels. This Slack link has expired." }, 400) : back("/?slack=error");
		const finish = (status: string, error: string, team?: string) => native
			? team ? json({ team }) : json({ error }, 409)
			: back(`/p/${id}?slack=${status}${team ? `&team=${team}` : ""}`);
		const code = query.get("code");
		if (!code) return finish("cancelled", "Slack connection cancelled.");
		const grant = await fetch("https://slack.com/api/oauth.v2.access", {
			method: "POST", redirect: "manual", signal: AbortSignal.timeout(15_000),
			body: new URLSearchParams({ client_id: client, client_secret: secret, code, redirect_uri }),
		}).then(r => r.ok ? r.json<Grant>() : null).catch(() => null);
		if (!grant?.ok || !grant.team?.id || !grant.authed_user?.id || !grant.bot_user_id || !grant.access_token) return finish("error", "Slack couldn’t connect. Try again.");
		const installed = await env.SLACK.getByName(grant.team.id).install({ ...grant.team, user, member: grant.authed_user.id, bot: grant.bot_user_id, origin: url.origin }, grant.access_token);
		if (!installed) return finish("taken", "Your Slack or Tiny account is already linked to another one in this workspace. Choose Forget workspace there first.");
		return finish("connected", "", grant.team.id);
	}
	if (path === "channels" && typeof team === "string" && (await registry.slackTeams()).includes(team)) {
		const workspace = env.SLACK.getByName(team);
		try {
			if (method === "GET") return json(await workspace.channels(user, url.searchParams.get("cursor") ?? ""));
			if ((method === "PUT" || method === "DELETE") && typeof project === "string" && typeof channel === "string" && /^[CG][A-Z0-9]+$/.test(channel)) {
				if (!await known(method === "PUT")) return json({ error: "Choose an active project." }, 404);
				if (!await managedHost(env, user, project)) return json({ error: "Only an admin can change this project’s channels." }, 403);
				await workspace.setChannel(user, project, channel, method === "PUT");
				return json({ ok: true });
			}
		} catch {
			return json({ error: "Slack couldn’t open the channel list or join the channel. Invite @Tiny in Slack or reconnect the workspace." }, 502);
		}
	}
	return json({ error: "No such Slack connection." }, 404);
}

// Slack signs the original bytes, including the URL encoding of interactive payloads.
export async function slackWebhook(request: Request, env: Env) {
	const secret = (env as Config).SLACK_SIGNING_SECRET;
	const time = request.headers.get("x-slack-request-timestamp") ?? "";
	const hex = /^v0=([a-f0-9]{64})$/.exec(request.headers.get("x-slack-signature") ?? "")?.[1];
	if (!secret || !hex || !/^\d+$/.test(time) || Math.abs(Date.now() / 1000 - Number(time)) > 300) return new Response(null, { status: 401 });
	const body = await request.text();
	const bytes = new TextEncoder();
	const key = await crypto.subtle.importKey("raw", bytes.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
	const signature = Uint8Array.from(hex.match(/../g)!, pair => parseInt(pair, 16));
	if (!await crypto.subtle.verify("HMAC", key, signature, bytes.encode(`v0:${time}:${body}`))) return new Response(null, { status: 401 });
	const payload = JSON.parse(request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded") ? new URLSearchParams(body).get("payload") ?? "{}" : body);
	if (payload.type === "url_verification") return json({ challenge: payload.challenge });
	if (payload.type === "event_callback" && payload.team_id && payload.event_id && payload.event) {
		await env.SLACK.getByName(payload.team_id).receive(payload.event_id, payload.event);
	} else if (payload.type === "block_actions" && payload.team?.id) {
		const action = payload.actions?.[0];
		if (action?.action_id === "tiny_project") await env.SLACK.getByName(payload.team.id).choose(payload.user.id, payload.channel.id, action.block_id, action.selected_option.value);
	}
	return new Response("");
}
