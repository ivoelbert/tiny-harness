import assert from "node:assert/strict";
import { test } from "node:test";
import { addressIn, authorize, outcomeOf } from "../src/claude.ts";
import { githubIdentity, googleIdentity, mayJoin, nativeChallenge, nativeGrant, redeemGrant, safeNext, sessionOf, sha256 } from "../src/signin.ts";

test("after signing in, the browser goes only to a path on this site", () => {
	assert.equal(safeNext("/s/123"), "/s/123");
	for (const outside of ["//evil.com", "/\\evil.com", "https://evil.com", "evil.com", "", null, "/s/\nSet-Cookie"]) assert.equal(safeNext(outside), "/", String(outside));
});

test("an invite list admits listed addresses and domains", () => {
	assert.equal(mayJoin("ana@example.com", ""), true);
	assert.equal(mayJoin("Ana@Acme.dev", "bob@example.com, @acme.dev"), true);
	assert.equal(mayJoin("bob@example.com", "bob@example.com, @acme.dev"), true);
	assert.equal(mayJoin("eve@notacme.dev", "@acme.dev"), false);
	assert.equal(mayJoin("eve@acme.dev.evil.com", "@acme.dev"), false);
});

test("an account is found only by an email the provider verified", () => {
	assert.equal(googleIdentity({ sub: "1", email: "a@x.com", email_verified: false }), undefined);
	assert.equal(googleIdentity({ sub: "1", email: "A@X.com", email_verified: true, name: "A" })?.email, "a@x.com");
	const user = { id: 7, login: "ana" };
	assert.equal(githubIdentity(user, [{ email: "a@x.com", primary: true, verified: false }, { email: "b@x.com", primary: false, verified: true }]), undefined);
	assert.deepEqual(githubIdentity(user, [{ email: "b@x.com", primary: false, verified: true }, { email: "A@x.com", primary: true, verified: true }]), { provider: "github", subject: "7", email: "a@x.com", name: "ana", avatar: null });
});

test("a session cookie names an account and holds a secret of the right shape", () => {
	const secret = "a".repeat(43);
	const cookie = (value: string) => new Request("https://h.example", { headers: { cookie: `x=1; __Host-th-session=${value}` } });
	const user = "0f8e2c1a-5b7d-4e3f-9a6b-2d4c8e0f1a3b";
	assert.deepEqual(sessionOf(cookie(`${user}.${secret}`)), { user, secret });
	assert.equal(sessionOf(cookie(`main.${secret}`)), undefined);
	assert.equal(sessionOf(cookie(`../other.${secret}`)), undefined);
	assert.equal(sessionOf(cookie(`${user}.${secret}x`)), undefined);
	// The Mac app sends the same value as a bearer token, and a malformed one is not rescued by a cookie.
	const bearer = (value: string) => new Request("https://h.example", { headers: { authorization: `Bearer ${value}`, cookie: `__Host-th-session=${user}.${secret}` } });
	assert.deepEqual(sessionOf(new Request("https://h.example", { headers: { authorization: `Bearer ${user}.${"b".repeat(43)}` } })), { user, secret: "b".repeat(43) });
	assert.equal(sessionOf(bearer(`main.${secret}`)), undefined);
});

test("a Mac app grant opens only with its verifier, and only for two minutes", async () => {
	const key = "0".repeat(64);
	const token = `0f8e2c1a-5b7d-4e3f-9a6b-2d4c8e0f1a3b.${"s".repeat(43)}`;
	const verifier = "v".repeat(43);
	const challenge = await sha256(verifier);
	assert.equal(nativeChallenge(`/auth/native?challenge=${challenge}`), challenge);
	for (const other of ["/", "/s/1", `/auth/native?challenge=${challenge}&x=1`, `/auth/native?challenge=short`]) assert.equal(nativeChallenge(other), undefined, other);
	const now = 5_000_000;
	const grant = await nativeGrant(key, token, challenge, now);
	assert.equal(await redeemGrant(key, grant, verifier, now + 60_000), token);
	assert.equal(await redeemGrant(key, grant, "w".repeat(43), now + 60_000), undefined);
	assert.equal(await redeemGrant(key, grant, verifier, now + 121_000), undefined);
	assert.equal(await redeemGrant(key, grant.slice(0, -2) + "AA", verifier, now), undefined);
	assert.equal(await redeemGrant("1".repeat(64), grant, verifier, now), undefined);
	// The challenge itself is not the verifier.
	assert.equal(await redeemGrant(key, grant, challenge, now), undefined);
});

test("the plan's token replaces whatever Claude Code in the container sent", () => {
	const headers = new Headers({ authorization: "Bearer placeholder", "x-api-key": "from-container" });
	authorize(headers, "sk-ant-oat01-real");
	assert.equal(headers.get("authorization"), "Bearer sk-ant-oat01-real");
	assert.equal(headers.get("x-api-key"), null);
});

// What `claude setup-token` 2.1.337 printed under a terminal, with its escape codes.
const PROMPT = "\x1b[2GBrowser\x1b[10Gdidn't open?\r\n\x1b]8;id=u3tfb6;https://claude.ai/oauth/authorize?I3mRYehCj9eSbXB-oN5e\x07https://claude.ai/oauth/authorize?I3mRYehCj9eSbXB-oN5e\x1b]8;;\x07\r\n\x1b[2GPaste\x1b[8Gcode";

test("the claude.ai address is read from what the CLI shows, without its terminal codes", () => {
	assert.equal(addressIn(PROMPT), "https://claude.ai/oauth/authorize?I3mRYehCj9eSbXB-oN5e");
	assert.equal(addressIn("Welcome to Claude Code"), undefined);
});

test("what the CLI makes of a code becomes a token, a refusal, or nothing yet", () => {
	const now = 1_000_000;
	assert.equal(outcomeOf(" · Finishing sign-i … ", now), undefined);
	const token = "sk-ant-oat01-" + "a".repeat(80);
	const made = outcomeOf(`✓ Long-lived authentication token created\r\nYour OAuth token (valid for 365 days):\r\n\x1b[33m${token}\x1b[39m`, now);
	assert.deepEqual(made, { token, expiresAt: now + 365 * 86_400_000 });
	assert.deepEqual(outcomeOf("✘ OAuth error: That code wasn't accepted. It may be incomplete, expired, already used", now), { refused: "code" });
	assert.deepEqual(outcomeOf("setup-token creates a long-lived Claude.ai subscription token, which this policy does not permit.", now), { refused: "policy" });
	assert.deepEqual(outcomeOf("Your account is on hold. You can close this window.", now), { refused: "on-hold" });
});
