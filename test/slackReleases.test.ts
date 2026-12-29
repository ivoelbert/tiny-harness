import assert from "node:assert/strict";
import { test } from "node:test";
import { releaseNews } from "../src/releases.ts";

test("only the Slack workflow on main can post releases as Tiny", async t => {
	const rsa = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
	const pair = () => crypto.subtle.generateKey({ ...rsa, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ["sign", "verify"]) as Promise<CryptoKeyPair>;
	const github = await pair(), stranger = await pair();
	const jwk = { ...await crypto.subtle.exportKey("jwk", github.publicKey), kid: "1" };
	t.mock.method(globalThis, "fetch", async (url: string) => {
		assert.equal(url, "https://token.actions.githubusercontent.com/.well-known/jwks");
		return Response.json({ keys: [jwk] });
	});
	const posted: unknown[] = [];
	const env = { SLACK: { getByName: () => ({ release: async (...news: unknown[]) => { posted.push(news); } }) } };
	const good = { iss: "https://token.actions.githubusercontent.com", aud: "https://h.example", exp: Date.now() / 1000 + 60, workflow_ref: "ivoelbert/tiny-harness/.github/workflows/slack.yml@refs/heads/main" };
	const post = async (claims: object, { privateKey } = github) => {
		const text = [{ alg: "RS256", kid: "1" }, claims].map(part => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
		const signature = Buffer.from(await crypto.subtle.sign(rsa, privateKey, Buffer.from(text))).toString("base64url");
		const headers = { authorization: `Bearer ${text}.${signature}` };
		return (await releaseNews(new Request("https://h.example/releases", { method: "POST", headers, body: '{"id":"1","text":"Live"}' }), env as never, "https://h.example")).status;
	};
	assert.equal(await post(good), 204);
	assert.deepEqual(posted, [["C0D0XMP7WG1", { id: "1", text: "Live", silence: undefined }]]);
	assert.equal(await post(good, stranger), 404);
	for (const wrong of [{ aud: "https://other.example" }, { exp: 1 }, { iss: "https://example.org" }, { workflow_ref: good.workflow_ref.replace("ivoelbert", "evil") },
		{ workflow_ref: good.workflow_ref.replace("main", "other") }, { workflow_ref: good.workflow_ref.replace("slack.yml", "ci.yml") }]) assert.equal(await post({ ...good, ...wrong }), 404);
	assert.equal(posted.length, 1);
});
