import { test } from "node:test";
import assert from "node:assert/strict";
import { readNamespaceUsage } from "../src/namespaceUsage.ts";

test("Namespace reports only Mac runtime and unit minutes for the current UTC month", async t => {
	t.mock.method(globalThis, "fetch", async (url, options) => {
		assert.equal(url, "https://us.compute.namespaceapis.com/namespace.cloud.compute.v1beta.UsageService/GetUsage");
		assert.equal(options.method, "POST");
		assert.equal(options.redirect, "manual");
		assert.equal(options.headers.authorization, "Bearer read-only");
		assert.equal(options.headers["connect-protocol-version"], "1");
		assert.deepEqual(JSON.parse(options.body), {
			periodStart: { year: 2027, month: 1, day: 1 },
			periodEnd: { year: 2027, month: 1, day: 1 },
			matchPlatform: { op: "IS_ANY_OF", values: ["macos/arm64"] },
		});
		return Response.json({
			total: { instanceMinutes: { wall: "73", unit: "1000" }, builds: { wallMinutes: "92" } },
			perDay: [{ total: { instanceMinutes: { wall: "73", unit: "1000" } } }],
		});
	});
	const { checkedAt, ...usage } = await readNamespaceUsage("read-only", new Date("2026-12-31T23:10-03:00"));
	assert.ok(checkedAt <= Date.now() && checkedAt > 0);
	assert.deepEqual(usage, { start: "2027-01-01", end: "2027-01-01", wallMinutes: 73, unitMinutes: 1000 });
});

test("Namespace distinguishes protobuf zero from missing or invalid reports", async t => {
	let data = { total: { instanceMinutes: {} } };
	t.mock.method(globalThis, "fetch", async () => Response.json(data));
	assert.equal((await readNamespaceUsage("test")).wallMinutes, 0);
	for (const invalid of [null, [], "3", { wall: "-1" }, { unit: "0.02" }, { wall: "9007199254740992" }]) {
		data = { total: { instanceMinutes: invalid } };
		await assert.rejects(readNamespaceUsage("test"));
	}
	data = {};
	await assert.rejects(readNamespaceUsage("test"));
});
