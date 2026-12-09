import assert from "node:assert/strict";
import { test } from "node:test";
import { CALLBACK_PATH, clientDocument, guardedFetch, newState, pendingMatches, serverOfState } from "../src/oauth.ts";

test("a state names its server and cannot be guessed", () => {
	const state = newState("github");
	assert.equal(serverOfState(state), "github");
	assert.match(state, /^github\.[A-Za-z0-9_-]{43}$/);
	assert.notEqual(newState("github"), state);
	// What an outsider could put in a link to the callback page.
	for (const forged of ["", "github", ".abc", "Git Hub.abc", "../registry.abc"]) assert.equal(serverOfState(forged), undefined, forged);
});

test("only the state of the pending sign-in finishes it, and only for ten minutes", () => {
	const state = newState("github");
	const record = { clients: {}, pending: { state, createdAt: 1_000_000 } };
	assert.equal(pendingMatches(record, state, 1_000_000 + 9 * 60_000), true);
	assert.equal(pendingMatches(record, state, 1_000_000 + 10 * 60_000 + 1), false);
	// Another server's state, one of the same length, and a prefix.
	assert.equal(pendingMatches(record, newState("linear"), 1_000_000), false);
	assert.equal(pendingMatches(record, `${state.slice(0, -1)}${state.endsWith("A") ? "B" : "A"}`, 1_000_000), false);
	assert.equal(pendingMatches(record, state.slice(0, -1), 1_000_000), false);
	// A state is used once: finishing a sign-in removes `pending`.
	assert.equal(pendingMatches({ clients: {} }, state, 1_000_000), false);
});

test("the client document names itself and the callback page", () => {
	const document = clientDocument("https://harness.example");
	assert.equal(document.client_id, "https://harness.example/oauth/client.json");
	assert.deepEqual(document.redirect_uris, [`https://harness.example${CALLBACK_PATH}`]);
	assert.equal(document.token_endpoint_auth_method, "none");
});

test("a sign-in contacts public https addresses only and follows no redirect", async (t) => {
	const calls: { url: string; redirect?: string }[] = [];
	t.mock.method(globalThis, "fetch", async (input: URL, init?: RequestInit) => {
		calls.push({ url: String(input), redirect: init?.redirect });
		return new Response("{}");
	});
	// Addresses a hostile MCP server could name as its metadata or its authorization server.
	for (const address of ["http://example.com/token", "https://127.0.0.1/token", "https://[::1]/token", "https://localhost/token", "https://mcp.internal/token", "https://user:pw@example.com/token"]) {
		await assert.rejects(Promise.resolve().then(() => guardedFetch(address)), /refused to contact/, address);
	}
	assert.deepEqual(calls, []);
	await guardedFetch("https://example.com/token", { method: "POST" });
	assert.deepEqual(calls, [{ url: "https://example.com/token", redirect: "manual" }]);
});
