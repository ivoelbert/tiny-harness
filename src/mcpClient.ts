// How the Worker reaches a connected MCP server: with the credentials the owner stored or signed in for.
import { Client, SdkHttpError, StreamableHTTPClientTransport, UnauthorizedError, type AuthProvider, type ClientExtension } from "@modelcontextprotocol/client";
import { appsOf, catalogEntry } from "./catalog";
import type { McpServerOpen } from "./mcp";
import type { Registry } from "./registry";

// `also` holds more servers of the same provider that the sign-in reaches, and `asks` is set when they ask the person
// before some calls.
export type Connection = { url: string; also?: string[]; asks?: true; headers: Record<string, string>; auth?: AuthProvider };

// `secrets` fills with everything a request used that nobody may see: the stored header values and each OAuth token.
// `fresh` is for what the server keeps only as long as the token it was asked with: see oauthToken in the registry.
export function connectionTo(env: Env, registry: DurableObjectStub<Registry>, name: string, found: McpServerOpen, fresh = false): { server: Connection; secrets: Record<string, string> } {
	const secrets: Record<string, string> = { ...found.headers };
	let token: string | undefined;
	const entry = catalogEntry(name), builtin = entry?.url === found.url ? entry : undefined;
	const server: Connection = { url: found.url, also: builtin?.also, asks: builtin?.asks, headers: found.headers };
	if (found.signedIn) {
		server.auth = {
			token: async () => {
				token = await registry.oauthToken(name, appsOf(env), fresh);
				if (token) secrets[`oauth token ${Object.keys(secrets).length}`] = token;
				return token;
			},
			// The server refused the token. The request is sent once more when the registry could renew it.
			onUnauthorized: async () => {
				if (!(await registry.oauthRenew(name, token, appsOf(env)))) throw new UnauthorizedError();
			},
		};
	}
	return { server, secrets };
}

// True when the server answered 401: there is no sign-in, or it has ended and could not be renewed.
export const refusedSignIn = (error: unknown) => UnauthorizedError.isInstance(error) || (SdkHttpError.isInstance(error) && error.status === 401);

// One connection per request. The client first tries the protocol of 2026-07-28, which has no handshake,
// and falls back to the older handshake when the server does not speak it.
export async function withClient<T>(server: Connection, use: (client: Client) => Promise<T>, extensions: ClientExtension[] = []): Promise<T> {
	const client = new Client({ name: "tiny-harness", version: "1.0.0" }, {
		versionNegotiation: { mode: "auto" }, extensions,
		// The call returns what the server asks, and approvals.ts shows it. Only servers known to ask hear that someone answers.
		...(server.asks && { capabilities: { elicitation: { form: {} } }, inputRequired: { autoFulfill: false } }),
	});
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

// Which of a connection's servers has a tool, as last listed.
const places = new Map<string, string>();
const place = (server: Connection, tool: string) => `${server.url} ${tool}`;

// The tools of a connection, from all its servers. One that doesn't answer leaves the others usable.
export async function toolsOf(server: Connection) {
	const urls = [server.url, ...(server.also ?? [])];
	const lists = await Promise.allSettled(urls.map((url) => withClient({ ...server, url }, (client) => client.listTools())));
	const failed = lists.find((list) => list.status === "rejected");
	if (failed && lists.every((list) => list.status === "rejected")) throw failed.reason;
	return lists.flatMap((list, index) => {
		const tools = list.status === "fulfilled" ? list.value.tools : [];
		for (const { name } of tools) places.set(place(server, name), urls[index]);
		return tools;
	});
}

// The connection to the one server that has `tool`.
export async function serverWith(server: Connection, tool: string): Promise<Connection> {
	if (!server.also) return server;
	if (!places.has(place(server, tool))) await toolsOf(server);
	return { ...server, url: places.get(place(server, tool)) ?? server.url };
}
