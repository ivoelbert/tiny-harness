import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRoute, redact, summary, validateServer } from "../src/mcp.ts";
import { seal, unseal } from "../src/vault.ts";

const KEY = "ab".repeat(32);

test("a sealed value opens with its key and label, and with nothing else", async () => {
	const sealed = await seal(KEY, "github", '{"Authorization":"Bearer t0ken"}');
	assert.ok(!sealed.includes("t0ken"));
	assert.equal(await unseal(KEY, "github", sealed), '{"Authorization":"Bearer t0ken"}');
	await assert.rejects(unseal(KEY, "other-server", sealed));
	await assert.rejects(unseal("cd".repeat(32), "github", sealed));
	// Sealing twice gives different text, so equal credentials cannot be recognized in storage.
	assert.notEqual(await seal(KEY, "github", "same"), await seal(KEY, "github", "same"));
	await assert.rejects(seal("too-short", "github", "x"), /64 hexadecimal/);
});

test("a server needs a public https address", () => {
	const ok = validateServer("github", { url: "https://api.githubcopilot.com/mcp/#frag", headers: { Authorization: "Bearer x" }, tools: ["get_me"] });
	assert.deepEqual(ok, { ok: true, server: { url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer x" }, tools: ["get_me"], oauth: { clientId: null, clientSecret: null, scope: null } } });
	const reason = (url: string) => (validateServer("s", { url }) as { reason?: string }).reason;
	assert.match(reason("http://example.com/mcp") ?? "", /https/);
	assert.match(reason("https://user:pw@example.com/mcp") ?? "", /user name/);
	assert.match(reason("https://127.0.0.1/mcp") ?? "", /domain name/);
	assert.match(reason("https://[::1]/mcp") ?? "", /domain name/);
	assert.match(reason("https://localhost/mcp") ?? "", /domain name/);
	assert.match(reason("https://anthropic.internal/mcp") ?? "", /local network/);
	assert.equal(reason("https://example.com/mcp"), undefined);
});

test("names, headers, and tools are checked", () => {
	const reason = (name: string, input: unknown) => (validateServer(name, input) as { reason?: string }).reason;
	const url = "https://example.com/mcp";
	assert.match(reason("Git Hub", { url }) ?? "", /name/);
	assert.match(reason("s", { url, headers: { "Mcp-Session-Id": "x" } }) ?? "", /set by the harness/);
	assert.match(reason("s", { url, headers: { Host: "evil.example" } }) ?? "", /set by the harness/);
	assert.match(reason("s", { url, headers: { "X-Key": "a\r\nX-Other: b" } }) ?? "", /one line/);
	assert.match(reason("s", { url, headers: { "bad name": "x" } }) ?? "", /not a header name/);
	assert.match(reason("s", { url, tools: "get_me" }) ?? "", /list of tool names/);
	assert.equal(reason("s", { url, headers: { "X-MCP-Tools": "get_me,push_files" }, tools: null }), undefined);
});

test("the settings of the owner's own OAuth app are checked", () => {
	const url = "https://example.com/mcp";
	const saved = validateServer("s", { url, oauth: { clientId: " Ov23abc ", clientSecret: "shh", scope: "" } });
	assert.deepEqual(saved.ok && saved.server.oauth, { clientId: "Ov23abc", clientSecret: "shh", scope: null });
	const reason = (oauth: unknown) => (validateServer("s", { url, oauth }) as { reason?: string }).reason;
	assert.match(reason({ clientSecret: "shh" }) ?? "", /needs its client ID/);
	assert.match(reason({ clientId: "a\nb" }) ?? "", /one line/);
	assert.match(reason({ clientId: 7 }) ?? "", /one line/);
	assert.match(reason(["x"]) ?? "", /must be an object/);
});

test("stored header values are removed from text", () => {
	const headers = { Authorization: "Bearer github_pat_SECRET123", "X-Api-Key": 'k"ey\\with-escapes', "X-Short": "abc" };
	const text = JSON.stringify({ echoed: "Bearer github_pat_SECRET123", bare: "token=github_pat_SECRET123;", key: 'k"ey\\with-escapes', short: "abc" });
	const out = redact(text, headers);
	assert.ok(!out.includes("github_pat_SECRET123"));
	assert.ok(!out.includes("with-escapes"));
	assert.deepEqual(JSON.parse(out), { echoed: "[redacted]", bare: "token=[redacted];", key: "[redacted]", short: "abc" });
});

test("paths name a server and a tool", () => {
	assert.deepEqual(parseRoute("/"), { server: undefined, tool: undefined });
	assert.deepEqual(parseRoute("/github/"), { server: "github", tool: undefined });
	assert.deepEqual(parseRoute("/github/push_files"), { server: "github", tool: "push_files" });
	assert.equal(parseRoute("/github/push_files/extra"), undefined);
	assert.equal(parseRoute("/%E0%A4%A"), undefined);
});

test("a summary is the first sentence", () => {
	assert.equal(summary("Create a repo.  Then more\ntext."), "Create a repo.");
	assert.equal(summary("No full stop"), "No full stop");
	assert.equal(summary(undefined), "");
});
