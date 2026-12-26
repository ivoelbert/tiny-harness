// MCP servers as the harness stores and checks them. This file has no network code: the gateway that talks
// to the servers is McpEgress in egress.ts.
//
// The model never gets an MCP server as a tool. A session's container reaches the servers its owner switched
// on for that session at http://mcp.internal, a host that exists only as a handler in the Worker:
//   GET  /                 the servers of this session
//   GET  /<server>         that server's tools, name and summary
//   GET  /<server>/<tool>  one tool's description and input schema
//   POST /<server>/<tool>  calls the tool; the JSON body is its arguments
// The handler adds the server's credential outside the container and sends requests only to the URL the
// owner stored, so nothing in the container can read a credential or point one at another address.

// With its extension, so that Node can load this file in the tests.
import { catalogEntry } from "./catalog.ts";

export const MCP_HOST = "mcp.internal";

// What a user enters for a server of their own. Every header value is treated as a secret.
export type McpServerInput = { url: string; headers: Record<string, string>; tools: string[] | null };
// What the page may see. `name` is the key the agent calls the server by, and `title` the name its owner gave it.
// `builtin` is set for a server of the catalog; `ready` is false while the deployment lacks the OAuth app
// that server's provider requires.
export type McpServerInfo = {
	name: string;
	title: string;
	url: string;
	headerNames: string[];
	tools: string[] | null;
	// `open` is set once a server has answered without any sign-in.
	oauth: { signedIn: boolean; issuer: string | null; open?: true };
	requiresOAuth?: boolean;
	// Only on GitHub in a project, where `oauth.signedIn` says whether this project may use it. "connected" is the
	// account's one connection. "separate" is a sign-in from before that, as someone else on GitHub.
	account?: "connected" | "separate" | null;
	builtin: { title: string; ready: boolean } | null;
};
// What the gateway works with.
export type McpServerOpen = { url: string; headers: Record<string, string>; tools: string[] | null; signedIn: boolean };

const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
// Headers the MCP client sets itself.
const RESERVED_HEADER = /^(host|content-length|content-type|accept|connection|transfer-encoding|last-event-id|mcp-.*)$/i;

export const validName = (name: string) => NAME.test(name);

// The key a server is stored and called by, from the name its owner gave it: lowercase letters, digits, and
// hyphens, so it fits in an address. "GlideOS" is called at mcp.internal/glideos. A key maps to itself.
export const toKey = (title: string) =>
	title
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^[^a-z]+/, "")
		.slice(0, 32)
		.replace(/-+$/, "");

// One line of up to 64 characters, with no spaces around it.
const TITLE = /^\S(.{0,62}\S)?$/u;

export function validateServer(title: string, input: unknown): { ok: true; key: string; title: string; server: McpServerInput } | { ok: false; reason: string } {
	const deny = (reason: string) => ({ ok: false as const, reason });
	const name = toKey(title);
	if (!TITLE.test(title) || /\p{Cc}/u.test(title) || !validName(name)) return deny("the name must be one line of up to 64 characters, with at least one letter");
	if (typeof input !== "object" || input === null || Array.isArray(input)) return deny("send a JSON object with url, headers, and optionally tools");
	// A built-in server's address is the harness's to choose: the deployment's OAuth app is used there.
	if (catalogEntry(name)) return deny(`${name} is a built-in server. Connect it with its button instead`);
	const { url, headers = {}, tools = null } = input as Record<string, unknown>;

	let parsed: URL;
	try {
		parsed = new URL(String(url));
	} catch {
		return deny("url is not a URL");
	}
	// The credential goes to this address on every call.
	const problem = publicHttpsProblem(parsed);
	if (problem) return deny(`url ${problem}`);
	parsed.hash = "";

	if (typeof headers !== "object" || headers === null || Array.isArray(headers)) return deny("headers must be an object of header names and values");
	const entries = Object.entries(headers);
	if (entries.length > 20) return deny("at most 20 headers");
	for (const [key, value] of entries) {
		if (!HEADER_NAME.test(key)) return deny(`${JSON.stringify(key)} is not a header name`);
		if (RESERVED_HEADER.test(key)) return deny(`the header ${key} is set by the harness`);
		if (typeof value !== "string" || value === "" || value.length > 8192 || /[\r\n\0]/.test(value)) return deny(`the value of ${key} must be one line of text`);
	}

	if (tools !== null && !(Array.isArray(tools) && tools.length <= 200 && tools.every((tool) => typeof tool === "string" && tool !== ""))) {
		return deny("tools must be a list of tool names, or null to allow every tool");
	}

	return { ok: true, key: name, title, server: { url: parsed.toString(), headers: headers as Record<string, string>, tools: tools as string[] | null } };
}

// Says what is wrong with an address that a credential would be sent to, or undefined when it is a public
// HTTPS address. The wording completes a sentence such as "url ...".
export function publicHttpsProblem(url: URL): string | undefined {
	if (url.protocol !== "https:") return "must start with https://";
	if (url.username || url.password) return "must not contain a user name or password";
	const host = url.hostname;
	if (/^[\d.]+$/.test(host) || host.includes(":") || !host.includes(".")) return "must use a domain name, not an IP address or a local name";
	if (/(^|\.)(localhost|local|internal|lan|home\.arpa)$/i.test(host)) return "must not point to a local network name";
	return undefined;
}

// Replaces every stored header value that appears in `text`, so a server that echoes what it was sent
// cannot hand a credential to the container. "Bearer abc" also hides "abc" on its own.
export function redact(text: string, headers: Record<string, string>): string {
	const secrets = new Set<string>();
	for (const value of Object.values(headers)) {
		secrets.add(value);
		const [, token] = /^\S+\s+(\S.*)$/.exec(value) ?? [];
		if (token) secrets.add(token);
	}
	let out = text;
	// Longest first, so a value that contains another is replaced whole. Very short values would match by chance.
	for (const secret of [...secrets].filter((secret) => secret.length >= 6).sort((a, b) => b.length - a.length)) {
		// A value inside JSON text appears in its escaped form.
		for (const form of new Set([secret, JSON.stringify(secret).slice(1, -1)])) out = out.split(form).join("[redacted]");
	}
	return out;
}

export type McpRoute = { server?: string; tool?: string };

export function parseRoute(pathname: string): McpRoute | undefined {
	let segments: string[];
	try {
		segments = pathname.split("/").filter(Boolean).map(decodeURIComponent);
	} catch {
		return undefined;
	}
	if (segments.length > 2) return undefined;
	return { server: segments[0], tool: segments[1] };
}

// The first sentence of a tool's description, for the list of a server's tools.
export function summary(description: string | undefined): string {
	const text = (description ?? "").trim().replace(/\s+/g, " ");
	const end = text.search(/[.!?](\s|$)/);
	return (end === -1 ? text : text.slice(0, end + 1)).slice(0, 200);
}
