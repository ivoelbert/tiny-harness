import assert from "node:assert/strict";
import { test } from "node:test";
import { deletable, type Snapshot } from "../src/snapshots.ts";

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
	assert.deepEqual(deletable(all, ["latest", "not-listed-yet"], now).map((entry) => entry.id), ["leftover", "oldest-leftover"]);
});

test("deletable touches nothing when no session's snapshot is in the list", () => {
	// Without one, nothing says which application's snapshots belong to this harness.
	assert.deepEqual(deletable(all, [], now), []);
	assert.deepEqual(deletable(all, ["not-listed-yet"], now), []);
});
