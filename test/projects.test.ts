import assert from "node:assert/strict";
import { test } from "node:test";
import { connectionRegistry, parseProject, parseSession, startingPoint, validBranch } from "../src/projects.ts";

test("a project needs only a name and grants no connections by default", () => {
	assert.deepEqual(parseProject({ name: "  rueda ", model: "opus", instructions: "old", favorite: true, connections: ["github"] }), {
		name: "rueda", repo: "", branch: "main", accountCheckout: false, archived: false,
	});
	for (const bad of [null, {}, { name: " " }, { name: "NO PROJECT" }, { name: "a".repeat(65) }, { name: "g3", accountCheckout: "false" }]) {
		assert.ok("error" in parseProject(bad));
	}
});

test("projects accept only known machines and bounded Bash setup", () => {
	for (const machine of [null, 1, "standard-5", "constructor", "__proto__"]) {
		assert.ok("error" in parseProject({ name: "tools", machine }));
	}
	for (const setup of [null, {}, "echo\0", "x".repeat(8001)]) {
		assert.ok("error" in parseProject({ name: "tools", setup }));
	}
	const settings = { name: "tools", machine: "standard-3", setup: "#".repeat(8000) };
	const data = parseProject(settings);
	assert.ok(!("error" in data));
	assert.equal(data.setup, settings.setup);
	assert.equal(data.machine, settings.machine);
});

test("only GitHub owner/repo names and branch refs are starting points", () => {
	for (const repo of ["https://example.org/team/project", "owner/..", "team/repo/subdir", "owner/repo?query", "team/repo#ref"]) {
		assert.ok("error" in parseProject({ name: "project", repo }));
	}
	for (const branch of ["main", "fix/issue-42", "v1.2", "trabajo/mañana"]) assert.ok(validBranch(branch));
	for (const branch of [null, "", "HEAD", "-v", "@{1}", "main..dev", "a//b", "a/.git", "a/b.lock", "a b", "a\nb", "a~2", "a:b", "a\\b"]) {
		assert.ok(!validBranch(branch));
		assert.equal(parseSession({ projectId: "a", branch }), undefined);
	}
});

test("project sessions copy the starting point and can opt out of every connection", () => {
	const data = parseProject({ name: "tiny-harness", repo: "ivoelbert/tiny-harness", accountCheckout: true });
	assert.ok(!("error" in data));
	const project = { ...data, id: "a" };
	const first = startingPoint(project, { projectId: "a", connections: ["datadog", "datadog"] });
	const second = startingPoint(project, { projectId: "a", branch: "new/sidebar", connections: [] });
	project.branch = "develop";
	assert.deepEqual(first, { scope: "a", repo: "ivoelbert/tiny-harness", branch: "main", accountCheckout: true, connections: ["datadog"] });
	assert.deepEqual(second, { ...first, branch: "new/sidebar", connections: [] });
	assert.equal(connectionRegistry("alice"), "alice");
	assert.equal(new Set([connectionRegistry("alice", first.scope), connectionRegistry("alice", "b"), connectionRegistry("alice"), connectionRegistry("bob", first.scope)]).size, 4);
});

test("legacy opt-outs and project opt-ins are distinct even for empty lists", () => {
	assert.equal(parseSession({})?.projectId, null);
	assert.deepEqual(parseSession({ off: ["github"] })?.off, ["github"]);
	assert.deepEqual(parseSession({ projectId: "a", connections: [] })?.connections, []);
	for (const invalid of [{ connections: [] }, { projectId: "a", off: [] }, { projectId: "a", connections: [1] }, { model: "opus" }, { projectId: "" }]) {
		assert.equal(parseSession(invalid), undefined);
	}
});
