// What decides that a request may start a workflow. The first three are vectors the services publish.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { doubt, misfit, parseHappening } from "../src/happenings.ts";

const doubts = (check, headers, body, secret, now) => {
	const rule = parseHappening({ event: "webhook", from: "Any", when: "it happens", ...(check && { check }) });
	assert.ok(!("error" in rule), JSON.stringify(rule));
	return doubt(rule.check, { method: "POST", url: "https://tiny.example/hooks/x", headers: new Headers(headers), body: new TextEncoder().encode(body) }, secret, now);
};

test("a request starts a workflow only with the secret or a fresh signature of exactly what came", async () => {
	const github = { signature: "X-Hub-Signature-256", prefix: "sha256=" }, signed = { "x-hub-signature-256": "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17" };
	assert.equal(await doubts(github, signed, "Hello, World!", "It's a Secret to Everybody"), undefined);
	assert.match(await doubts(github, signed, "Hello, World?", "It's a Secret to Everybody"), /wrong/);
	assert.match(await doubts(github, {}, "Hello, World!", "It's a Secret to Everybody"), /no x-hub-signature-256/);
	const slack = { signature: "x-slack-signature", time: "x-slack-request-timestamp", signed: "v0:{time}:{body}", prefix: "v0=" };
	const command = "token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c";
	const sent = [slack, { "x-slack-signature": "v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503", "x-slack-request-timestamp": "1531420618" }, command, "8f742231b10e8888abcd99yyyzzz85a5"];
	assert.equal(await doubts(...sent, 1531420618000), undefined);
	assert.match(await doubts(...sent), /5 minutes/);
	const standard = [undefined, { "webhook-id": "msg_p5jXN8AQM9LWM0D4loKWxJek", "webhook-timestamp": "1614265330", "webhook-signature": "v1a,other v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=" }, '{"test": 2432232314}', "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"];
	assert.equal(await doubts(...standard, 1614265330000), undefined);
	assert.match(await doubts(...standard, 1614266330000), /5 minutes/);

	// The other ways services do it.
	const now = Date.now(), time = String(Math.floor(now / 1000)), body = '{"a":1}', mac = (text, encoding = "hex", hash = "sha256") => createHmac(hash, "secret").update(text).digest(encoding);
	for (const [check, headers] of [
		[{ signature: "stripe-signature", time: "part:t", signed: "{time}.{body}", prefix: "v1=" }, { "stripe-signature": `t=${time},v1=${mac("old")},v1=${mac(`${time}.${body}`)}` }],
		[{ signature: "x-shopify-hmac-sha256", encoding: "base64" }, { "x-shopify-hmac-sha256": mac(body, "base64") }],
		[{ signature: "x-vercel-signature", hash: "sha1" }, { "x-vercel-signature": mac(body, "hex", "sha1") }],
		[{ signature: "x-square", encoding: "base64", signed: "{url}{body}" }, { "x-square": mac(`https://tiny.example/hooks/x${body}`, "base64") }],
		[{ token: "x-gitlab-token" }, { "x-gitlab-token": "secret" }],
		[{ token: "authorization", prefix: "Bearer " }, { authorization: "Bearer secret" }],
	]) {
		assert.equal(await doubts(check, headers, body, "secret", now), undefined, JSON.stringify(check));
		assert.match(await doubts(check, headers, body, "another", now), /wrong/);
	}
});

test("a workflow starts only on what it waits for", () => {
	const rule = parseHappening({ event: "webhook", from: "Any", when: "it happens", where: { "data.state": ["open", "reopened"], "issue.labels.name": "bug", "header:X-Kind": "issue" } });
	const payload = { data: { state: "open" }, issue: { labels: [{ name: "web" }, { name: "bug" }] } }, headers = new Headers({ "x-kind": "issue" });
	assert.equal(misfit(rule, payload, headers), undefined);
	assert.match(misfit(rule, { ...payload, data: { state: "closed" } }, headers), /data.state was "closed"/);
	assert.match(misfit(rule, { ...payload, issue: {} }, headers), /missing/);
	assert.match(misfit(rule, payload, new Headers()), /x-kind was missing/);
});
