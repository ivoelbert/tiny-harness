// Decides which requests from a session container may reach Anthropic with the real token.
// The container is untrusted: anything in it can call the placeholder host. This check keeps such a caller
// from using the token to make Anthropic's servers contact an address of its choosing.

export type Verdict = { ok: true } | { ok: false; reason: string };

const deny = (reason: string): Verdict => ({ ok: false, reason });

export function checkModelRequest(method: string, pathname: string, body: unknown): Verdict {
	if (method !== "POST" || pathname !== "/v1/messages") return deny("only POST /v1/messages is allowed");
	if (typeof body !== "object" || body === null || Array.isArray(body)) return deny("the body is not a JSON object");
	const request = body as Record<string, unknown>;

	// Remote MCP servers are contacted by Anthropic's servers at a URL the caller picks.
	if (Array.isArray(request.mcp_servers) ? request.mcp_servers.length > 0 : request.mcp_servers != null) {
		return deny("mcp_servers is not allowed");
	}

	// Tools that Anthropic runs (web fetch, web search, code execution, MCP toolsets) carry a versioned type.
	// Tools the client runs have no type, or the type "custom".
	if (request.tools != null && !Array.isArray(request.tools)) return deny("tools is not a list");
	for (const tool of (request.tools as unknown[] | undefined) ?? []) {
		const type = (tool as { type?: unknown } | null)?.type;
		if (type != null && type !== "custom") return deny(`server tool ${String(type)} is not allowed`);
	}

	// An image or document given by URL is downloaded by Anthropic's servers.
	if (hasUrlSource(request.system) || hasUrlSource(request.messages)) return deny("content sourced from a URL is not allowed");

	return { ok: true };
}

function hasUrlSource(value: unknown): boolean {
	if (Array.isArray(value)) return value.some(hasUrlSource);
	if (typeof value !== "object" || value === null) return false;
	const block = value as Record<string, unknown>;
	const source = block.source as { type?: unknown } | null | undefined;
	if (typeof source === "object" && source !== null && source.type === "url") return true;
	// Messages hold content lists, and tool results hold content lists of their own.
	return hasUrlSource(block.content);
}
