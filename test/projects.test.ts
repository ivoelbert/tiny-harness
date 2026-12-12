import assert from "node:assert/strict";
import { test } from "node:test";
import { parseProject, parseSession, startingPoint, validBranch } from "../src/projects.ts";

test("a project needs only a name and grants no connections by default", () => {
	assert.deepEqual(parseProject({ name: "  rueda " }), {
		name: "rueda", repo: "", branch: "main", instructions: "", connections: [], model: "opus", effort: "high", favorite: false, archived: false,
	});
	for (const bad of [null, {}, { name: " " }, { name: "NO PROJECT" }, { name: "a".repeat(65) }, { name: "g3", model: "other" }, { name: "g3", instructions: "a\0b" }]) {
		assert.ok("error" in parseProject(bad));
	}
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
	const data = parseProject({ name: "tiny-harness", repo: "ivoelbert/tiny-harness", instructions: "Read docs/design.md", connections: ["github", "github"] });
	assert.ok(!("error" in data));
	const project = { ...data, id: "a" };
	const first = startingPoint(project, { projectId: "a" });
	const second = startingPoint(project, { projectId: "a", branch: "new/sidebar", connections: [] });
	project.connections.push("slack");
	project.instructions = "New defaults";
	assert.deepEqual(first, { repo: "ivoelbert/tiny-harness", branch: "main", instructions: "Read docs/design.md", connections: ["github"] });
	assert.deepEqual(second, { ...first, branch: "new/sidebar", connections: [] });
});

test("legacy opt-outs and project opt-ins are distinct even for empty lists", () => {
	assert.equal(parseSession({})?.projectId, null);
	assert.deepEqual(parseSession({ off: ["github"] })?.off, ["github"]);
	assert.deepEqual(parseSession({ projectId: "a", connections: [] })?.connections, []);
	for (const invalid of [{ connections: [] }, { projectId: "a", off: [] }, { projectId: "a", connections: [1] }, { model: "opus" }, { projectId: "" }]) {
		assert.equal(parseSession(invalid), undefined);
	}
});
