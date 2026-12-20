import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CLAUDE_HISTORY, CLAUDE_TITLE, claudeCommand, claudeInput } from "../src/claudeTurn.ts";

function home(t) {
	const dir = mkdtempSync(join(tmpdir(), "claude-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("Claude forks only the pinned native prefix and refuses rewritten history", t => {
	const dir = home(t);
	const project = join(dir, ".claude/projects/-agent");
	mkdirSync(project, { recursive: true });
	const file = id => join(project, id + ".jsonl");
	const history = (...args) => execFileSync(process.execPath, ["--input-type=module", "-", ...args], {
		env: { HOME: dir }, encoding: "utf8", input: CLAUDE_HISTORY,
	}).trim();
	const id = crypto.randomUUID();
	const first = '{"type":"assistant","content":"🐝"}\n';
	writeFileSync(file(id), first);
	const point = history(id);
	appendFileSync(file(id), '{"type":"assistant","content":"later"}\n');
	const fork = history(id, point);
	assert.notEqual(fork, id);
	assert.equal(readFileSync(file(fork), "utf8"), first);
	assert.equal(history(fork), point);
	assert.match(readFileSync(file(id), "utf8"), /later/);
	writeFileSync(file(id), first.replace("🐝", "🦋"));
	assert.throws(() => history(id, point));
	assert.throws(() => history("../private"));
});

test("Claude turns and titles restrict local file access and omit login diagnostics from the stream", t => {
	const dir = home(t);
	const url = "http://workspace.internal/" + crypto.randomUUID();
	const command = claudeCommand(undefined, dir, { model: "opus", effort: "high" }, url, { cpu: 2, memory: 8 }, "schedule");
	for (const args of [CLAUDE_TITLE, command]) {
		assert.ok(args.includes("--restricted") && args.includes("--strict-mcp-config"));
		assert.equal(args[args.indexOf("--tools") + 1], "");
		assert.ok(!args.includes("bypassPermissions"));
	}
	assert.ok(!CLAUDE_TITLE.includes("--mcp-config"));
	assert.match(command[command.indexOf("--system-prompt") + 1], /scheduled run/);
	writeFileSync(join(dir, "input"), claudeInput("hi"));
	writeFileSync(join(dir, "claude"), `#!/usr/bin/env node
console.error("private stderr");
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "abc", plugin: "private" }));
console.log(JSON.stringify({ type: "auth_status", output: "private" }));
console.log(JSON.stringify({ type: "assistant", error: "authentication_failed", message: "private" }));
console.log(JSON.stringify({ type: "result", is_error: true, result: "private" }));`, { mode: 0o700 });
	const result = spawnSync("bash", ["-c", 'exec "$@" < input', "turn", ...command], {
		cwd: dir, env: { HOME: dir, PATH: dir + ":" + process.env.PATH }, encoding: "utf8", timeout: 5000,
	});
	assert.equal(result.status, 11);
	assert.doesNotMatch(result.stdout + result.stderr, /private/);
	assert.deepEqual(result.stdout.trim().split("\n").map(line => JSON.parse(line)), [
		{ type: "system", subtype: "init", session_id: "abc" }, { type: "result", is_error: true },
	]);
});
