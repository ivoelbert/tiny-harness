// Outbound handlers: code in the Worker that receives requests a session container sends to a placeholder host.
// They hold the credentials, so the container never does.
import { WorkerEntrypoint } from "cloudflare:workers";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { MCP_HOST, parseRoute, redact, summary, type McpServerInput } from "./mcp";
import { checkModelRequest } from "./policy";

export const ANTHROPIC_HOST = "anthropic.internal";

// Receives what Claude Code sends to http://anthropic.internal and adds the subscription token.
export class AnthropicEgress extends WorkerEntrypoint<Env> {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const text = request.method === "POST" ? await request.text() : "";
		let body: unknown;
		try {
			body = JSON.parse(text);
		} catch {
			body = undefined;
		}
		const verdict = checkModelRequest(request.method, url.pathname, body);
		if (!verdict.ok) {
			console.log(JSON.stringify({ egress: "anthropic", blocked: verdict.reason, method: request.method, path: url.pathname }));
			return Response.json(
				{ type: "error", error: { type: "permission_error", message: `tiny-harness refused this request: ${verdict.reason}` } },
				{ status: 403 },
			);
		}

		const headers = new Headers(request.headers);
		headers.delete("host");
		headers.delete("x-api-key");
		headers.set("authorization", `Bearer ${this.env.CLAUDE_TOKEN}`);
		// The destination is fixed. Only the query string comes from the container.
		return fetch(`https://api.anthropic.com/v1/messages${url.search}`, { method: "POST", headers, body: text, redirect: "manual" });
	}
}

const MAX_ARGUMENT_BYTES = 5_000_000;
const CALL_TIMEOUT_MS = 110_000;
const ROOT = `http://${MCP_HOST}`;

// Receives what a session's container sends to http://mcp.internal. This handler is the MCP client:
// it holds the credentials, and the container sees only the three plain operations described in mcp.ts.
// Nothing from the container's request reaches an MCP server except a tool name and its JSON arguments.
export class McpEgress extends WorkerEntrypoint<Env, { session?: string }> {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (url.protocol !== "http:" || url.hostname !== MCP_HOST) return reply(404, { error: `Use ${ROOT}/.` });
		const sessionId = this.ctx.props?.session;
		if (!sessionId) return reply(503, { error: "The MCP gateway lost track of this session. It works again after the container restarts." });
		const session = this.env.SESSION.get(this.env.SESSION.idFromString(sessionId));
		const route = parseRoute(url.pathname);
		const method = request.method;
		if (!route || (method !== "GET" && method !== "POST")) return reply(404, { error: `No such address. GET ${ROOT}/ explains what exists.` });

		const enabled = await session.mcpServers();
		if (!route.server) {
			return reply(200, {
				servers: enabled.map((name) => ({ name, tools: `${ROOT}/${name}` })),
				usage: [
					`GET ${ROOT}/<server> lists that server's tools with a one-sentence summary each.`,
					`GET ${ROOT}/<server>/<tool> returns one tool's full description and the JSON Schema of its arguments. Read it before the first call.`,
					`POST ${ROOT}/<server>/<tool> calls the tool. The request body is the arguments as one JSON object, for example: curl -s ${ROOT}/<server>/<tool> -d '{"key":"value"}'. For large arguments, write them to a file and send it with --data-binary @file.`,
					"A call answers with the tool's result as JSON: content, structuredContent when the tool has one, and isError. The HTTP status is 200 when the tool succeeded and 422 when it reported an error.",
					"The harness adds each server's credential outside this container. No token is available here, and none is needed.",
				],
				...(enabled.length === 0 ? { note: "No MCP server is switched on for this session. The user switches servers on in the session's settings." } : {}),
			});
		}

		const name = route.server;
		const server = enabled.includes(name) ? await this.env.REGISTRY.getByName("main").mcpOpen(name) : undefined;
		if (!server) return reply(404, { error: `No MCP server named ${JSON.stringify(name)} is switched on for this session. Switched on: ${enabled.join(", ") || "none"}.` });
		const allowed = (tool: string) => server.tools === null || server.tools.includes(tool);

		try {
			if (!route.tool) {
				if (method !== "GET") return reply(405, { error: `Use GET to list tools. To call one, POST to ${ROOT}/${name}/<tool>.` });
				const { tools } = await withClient(server, (client) => client.listTools());
				return reply(200, { server: name, tools: tools.filter((tool) => allowed(tool.name)).map((tool) => ({ name: tool.name, summary: summary(tool.description) })) }, server);
			}

			const toolName = route.tool;
			if (!allowed(toolName)) return reply(404, { error: `The tool ${JSON.stringify(toolName)} is not available on ${name}. GET ${ROOT}/${name} lists the tools that are.` });
			if (method === "GET") {
				const { tools } = await withClient(server, (client) => client.listTools());
				const tool = tools.find((candidate) => candidate.name === toolName);
				if (!tool) return reply(404, { error: `${name} has no tool named ${JSON.stringify(toolName)}. GET ${ROOT}/${name} lists its tools.` });
				return reply(200, { name: tool.name, description: tool.description, inputSchema: tool.inputSchema, annotations: tool.annotations, call: `POST ${ROOT}/${name}/${tool.name}` }, server);
			}

			const text = await request.text();
			if (text.length > MAX_ARGUMENT_BYTES) return reply(413, { error: `The arguments are larger than ${MAX_ARGUMENT_BYTES} bytes.` });
			let args: unknown;
			try {
				args = text.trim() === "" ? {} : JSON.parse(text);
			} catch {
				args = undefined;
			}
			if (typeof args !== "object" || args === null || Array.isArray(args)) {
				return reply(400, { error: `Send the tool's arguments as one JSON object in the request body, for example: curl -s ${ROOT}/${name}/${toolName} -d '{}'` });
			}

			const started = Date.now();
			const record = (ok: boolean, error?: string) =>
				this.ctx.waitUntil(
					session
						.recordMcp({ server: name, tool: toolName, ok, ms: Date.now() - started, arguments: redact(text, server.headers).slice(0, 2000), error: error && redact(error, server.headers) })
						.catch((failure: unknown) => console.error("recording an MCP call failed", String(failure))),
				);
			try {
				const result = await withClient(server, (client) => client.callTool({ name: toolName, arguments: args as Record<string, unknown> }, { timeout: CALL_TIMEOUT_MS }));
				record(!result.isError);
				return reply(result.isError ? 422 : 200, { isError: Boolean(result.isError), content: result.content, structuredContent: result.structuredContent }, server);
			} catch (error) {
				record(false, String(error));
				throw error;
			}
		} catch (error) {
			console.error(JSON.stringify({ egress: "mcp", server: name, failed: redact(String(error), server.headers) }));
			return reply(502, { error: `The MCP server ${name} did not answer the request: ${String(error)}` }, server);
		}
	}
}

// One connection per request. The client first tries the protocol of 2026-07-28, which has no handshake,
// and falls back to the older handshake when the server does not speak it.
async function withClient<T>(server: McpServerInput, use: (client: Client) => Promise<T>): Promise<T> {
	const client = new Client({ name: "tiny-harness", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
	// The credential is sent only to the stored URL: a redirect is returned as it is, which the client treats as a failure.
	const transport = new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers, redirect: "manual" } });
	await client.connect(transport);
	try {
		return await use(client);
	} finally {
		await client.close().catch(() => undefined);
	}
}

// Every answer to the container passes through here, so every answer has the server's header values removed.
function reply(status: number, body: unknown, server?: McpServerInput): Response {
	const text = JSON.stringify(body, null, 1);
	return new Response((server ? redact(text, server.headers) : text) + "\n", { status, headers: { "content-type": "application/json" } });
}
