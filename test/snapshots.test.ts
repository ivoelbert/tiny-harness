import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanUp, deletable, savedDisk, type Snapshot } from "../src/snapshots.ts";

const now = Date.parse("2026-12-09T16:00:00Z");
const snapshot = (id: string, minutesOld: number, parent: string | null = null, application = "ours"): Snapshot => ({
	id,
	parent_snapshot_id: parent,
	application_id: application,
	created_at: new Date(now - minutesOld * 60_000).toISOString(),
	blob_size_bytes: 1000,
});

// One session restored from "base" and saved "latest" on top of it. Everything else is left over.
const all = [
	snapshot("oldest-leftover", 600),
	snapshot("base", 300),
	snapshot("latest", 20, "base"),
	snapshot("leftover", 100),
	snapshot("just-made", 5),
	snapshot("someone-elses", 600, null, "another-application"),
];

test("deletable keeps each session's snapshot and what it is built on, and lists the rest newest first", () => {
	assert.deepEqual(deletable(all, ["latest"], now).map((entry) => entry.id), ["leftover", "oldest-leftover"]);
});

test("deletable touches nothing when no session's snapshot is in the list", () => {
	// Without one, nothing says which application's snapshots belong to this harness.
	assert.deepEqual(deletable(all, [], now), []);
});

test("only known expired disks may be absent, and listed disks and recent ancestors stay protected", () => {
	const expired = savedDisk("base", Date.now() - 30 * 86_400_000);
	assert.deepEqual(expired, { expired: "base" });
	assert.throws(() => deletable(all, ["latest", "not-listed-yet"], now));
	const recent = snapshot("recent", 14, "leftover");
	const old = snapshot("old", 15);
	assert.deepEqual(deletable([...all, recent, old], [expired, { expired: "gone" }, "latest"], now).map(s => s.id), ["old", "oldest-leftover"]);
	assert.ok(!deletable(all, [expired], now).some(s => s.id === "base"));
});

const config = { accountId: "synthetic", token: "sensitive" };
const listing = (result: Snapshot[], next_page_token?: string) => Response.json({ success: true, result, result_info: { per_page: 1000, next_page_token } });

test("all pages precede inventory, which precedes bounded deletion with distinct outcomes", async t => {
	const calls = [];
	const statuses = [200, 202, 404, 409, 403];
	t.mock.method(globalThis, "fetch", async (url, options) => {
		assert.equal(options.redirect, "manual"); // Workers supports manual or follow.
		const { pathname, searchParams } = new URL(url);
		const page = searchParams.get("page_token");
		if (options.method === "DELETE") {
			calls.push(pathname.split("/").at(-1));
			return new Response("sensitive", { status: statuses.shift() });
		}
		calls.push(page);
		return page ? listing([snapshot("current", 40)]) : listing(Array.from({ length: 6 }, (_, i) => snapshot("old" + i, 16 + i)), "page/+");
	});
	const report = await cleanUp(config, async () => { calls.push("inventory"); return ["current"]; }, now);
	assert.deepEqual(calls, [null, "page/+", "inventory", "old0", "old1", "old2", "old3", "old4"]);
	assert.deepEqual(report, { status: "failed", startedAt: now, stage: "delete", httpStatus: 403,
		eligible: 6, deleted: 1, freedBytes: 1000, pending: 1, waiting: 1, missing: 1, failed: 1 });
});

test("cleanup stops before deletion on any incomplete inventory or Cloudflare listing", async t => {
	let deletes = 0;
	let list;
	t.mock.method(globalThis, "fetch", async (_, options) => {
		if (options.method === "DELETE") deletes++;
		return list();
	});
	for (list of [
		() => new Response("sensitive", { status: 403 }),
		() => Response.json({ success: false, result: all, result_info: { per_page: 1000 } }),
		() => Response.json({ success: true, result_info: { per_page: 1000 } }),
		() => Response.json({ success: true, result: all }),
		() => listing(all, "same"),
		() => listing([...all, all[0]]),
		() => listing([...all, snapshot("orphan", 25, "absent")]),
		() => listing([...all, snapshot("cycle", 25, "loop"), snapshot("loop", 25, "cycle")]),
		() => listing([...all, { ...all[0], id: "../wrong" }]),
		() => listing([...all, { ...snapshot("bad", 20), created_at: "invalid" }]),
	]) {
		const report = await cleanUp(config, async () => ["latest"], now);
		assert.equal(report.status, "failed");
		assert.equal(report.deleted, 0);
		assert.doesNotMatch(JSON.stringify(report), /sensitive/);
	}
	let page = 0;
	list = () => page++ ? new Response(null, { status: 500 }) : listing(all, "next");
	const report = await cleanUp(config, async () => ["latest"], now);
	assert.equal(report.stage, "list");
	assert.equal(report.httpStatus, 500);
	list = () => listing(all);
	for (const inventory of [async () => { throw new Error("sensitive"); }, async () => ["latest", "unknown"]]) {
		const report = await cleanUp(config, inventory, now);
		assert.equal(report.stage, "inventory");
		assert.doesNotMatch(JSON.stringify(report), /sensitive/);
	}
	assert.equal(deletes, 0);
});

test("the 200 deletion limit defers remaining disks and keeps a network failure's partial counts", async t => {
	let attempts = 0;
	const disks = Array.from({ length: 202 }, (_, i) => snapshot("disk" + i, 40));
	t.mock.method(globalThis, "fetch", async (_, options) => {
		if (!options.method) return listing(disks);
		if (++attempts === 202) throw new Error("sensitive");
		return new Response(null, { status: 204 });
	});
	const first = await cleanUp(config, async () => ["disk0"], now);
	assert.equal(first.status, "ok");
	assert.equal(first.eligible, 201);
	assert.equal(first.deleted, 200);
	const second = await cleanUp(config, async () => ["disk0"], now);
	assert.equal(second.status, "failed");
	assert.equal(second.deleted, 1);
	assert.equal(second.failed, 1);
	assert.doesNotMatch(JSON.stringify(second), /sensitive/);
});
