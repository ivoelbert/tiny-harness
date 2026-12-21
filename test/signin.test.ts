import assert from "node:assert/strict";
import { test } from "node:test";
import { githubIdentity, googleIdentity, invitations, nativeChallenge, nativeGrant, redeemGrant, safeNext, sessionOf, sha256 } from "../src/signin.ts";

test("after signing in, the browser goes only to a path on this site", () => {
	assert.equal(safeNext("/s/123"), "/s/123");
	for (const outside of ["//evil.com", "/\\evil.com", "https://evil.com", "evil.com", "", null, "/s/\nSet-Cookie"]) assert.equal(safeNext(outside), "/", String(outside));
});

test("only individual addresses become invitations", () => {
	for (const raw of [undefined, "", "   ", ", ,\t,\n"]) assert.equal(invitations(raw).emails.size, 0);
	const parsed = invitations("Ana@Acme.dev, @acme.dev, ANA@acme.dev bob@example.com");
	assert.deepEqual([...parsed.emails], ["ana@acme.dev", "bob@example.com"]);
	assert.deepEqual([...parsed.domains], ["@acme.dev"]);
	for (const bad of [null, false, {}, "broken", "*@acme.dev"]) assert.throws(() => invitations(bad));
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
