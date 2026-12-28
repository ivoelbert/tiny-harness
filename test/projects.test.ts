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

test("projects accept only known machines and ignore legacy setup scripts", () => {
	for (const machine of [null, 1, "standard-5", "constructor", "__proto__"]) {
		assert.ok("error" in parseProject({ name: "tools", machine }));
	}
	const settings = { name: "tools", machine: "standard-3", setup: "npm ci" };
	const data = parseProject(settings);
	assert.ok(!("error" in data));
	assert.ok(!("setup" in data));
	assert.equal(data.machine, settings.machine);
});

test("an emblem is four digits, and a project without one says nothing of it", () => {
	assert.equal((parseProject({ name: "tools", emblem: "0427" }) as { emblem?: string }).emblem, "0427");
	assert.ok(!("emblem" in parseProject({ name: "tools" })));
	for (const emblem of [null, "", 1234, "123", "12345", "12a4", "1234\n"]) assert.ok("error" in parseProject({ name: "tools", emblem }));
});

test("an icon is a PNG of one size, and removing it differs from saying nothing", () => {
	const png = (width = 256, height = 256, bytes = 60) => {
		const data = Buffer.alloc(24 + bytes + 12);
		data.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
		data.writeUInt32BE(width, 16);
		data.writeUInt32BE(height, 20);
		data.set([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82], data.length - 12);
		return data.toString("base64");
	};
	const parse = image => parseProject({ name: "tools", image }) as { image?: string | null; error?: string };
	for (const bytes of [60, 61, 62]) assert.equal(parse(png(256, 256, bytes)).image, png(256, 256, bytes));
	assert.equal(parse(null).image, null);
	assert.ok(!("image" in parse(undefined)));
	// The version is the Worker's to give.
	assert.ok(!("icon" in parseProject({ name: "tools", icon: "abc" })));
	const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'></svg>").toString("base64");
	for (const bad of ["", 1, {}, "iVBORw0KGgo=", svg, png().slice(4), png().slice(0, -4), png() + "\n", png(20_000, 20_000), png(256, 255), png(256, 256, 400_000)]) assert.match(parse(bad).error!, /icon/);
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
