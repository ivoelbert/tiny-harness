// Outbound handlers: code in the Worker that receives requests a session container sends to a placeholder host.
// They hold the credentials, so the container never does.
import { WorkerEntrypoint } from "cloudflare:workers";
import { Client, SdkHttpError, StreamableHTTPClientTransport, UnauthorizedError, type AuthProvider } from "@modelcontextprotocol/client";
import { appsOf, catalogEntry } from "./catalog";
import { githubToken } from "./checkout";
import { authorize, claudeFor } from "./claude";
import { MCP_HOST, parseRoute, redact, summary, toKey } from "./mcp";
import { connectionRegistry } from "./projects";
import { checkModelRequest } from "./policy";

export const ANTHROPIC_HOST = "anthropic.internal";

// Receives what Claude Code sends to http://anthropic.internal and adds the session owner's Claude credential.
export class AnthropicEgress extends WorkerEntrypoint<Env, { user?: string }> {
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

		const user = this.ctx.props?.user;
		const token = user && (await claudeFor(this.env, user));
		if (!token) {
			return Response.json(
				{ type: "error", error: { type: "authentication_error", message: "No Claude plan is connected. The user connects Claude in tiny-harness; nothing in this container can." } },
				{ status: 401 },
			);
		}
		const headers = new Headers(request.headers);
		headers.delete("host");
		authorize(headers, token);
		// The destination is fixed. Only the query string comes from the container.
		const response = await fetch(`https://api.anthropic.com/v1/messages${url.search}`, { method: "POST", headers, body: text, redirect: "manual" });
		// Anthropic no longer accepts the account's token, for example because the person revoked it. The page
		// then asks them to connect Claude again, once, instead of every turn failing without a word.
		if (response.status === 401) this.ctx.waitUntil(this.env.REGISTRY.getByName(user).claudeEnded());
		return response;
	}
}

// The GitHub hosts whose HTTPS the session's container sends here: git, the API, and release uploads.
export const GITHUB_HOSTS = ["github.com", "api.github.com", "uploads.github.com"];

// Receives the container's HTTPS requests to GitHub. When the session may use the GitHub connection, the
// handler adds its token, so `gh` and `git push` work while the container holds only a placeholder. Otherwise
// the request goes on without a credential, as it would have without this handler.
export class GitHubEgress extends WorkerEntrypoint<Env, { session?: string; user?: string }> {
	async fetch(request: Request): Promise<Response> {
		const { hostname: host, pathname, search } = new URL(request.url);
		if (!GITHUB_HOSTS.includes(host)) return new Response(null, { status: 403 });
		const headers = new Headers(request.headers);
		headers.delete("host");
		headers.delete("authorization");
		const token = await this.token();
		// Git sends a token as a password; the API takes it as a bearer token.
		if (token) headers.set("authorization", host === "github.com" ? `Basic ${btoa(`x-access-token:${token}`)}` : `Bearer ${token}`);
		// Redirects go back to the container, so the token never follows one to another host.
		return fetch(`https://${host}${pathname}${search}`, { method: request.method, headers, body: request.body, redirect: "manual" });
	}

	// The rule of every connection: connected, and switched on for this session.
	private async token(): Promise<string | undefined> {
		const { session: sessionId, user } = this.ctx.props ?? {};
		if (!sessionId || !user) return;
		const { scope, choice } = await this.env.SESSION.get(this.env.SESSION.idFromString(sessionId)).mcpAccess();
		if ("on" in choice ? !choice.on.includes("github") : choice.off.includes("github")) return;
		return githubToken(this.env, connectionRegistry(user, scope));
	}
}

const MAX_ARGUMENT_BYTES = 5_000_000;
const CALL_TIMEOUT_MS = 110_000;
const ROOT = `http://${MCP_HOST}`;

// Receives what a session's container sends to http://mcp.internal. This handler is the MCP client:
// it holds the credentials, and the container sees only the three plain operations described in mcp.ts.
// Nothing from the container's request reaches an MCP server except a tool name and its JSON arguments.
export class McpEgress extends WorkerEntrypoint<Env, { session?: string; user?: string }> {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (url.protocol !== "http:" || url.hostname !== MCP_HOST) return reply(404, { error: `Use ${ROOT}/.` });
		const sessionId = this.ctx.props?.session;
		const user = this.ctx.props?.user;
		if (!sessionId || !user) return reply(503, { error: "The MCP gateway lost track of this session. It works again after the container restarts." });
		const session = this.env.SESSION.get(this.env.SESSION.idFromString(sessionId));
		const route = parseRoute(url.pathname);
		const method = request.method;
		if (!route || (method !== "GET" && method !== "POST")) return reply(404, { error: `No such address. GET ${ROOT}/ explains what exists.` });

		// A session's choices never grant access to a server the account disconnected.
		const { scope, choice } = await session.mcpAccess();
		const registry = this.env.REGISTRY.getByName(connectionRegistry(user, scope));
		const usable = await registry.mcpUsable(appsOf(this.env));
		const enabled = usable.filter((name) => catalogEntry(name)?.mcp !== false && ("on" in choice ? choice.on.includes(name) : !choice.off.includes(name)));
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
				...(enabled.length === 0 ? { note: "No MCP server is available in this session. The user connects servers in the harness's Connections, and can switch them off per session." } : {}),
			});
		}

		// A server answers to the name its owner gave it in any spelling, such as GlideOS for glideos.
		const name = toKey(route.server);
		// Sessions started before GitHub left mcp.internal were told to find it here.
		if (catalogEntry(name)?.mcp === false) {
			return reply(404, { error: `${catalogEntry(name)?.title} is not an MCP server here. Use gh and git, which reach it as the user when this session may; install gh if this machine lacks it. No sign-in is needed.` });
		}
		const found = enabled.includes(name) ? await registry.mcpOpen(name) : undefined;
		if (!found) return reply(404, { error: `No MCP server named ${JSON.stringify(name)} is available in this session. Available: ${enabled.join(", ") || "none"}.` });
		const allowed = (tool: string) => found.tools === null || found.tools.includes(tool);

		// Everything that must not reach the container: the stored header values, and each OAuth token this request used.
		const secrets: Record<string, string> = { ...found.headers };
		let token: string | undefined;
		const server: Connection = { url: found.url, headers: found.headers };
		if (found.signedIn) {
			server.auth = {
				token: async () => {
					token = await registry.oauthToken(name, appsOf(this.env));
					if (token) secrets[`oauth token ${Object.keys(secrets).length}`] = token;
					return token;
				},
				// The server refused the token. The request is sent once more when the registry could renew it.
				onUnauthorized: async () => {
					if (!(await registry.oauthRenew(name, token, appsOf(this.env)))) throw new UnauthorizedError();
				},
			};
		}

		try {
			if (!route.tool) {
				if (method !== "GET") return reply(405, { error: `Use GET to list tools. To call one, POST to ${ROOT}/${name}/<tool>.` });
				const { tools } = await withClient(server, (client) => client.listTools());
				return reply(200, { server: name, tools: tools.filter((tool) => allowed(tool.name)).map((tool) => ({ name: tool.name, summary: summary(tool.description) })) }, secrets);
			}

			const toolName = route.tool;
			if (!allowed(toolName)) return reply(404, { error: `The tool ${JSON.stringify(toolName)} is not available on ${name}. GET ${ROOT}/${name} lists the tools that are.` });
			if (method === "GET") {
				const { tools } = await withClient(server, (client) => client.listTools());
				const tool = tools.find((candidate) => candidate.name === toolName);
				if (!tool) return reply(404, { error: `${name} has no tool named ${JSON.stringify(toolName)}. GET ${ROOT}/${name} lists its tools.` });
				return reply(200, { name: tool.name, description: tool.description, inputSchema: tool.inputSchema, annotations: tool.annotations, call: `POST ${ROOT}/${name}/${tool.name}` }, secrets);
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
						.recordMcp({ server: name, tool: toolName, ok, ms: Date.now() - started, arguments: redact(text, secrets).slice(0, 2000), error: error && redact(error, secrets) })
						.catch((failure: unknown) => console.error("recording an MCP call failed", String(failure))),
				);
			try {
				const result = await withClient(server, (client) => client.callTool({ name: toolName, arguments: args as Record<string, unknown> }, { timeout: CALL_TIMEOUT_MS }));
				// A tool that failed says why in its text, such as a 502 from the API behind it. The transcript shows the first line.
				const why = result.isError ? (result.content as { type?: string; text?: string }[] | undefined)?.find((block) => block.type === "text")?.text?.split("\n")[0].slice(0, 300) : undefined;
				record(!result.isError, why);
				return reply(result.isError ? 422 : 200, { isError: Boolean(result.isError), content: result.content, structuredContent: result.structuredContent }, secrets);
			} catch (error) {
				// The transcript shows this line to the user.
				record(false, refusedSignIn(error) ? `Not signed in to ${name}` : String(error));
				throw error;
			}
		} catch (error) {
			console.error(JSON.stringify({ egress: "mcp", server: name, failed: redact(String(error), secrets) }));
			if (refusedSignIn(error)) {
				const entry = catalogEntry(name);
				const how = entry ? `press Connect next to ${entry.title}` : `sign in to ${name}`;
				return reply(401, { error: `The MCP server ${name} needs the user to sign in. Only the user can do that: ask them to open "MCP servers" in tiny-harness and ${how}. Nothing in this container can.` }, secrets);
			}
			return reply(502, { error: `The MCP server ${name} did not answer the request: ${String(error)}` }, secrets);
		}
	}
}

type Connection = { url: string; headers: Record<string, string>; auth?: AuthProvider };

// True when the server answered 401: there is no sign-in, or it has ended and could not be renewed.
const refusedSignIn = (error: unknown) => UnauthorizedError.isInstance(error) || (SdkHttpError.isInstance(error) && error.status === 401);

// One connection per request. The client first tries the protocol of 2026-07-28, which has no handshake,
// and falls back to the older handshake when the server does not speak it.
async function withClient<T>(server: Connection, use: (client: Client) => Promise<T>): Promise<T> {
	const client = new Client({ name: "tiny-harness", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
	// The credential is sent only to the stored URL: a redirect is returned as it is, which the client treats as a failure.
	// An OAuth token, when the owner signed in, takes the place of a stored Authorization header.
	const transport = new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers, redirect: "manual" }, ...(server.auth ? { authProvider: server.auth } : {}) });
	await client.connect(transport);
	try {
		return await use(client);
	} finally {
		await client.close().catch(() => undefined);
	}
}

// Every answer to the container passes through here, so every answer has the server's secrets removed.
function reply(status: number, body: unknown, secrets: Record<string, string> = {}): Response {
	return new Response(redact(JSON.stringify(body, null, 1), secrets) + "\n", { status, headers: { "content-type": "application/json" } });
}
