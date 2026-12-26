import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { INSTALL_TOOL, parseTool, toolsPrompt } from "../src/tools.ts";

const bun = { name: "Bun", version: "1.5.0", check: "bun --version", script: "install bun" };

test("a proposal pins a version and hides nothing from the person who reads its script", () => {
	assert.deepEqual(parseTool({ ...bun, script: "one\r\n\ttwo\n" }), { ...bun, script: "one\n\ttwo" });
	for (const name of ["C++", "Node.js", ".NET 9".slice(1), "Go"]) assert.ok("name" in parseTool({ ...bun, name }), name);
	for (const wrong of [
		{ name: "" }, { name: "-rf" }, { name: "Bun " }, { name: "x".repeat(41) }, { name: "Bun‮" },
		{ version: "latest" }, { version: "1 5" }, { version: undefined },
		{ check: " " }, { check: "a\nb" }, { check: "x".repeat(201) },
		{ script: "" }, { script: "x".repeat(4001) }, { script: "echo\0" }, { script: "echo ​" }, { script: "echo ‮" }, { script: "a\rb" },
		{ id: "mine" },
	]) assert.ok("error" in parseTool({ ...bun, ...wrong }), JSON.stringify(wrong));
	assert.ok("error" in parseTool(null));
});

test("installing leaves a mark only when the check passes in a new shell, and passes on no secrets", t => {
	const folder = mkdtempSync(join(tmpdir(), "tool-"));
	t.after(() => rmSync(folder, { recursive: true, force: true }));
	const installed = join(folder, "installed"), workspace = join(folder, "workspace"), made = join(folder, "made");
	mkdirSync(workspace);
	const script = INSTALL_TOOL.replaceAll("/usr/local/share/tiny-tools", installed).replaceAll("/workspace", workspace).replace(/rm -rf \/var.*/, ":");
	const run = (input: string, check = "true", seconds = "10", clean = "") =>
		spawnSync("bash", ["-c", script, "harness", "id-1", "Demo 1.0", check, seconds, clean], { input, encoding: "utf8", env: { ...process.env, SERVICE_KEY: "private" } });

	for (const [result, words] of [
		[run("echo why; false; echo unreachable"), /exited with 1\.\nwhy/],
		[run("true | false | true"), /exited with 1/],
		[run("export DEMO=1", 'test "$DEMO" = 1'), /failed in a new shell/],
		[run("sleep 5", "true", "1"), /ran out of time/],
		[run("env; false"), /HOME=\/root/],
	] as const) {
		assert.equal(result.status, 1);
		assert.match(result.stdout, words);
		assert.doesNotMatch(result.stdout, /private|unreachable/);
		assert.equal(existsSync(installed), false);
	}
	writeFileSync(join(workspace, "left"), "");
	assert.match(run("true", "true", "10", "clean").stdout, /left files in/);
	rmSync(join(workspace, "left"));
	const ok = run(`touch ${made}; cat`, `test -e ${made}`, "10", "clean");
	assert.equal(ok.status, 0, ok.stdout);
	assert.equal(readFileSync(join(installed, "id-1"), "utf8"), "Demo 1.0\n");
});

test("a new session hears which tools it has and which it still lacks", () => {
	const tools = [{ id: "a", ...bun }, { id: "b", ...bun, name: "Postgres", version: "17" }];
	assert.equal(toolsPrompt([], []), "");
	assert.equal(toolsPrompt(tools, ["a", "b"]), "This project's machines come with Bun 1.5.0 and Postgres 17.\n");
	assert.match(toolsPrompt(tools, ["a"]), /come with Bun 1\.5\.0\.\nThe project also uses Postgres 17, not on/);
});
