import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { GEMINI_TITLE, LOGIN, NEON_TURN, PASTE } from "../src/privateGemini.ts";

function fixture(t, script: string) {
	const dir = mkdtempSync(join(tmpdir(), "gemini-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(join(dir, "agy"), script, { mode: 0o700 });
	return { cwd: dir, env: { HOME: dir, PATH: `${dir}:${process.env.PATH}` }, encoding: "utf8", timeout: 5000 } as const;
}

test("Antigravity setup passes the code only on stdin, checks status and removes login output before saving", t => {
	const options = fixture(t, `#!/bin/bash
set -eu
case "$*" in
  "login --no-browser")
    echo "Sign in at https://accounts.google.com/test"
    read -r code
    echo "diagnostic $code" >&2
    test "$code" = "fixture-code" && touch signed-in
    ;;
  "login --status") echo "private"; test -f signed-in ;;
  *) exit 1 ;;
esac`);
	const login = join(options.cwd, "login");
	const run = (script: string, input = "") => execFileSync("bash", ["-c",
		script.replace("bash /opt/install-agy.sh", "true").replaceAll("/tmp/login", login)], { ...options, input });
	assert.equal(run(LOGIN).trim(), "https://accounts.google.com/test");
	assert.equal(existsSync(join(login, "out")), false);
	assert.equal(run(PASTE, "fixture-code\n"), "");
	assert.equal(existsSync(login), false);
});

test("Antigravity turns and titles keep extra credits disabled and omit CLI diagnostics", t => {
	const options = fixture(t, `#!/usr/bin/env node
const args = process.argv.slice(2);
const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
if (settings.useG1Credits !== false) process.exit(1);
console.error("private diagnostic");
console.log(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "done", duration_seconds: 1, private: "account data" } }));`);
	const run = (...args: string[]) => execFileSync(process.execPath, ["--input-type=module", "-e", ...args], {
		...options, input: JSON.stringify({ prompt: "prompt", text: "hello" }),
	});
	assert.equal(run(GEMINI_TITLE).trim(), "done");
	assert.deepEqual(JSON.parse(run(NEON_TURN, resolve("scripts/neon-turn.mjs"), options.cwd, "high", "url", "")),
		{ type: "tiny.result", result: "done", durationMs: 1000 });
});
