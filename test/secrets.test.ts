import assert from "node:assert/strict";
import { test } from "node:test";
import { scrubOutput, secretChange, secretEnvironment } from "../src/secrets.ts";

test("a project secret authenticates its owner, project, name and version", async () => {
	const key = "ab".repeat(32), value = crypto.randomUUID();
	const change = await secretChange(key, "user", "project", { action: "save", name: "TOKEN", value });
	assert.ok("secret" in change);
	assert.ok(!JSON.stringify(change).includes(value));
	const { secret } = change;
	assert.deepEqual(await secretEnvironment(key, "user", "project", [secret]), { TOKEN: value });
	await assert.rejects(secretEnvironment(key, "other", "project", [secret]));
	await assert.rejects(secretEnvironment(key, "user", "other", [secret]));
	await assert.rejects(secretEnvironment(key, "user", "project", [{ ...secret, name: "OTHER" }]));
	await assert.rejects(secretEnvironment(key, "user", "project", [{ ...secret, version: crypto.randomUUID() }]));
});

test("temporary answers require a card and cannot be opened as project secrets or in another session", async () => {
	const root = "ab".repeat(32), session = crypto.randomUUID();
	const body = { action: "ephemeral", name: "TOKEN", value: crypto.randomUUID(), session };
	const submit = data => secretChange(root, "user", "project", data);
	assert.ok("error" in await submit(body));
	assert.ok("error" in await submit({ ...body, request: crypto.randomUUID(), action: "save", ephemeral: true }));
	const change = await submit({ ...body, request: crypto.randomUUID() });
	assert.ok("secret" in change);
	assert.ok(!JSON.stringify(change).includes(body.value));
	const open = (id?: string) => secretEnvironment(root, "user", "project", [change.secret], id);
	await assert.rejects(open());
	await assert.rejects(open(crypto.randomUUID()));
	assert.deepEqual(await open(session), { TOKEN: body.value });
});

test("masking handles JSON escapes, overlapping values and a cut through a secret without expanding replacements", () => {
	const env = { FIRST: 'foo"bar', SECOND: 'bar123', SHORT: 'e', OTHER: 'd' };
	assert.equal(scrubOutput('foo"bar123 + e + d', env), "[redacted] + [redacted] + [redacted]");
	assert.equal(scrubOutput(JSON.stringify(env.FIRST), env), '"[redacted]"');
	assert.equal(scrubOutput('123 foo"bar!', env, 7), "123 [redacted]");
	assert.equal(scrubOutput('123 foo"bar!', env, 4), "123 ");
});
