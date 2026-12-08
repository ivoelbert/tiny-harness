// The Worker: checks the caller's key and routes API requests to the registry and the session Durable Objects.
// Files in public/ are served before this code runs, and they hold no secrets.
import { validName, validateServer } from "./mcp";
import { EFFORTS, MODELS, type Message } from "./session";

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

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		const [root, collection, id, action, extra] = url.pathname.split("/").filter(Boolean);
		if (root !== "api") return new Response("Not found\n", { status: 404 });
		if (!(await authorized(request, env))) return json({ error: "Unauthorized" }, 401);
		const registry = env.REGISTRY.getByName("main");
		const method = request.method;

		// MCP servers. A credential goes in with PUT and no route returns it.
		if (collection === "mcp" && !action) {
			if (!id && method === "GET") return json(await registry.mcpList());
			if (id && method === "PUT") {
				const checked = validateServer(id, await request.json().catch(() => null));
				if (!checked.ok) return json({ error: `The server was not saved: ${checked.reason}.` }, 400);
				await registry.mcpPut(id, checked.server);
				return json({ saved: id });
			}
			if (id && method === "DELETE" && validName(id)) {
				await registry.mcpRemove(id);
				return json({ deleted: id });
			}
			return json({ error: "Not found" }, 404);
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
		if (!action && method === "DELETE") {
			await session.erase();
			await registry.remove(id);
			return json({ deleted: true });
		}
		if (action === "messages" && method === "POST") {
			const message = parseMessage(await request.json().catch(() => null));
			if (!message) return json({ error: `Send JSON with text, and optionally model (${MODELS.join(", ")}) and effort (${EFFORTS.join(", ")}).` }, 400);
			await registry.touch(id, message.text);
			return json(await session.send(message), 202);
		}
		if (action === "stop" && method === "POST") return json(await session.stop());
		if (action === "mcp" && method === "PUT") {
			const { servers } = ((await request.json().catch(() => null)) ?? {}) as { servers?: unknown };
			const known = (await registry.mcpList()).map((server) => server.name);
			if (!Array.isArray(servers) || !servers.every((name) => known.includes(name))) return json({ error: `Send {"servers": [...]} with names from: ${known.join(", ") || "none connected"}.` }, 400);
			await session.setMcpServers([...new Set(servers as string[])]);
			return json({ mcp: servers });
		}
		if (action === "stream" && method === "GET") return session.fetch(request);
		return json({ error: "Not found" }, 404);
	},
} satisfies ExportedHandler<Env>;
