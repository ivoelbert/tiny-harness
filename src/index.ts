// The Worker: checks the caller's key and routes API requests to the registry and the session Durable Objects.
// Files in public/ are served before this code runs, and they hold no secrets.
import { appsOf } from "./catalog";
import { validName, validateServer } from "./mcp";
import { CLIENT_DOCUMENT_PATH, clientDocument } from "./oauth";
import { EFFORTS, MODELS, type Message } from "./session";
import { cleanUp, type CleanupReport } from "./snapshots";
import { TITLE_LENGTH, nameFor } from "./title";

export { AnthropicEgress, McpEgress } from "./egress";
export { Registry } from "./registry";
export { Session } from "./session";

const MAX_MESSAGE_CHARS = 1_000_000;

const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "cache-control": "no-store" } });

// Compares digests so the comparison takes the same time whatever the caller sent.
async function authorized(request: Request, env: Env): Promise<boolean> {
	if (!env.ADMIN_KEY) return false;
	const encoder = new TextEncoder();
	const [given, expected] = await Promise.all([
		crypto.subtle.digest("SHA-256", encoder.encode(request.headers.get("authorization") ?? "")),
		crypto.subtle.digest("SHA-256", encoder.encode(`Bearer ${env.ADMIN_KEY}`)),
	]);
	return crypto.subtle.timingSafeEqual(given, expected);
}

function parseMessage(body: unknown): Message | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const { text, model = "opus", effort = "high" } = body as Record<string, unknown>;
	if (typeof text !== "string" || text.trim() === "" || text.length > MAX_MESSAGE_CHARS) return undefined;
	if (!MODELS.includes(model as Message["model"]) || !EFFORTS.includes(effort as Message["effort"])) return undefined;
	return { text, model: model as Message["model"], effort: effort as Message["effort"] };
}

// Deletes the snapshots no session needs, when the deployment has an API token for it (`npm run snapshot-cleanup`).
// Without the token it does nothing and answers undefined.
async function cleanUpSnapshots(env: Env): Promise<CleanupReport | undefined> {
	const { SNAPSHOT_API_TOKEN: token, SNAPSHOT_ACCOUNT_ID: accountId } = env as { SNAPSHOT_API_TOKEN?: string; SNAPSHOT_ACCOUNT_ID?: string };
	if (!token || !accountId) return undefined;
	return cleanUp({ accountId, token }, async () => {
		const sessions = await env.REGISTRY.getByName("main").list();
		// A session that cannot answer stops the cleanup: deleting without knowing its snapshot could delete its disk.
		const current = await Promise.all(sessions.map((session) => env.SESSION.getByName(session.id).snapshotId()));
		return current.filter((id) => id !== undefined);
	});
}

export default {
	async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
		ctx.waitUntil(
			cleanUpSnapshots(env).then(
				(report) => report && console.log("snapshot cleanup", JSON.stringify(report)),
				(error) => console.error("snapshot cleanup failed:", String(error)),
			),
		);
	},

	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		const [root, collection, id, action, extra] = url.pathname.split("/").filter(Boolean);
		// Public: how the harness describes itself to OAuth providers that take a URL as the client ID.
		if (url.pathname === CLIENT_DOCUMENT_PATH && request.method === "GET") {
			return Response.json(clientDocument(url.origin), { headers: { "cache-control": "public, max-age=3600" } });
		}
		// A session's address is the page itself; the page opens the session named in the path.
		if (root === "s" && collection && !id && (request.method === "GET" || request.method === "HEAD")) {
			return env.ASSETS.fetch(new Request(new URL("/", url), request));
		}
		if (root !== "api") return new Response("Not found\n", { status: 404 });
		if (!(await authorized(request, env))) return json({ error: "Unauthorized" }, 401);
		const registry = env.REGISTRY.getByName("main");
		const method = request.method;

		// MCP servers. GET lists the built-in servers and the user's own. A credential goes in with PUT and no route returns it.
		if (collection === "mcp" && !action) {
			if (!id && method === "GET") return json(await registry.mcpList(appsOf(env)));
			// The path holds the name the owner gave the server, such as GlideOS; it is stored under a key derived from it.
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
		// OAuth sign-in to an MCP server. It starts and ends in the owner's browser, and both ends need the key:
		// the provider sends the browser to a static page, which passes what it received to "finish".
		if (collection === "mcp" && id && method === "POST" && !extra && validName(id)) {
			if (action === "signin") {
				const started = await registry.oauthStart(id, url.origin, appsOf(env));
				return json(started, "url" in started ? 200 : 400);
			}
			if (action === "signout") {
				await registry.oauthSignOut(id);
				return json({ signedOut: id });
			}
		}
		if (collection === "oauth" && id === "finish" && method === "POST" && !action) {
			const { query } = ((await request.json().catch(() => null)) ?? {}) as { query?: unknown };
			const finished = await registry.oauthFinish(typeof query === "string" ? query.slice(0, 8192) : "", appsOf(env));
			return json(finished, "server" in finished ? 200 : 400);
		}
		// Runs the snapshot cleanup now. It also runs by itself every 30 minutes.
		if (collection === "snapshots" && id === "cleanup" && method === "POST" && !action) {
			try {
				const report = await cleanUpSnapshots(env);
				return report ? json(report) : json({ error: "Snapshot cleanup is not set up. Whoever deploys tiny-harness runs `npm run snapshot-cleanup` once." }, 409);
			} catch (error) {
				return json({ error: error instanceof Error ? error.message : String(error) }, 502);
			}
		}
		if (collection !== "sessions" || extra) return json({ error: "Not found" }, 404);
		if (!id) {
			if (method === "GET") return json(await registry.list());
			if (method === "POST") return json(await registry.create(), 201);
			return json({ error: "Method not allowed" }, 405);
		}

		// Only sessions the registry created exist, so a made-up ID never starts a Durable Object.
		if (!(await registry.has(id))) return json({ error: "No such session" }, 404);
		const session = env.SESSION.getByName(id);

		if (!action && method === "GET") return json(await session.view());
		if (!action && method === "PATCH") {
			const { title } = ((await request.json().catch(() => null)) ?? {}) as { title?: unknown };
			const name = typeof title === "string" ? title.trim().replace(/\s+/g, " ") : "";
			if (!name || name.length > TITLE_LENGTH) return json({ error: `Send {"title": "..."} with a name of 1 to ${TITLE_LENGTH} characters.` }, 400);
			await registry.rename(id, name);
			// Other open pages learn the name from the session's stream.
			await session.announceTitle(name);
			return json({ title: name });
		}
		if (!action && method === "DELETE") {
			await session.erase();
			await registry.remove(id);
			return json({ deleted: true });
		}
		if (action === "messages" && method === "POST") {
			const message = parseMessage(await request.json().catch(() => null));
			if (!message) return json({ error: `Send JSON with text, and optionally model (${MODELS.join(", ")}) and effort (${EFFORTS.join(", ")}).` }, 400);
			// The first message names the session, alongside starting the turn, which can take a while.
			// The name reaches the page as an event in the session's stream.
			if (await registry.touch(id)) {
				ctx.waitUntil(
					(async () => {
						const title = await nameFor(env.CLAUDE_TOKEN, message.text);
						if (await registry.setTitle(id, title)) await session.announceTitle(title);
					})(),
				);
			}
			return json(await session.send(message), 202);
		}
		if (action === "stop" && method === "POST") return json(await session.stop());
		if (action === "mcp" && method === "PUT") {
			// The servers to switch off. A name may outlive its server, so any valid name is kept.
			const { off } = ((await request.json().catch(() => null)) ?? {}) as { off?: unknown };
			if (!Array.isArray(off) || off.length > 100 || !off.every((name) => typeof name === "string" && validName(name))) return json({ error: 'Send {"off": [...]} with the names of the servers to switch off.' }, 400);
			const names = [...new Set(off as string[])];
			await session.setMcpOff(names);
			return json({ off: names });
		}
		if (action === "stream" && method === "GET") return session.fetch(request);
		return json({ error: "Not found" }, 404);
	},
} satisfies ExportedHandler<Env>;
