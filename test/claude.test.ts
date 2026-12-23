import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CLAUDE_CHECK, CLAUDE_HISTORY, CLAUDE_LOGIN, CLAUDE_TITLE, claudeCommand, claudeInput } from "../src/claudeTurn.ts";

function home(t) {
	const dir = mkdtempSync(join(tmpdir(), "claude-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("only the Claude Code link leaves setup and a successful first-party login leaves no input or output behind", t => {
	const dir = home(t);
	const tool = (name, script) => writeFileSync(join(dir, name), "#!/bin/bash\n" + script, { mode: 0o700 });
	tool("curl", "exit 0");
	tool("ttyd", "exit 0");
	tool("claude", `
case "$*" in
  "auth login")
    echo "private diagnostic"
    echo "https://claude.ai/oauth/authorize?test"
    read -r line
    echo "private $line"
    test "$line" = "demo#test" ;;
  "auth status") echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}' ;;
  *) exit 1 ;;
esac`);
	const run = (script: string) => execFileSync("bash", ["-c", script, "login", "/test"], {
		cwd: dir, env: { HOME: dir, XDG_RUNTIME_DIR: dir, PATH: dir + ":" + process.env.PATH }, encoding: "utf8", timeout: 5000,
	});
	assert.equal(run(CLAUDE_LOGIN).trim(), "https://claude.ai/oauth/authorize?test");
	assert.equal(existsSync(join(dir, "link")), false);
	assert.ok(lstatSync(join(dir, "input")).isFIFO());
	assert.equal(run(CLAUDE_CHECK).trim(), "pending");
	assert.equal(run(`echo "demo#test" > input
until test -f signed-in; do sleep 0.01; done
${CLAUDE_CHECK}`), "");
	assert.equal(existsSync(join(dir, "input")), false);
	assert.equal(run(CLAUDE_CHECK).trim(), "pending");
});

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
	// The CLI must outlast the shell's own 110-second limit, or it drops a call that is still running.
	assert.ok(JSON.parse(command[command.indexOf("--mcp-config") + 1]).mcpServers.tiny.timeout > 125_000);
	assert.equal(command[command.indexOf("--model") + 1], "claude-opus-5-6");
	assert.equal(CLAUDE_TITLE[CLAUDE_TITLE.indexOf("--model") + 1], "claude-haiku-5-5");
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
