import assert from "node:assert/strict";
import { test } from "node:test";
import { changes } from "../.github/changes.mjs";

function selected(...paths: string[]) {
	return Object.entries(changes(paths)).filter(([, enabled]) => enabled).map(([name]) => name);
}

test("a PR only publishes the platforms that build its files", () => {
	for (const file of ["public/style.css", "src/index.ts", "Dockerfile.codex-home", "scripts/codex-turn.mjs", "wrangler.jsonc"]) {
		assert.deepEqual(selected(file), ["web", "checkWeb"]);
	}
	for (const file of ["Window/Sidebar.swift", "CodexLogin.swift", "codex-login.mjs", "Updater.swift"]) {
		assert.deepEqual(selected(`macos/TinyHarness/${file}`), ["mac", "checkMac"]);
	}
	assert.deepEqual(selected("macos/Phone/Home.swift"), ["phone", "checkPhone"]);
	assert.deepEqual(selected("macos/TinyHarness/Session/Transcript.swift"), ["mac", "phone", "checkMac", "checkPhone"]);
	assert.deepEqual(selected("macos/Core/API.swift"), ["mac", "phone", "checkCore", "checkMac", "checkPhone"]);
	assert.deepEqual(selected("macos/Phone/Home.swift", "public/app.js"), ["web", "phone", "checkWeb", "checkPhone"]);
});

test("tests, fixtures and release automation exercise checks without deploying", () => {
	assert.deepEqual(selected("README.md", "macos/AGENTS.md"), []);
	assert.deepEqual(selected("test/oauth.test.ts"), ["checkWeb"]);
	assert.deepEqual(selected("macos/CoreTests/AppTests.swift"), ["checkCore"]);
	assert.deepEqual(selected("macos/Fixtures/providers.json"), ["checkWeb", "checkCore"]);
	assert.deepEqual(selected(".github/workflows/ci.yml"), ["checkWeb", "checkCore", "checkMac", "checkPhone"]);
	assert.deepEqual(selected(".github/testflight.mjs"), ["checkWeb", "checkPhone"]);
});
