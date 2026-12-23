import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { TINY } from "../src/tiny.ts";

function fixture(t: TestContext, timeout?: number) {
	const cwd = mkdtempSync(join(tmpdir(), "jobs-"));
	const root = join(cwd, "state");
	const script = TINY.replace("/var/lib/tiny-harness/jobs", root);
	assert.notEqual(script, TINY);
	writeFileSync(join(cwd, "tiny"), script, { mode: 0o755 });
	const env = { PATH: `${cwd}:/usr/bin:/bin`, HOME: cwd, JOB_TIMEOUT: timeout?.toString(), EXAMPLE: "two words" };
	function run(code: number, ...args: string[]) {
		const result = spawnSync("tiny", ["job", ...args], { cwd, env, encoding: "utf8", timeout: 4000 });
		assert.ifError(result.error);
		assert.equal(result.status, code, result.stderr || result.stdout);
		return (result.stdout || result.stderr).trimEnd();
	}
	t.after(() => {
		try { run(0, "stop", "--all"); } finally { rmSync(cwd, { recursive: true, force: true }); }
	});
	return { cwd, root, env, run, start: (command: string) => run(0, "start", command) };
}

test("a job masks a split project secret in its saved tail, even after rotation", (t) => {
	const { env, start, run } = fixture(t);
	env.TINY_INTERNAL_SECRET_NAMES = "EXAMPLE";
	const id = start('printf "%s" "${EXAMPLE:0:4}"; sleep 0.4; echo "${EXAMPLE:4}" >&2');
	env.EXAMPLE = "replacement";
	assert.equal(run(0, "wait", id), `${id}: exit 0\n[redacted]`);
});

test("a job inherits cwd and environment, combines output and saves its actual exit code", (t) => {
	const { cwd, start, run } = fixture(t);
	const id = start('pwd; echo "$EXAMPLE" >&2; exit 23');
	assert.match(id, /^[0-9a-f]+$/);
	const result = `${id}: exit 23\n${cwd}\ntwo words`;
	assert.equal(run(23, "wait", id), result);
	assert.equal(run(0, "status", id), result);
	assert.equal(run(0, "stop", id), result);
	assert.equal(run(0, "status"), `${id}: exit 23`);
	assert.match(run(1, "wait", id, "nan"), /seconds/);
	assert.match(run(1, "stop", ".."), /Unknown job/);
	const killed = start("kill -TERM $$");
	assert.equal(run(143, "wait", killed), `${killed}: exit 143`);
});

test("wake reports a job that already ended instead of arming a wait", (t) => {
	const { start, run } = fixture(t);
	const id = start("echo ready; exit 3");
	run(3, "wait", id);
	assert.equal(run(3, "wake", id), `Already ended. Continue now.\n${id}: exit 3\nready`);
	assert.match(run(1, "wake", "123456789abc"), /Unknown job/);
});

test("start detaches; a wait can expire without cancelling, and a restored disk has no live jobs", (t) => {
	const { root, start, run } = fixture(t);
	const id = start("echo ready; sleep 8");
	assert.equal(run(124, "wait", id, "1"), `${id}: running\nready`);
	const copy = "123456789abc";
	cpSync(join(root, id), join(root, copy), { recursive: true });
	assert.equal(run(125, "wait", copy), `${copy}: lost\nready`);
	assert.equal(run(0, "stop", copy), `${copy}: lost\nready`);
	assert.equal(run(0, "status", id), `${id}: running\nready`);
});

test("stop kills a command and its children, not another job; stop --all cancels the rest", (t) => {
	const { start, run } = fixture(t);
	const first = start("sleep 8 & echo $!; wait");
	const second = start("sleep 8");
	const third = start("sleep 8");
	assert.equal(new Set([first, second, third]).size, 3);
	const output = run(124, "wait", first, "1");
	const child = output.split("\n")[1];
	assert.match(child, /^\d+$/);
	assert.equal(run(0, "stop", first), `${first}: cancelled\n${child}`);
	assert.equal(run(130, "wait", first), `${first}: cancelled\n${child}`);
	// A killed orphan can still be a zombie before PID 1 collects it.
	const state = spawnSync("ps", ["-o", "state=", "-p", child], { encoding: "utf8" });
	assert.match(state.stdout.trim(), /^Z?$/);
	assert.equal(run(0, "status", second), `${second}: running`);
	run(0, "stop", "--all");
	for (const id of [second, third]) assert.equal(run(130, "wait", id), `${id}: cancelled`);
});

test("the job deadline is distinct from a wait expiring or an ordinary exit 124", (t) => {
	const { start, run } = fixture(t, 1);
	const id = start("echo working; exec >/dev/null 2>&1; sleep 8");
	assert.equal(run(124, "wait", id), `${id}: timed out\nworking`);
	const other = start("exit 124");
	assert.equal(run(124, "wait", other), `${other}: exit 124`);
});

test("bounded logs retain the end, inherited output pipes don't hold completion open, and history is pruned", (t) => {
	const { root, start, run } = fixture(t);
	mkdirSync(root);
	for (let i = 0; i < 32; i++) mkdirSync(join(root, i.toString(16).padStart(12, "0")));
	const id = start("echo earlier; head -c 2000000 /dev/zero | tr '\\0' x; echo done; sleep 8 &");
	assert.equal(run(0, "wait", id), `${id}: exit 0\n${"x".repeat(8192 - 5)}done`);
	assert.ok(statSync(join(root, id, "output")).size < 9000);
	assert.equal(readdirSync(root).length, 32);
});
