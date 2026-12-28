import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import { TINY } from "../src/tiny.ts";

async function fixture(t: TestContext) {
	const root = mkdtempSync(join(tmpdir(), "mac-"));
	const workspace = join(root, "workspace");
	const cwd = join(workspace, "app");
	const mirror = join(root, "mirror");
	mkdirSync(cwd, { recursive: true });
	const env = { PATH: `${root}:${process.env.PATH}`, HOME: root, GIT_CONFIG_NOSYSTEM: "1" };
	const calls: string[] = [];
	// What the harness answers about a command that is still running, in order.
	const waits: { status: number; body: string }[] = [];
	const file = Buffer.from([0xff, 0, 10, 0x80]);
	const remote = "/tmp/a + #&?©.png";
	const server = createServer(async (req, res) => {
		const call = `${req.method} ${req.url}`;
		calls.push(call);
		if (call === "POST /run") {
			// Replace the whole mirror before running the command, as the gateway does.
			const input = await buffer(req);
			rmSync(mirror, { recursive: true, force: true });
			mkdirSync(mirror);
			execFileSync("tar", ["-xzf", "-"], { cwd: mirror, input });
			const command = Buffer.from(req.headers["x-mac-command"] as string, "base64").toString();
			const { status, stdout, stderr } = spawnSync("sh", ["-c", command], { cwd: mirror, env, encoding: "utf8" });
			res.setHeader("Content-Type", "application/json");
			res.end(JSON.stringify(waits.length ? { running: "a-run" } : { exitCode: status, stdout, stderr }));
		} else if (call === "GET /run/a-run") {
			const { status, body } = waits.shift()!;
			res.writeHead(status).end(body);
		} else if (call === `GET /file?path=${encodeURIComponent(remote)}`) {
			res.end(file);
		} else if (call.endsWith(" /preview")) {
			if (req.method === "POST") calls.push((await buffer(req)).toString());
			const { status, body } = waits.shift()!;
			res.writeHead(status).end(body);
		} else if (call === "POST /stop") {
			res.end("Stopped.\n");
		} else if (call === "POST /request") {
			assert.equal((await buffer(req)).length, 0);
			res.end("Requested.\n");
		} else {
			res.writeHead(404).end("File not found.\n");
		}
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => {
		server.close();
		rmSync(root, { recursive: true, force: true });
	});
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	const script = TINY.replace("/workspace", workspace).replace("service + '.internal'", `'127.0.0.1:${address.port}'`);
	writeFileSync(join(root, "tiny"), script, { mode: 0o755 });
	function mac(code: number, ...args: string[]) {
		return new Promise<{ stdout: Buffer; stderr: string }>((resolve, reject) => {
			execFile("tiny", ["mac", ...args], { cwd, env, encoding: "buffer", timeout: 10000 }, (err, stdout, stderr) => {
				if ((err ? err.code : 0) !== code) reject(err ?? new Error(`Expected exit ${code}, got 0`));
				else resolve({ stdout, stderr: stderr.toString() });
			});
		});
	}
	return { root, workspace, cwd, mirror, calls, waits, mac, file, remote, git: (...args: string[]) => execFileSync("git", args, { cwd: workspace, env }) };
}

test("mac run sends the working tree from the root and returns both streams and the shell status", async (t) => {
	const { root, workspace, cwd, mirror, mac, git } = await fixture(t);
	git("init", "-q");
	writeFileSync(join(workspace, "build"), "#!/bin/sh\necho original\n", { mode: 0o755 });
	writeFileSync(join(workspace, ".gitignore"), "*.log\n");
	for (const dir of ["node_modules", ".amp", "old"]) {
		mkdirSync(join(cwd, dir));
		writeFileSync(join(cwd, dir, "private"), "excluded");
	}
	writeFileSync(join(cwd, ".env.local"), "excluded");
	writeFileSync(join(workspace, ".env"), "excluded");
	git("add", ".");
	rmSync(join(cwd, "old"), { recursive: true });
	writeFileSync(join(root, "private"), "outside");
	symlinkSync(root, join(cwd, "old"));
	symlinkSync(join(root, "private"), join(cwd, "link"));
	writeFileSync(join(cwd, "debug.log"), "ignored");
	writeFileSync(join(workspace, "build"), "#!/bin/sh\nprintf edited\n");
	const name = "--new file\n雪";
	writeFileSync(join(cwd, name), "new");
	const result = await mac(23, "run", "./build\nprintf 'échec' >&2; exit 23");
	assert.equal(result.stdout.toString(), "edited");
	assert.equal(result.stderr, "échec");
	assert.deepEqual(readdirSync(mirror, { recursive: true }).sort(), [".gitignore", "app", `app/${name}`, "build"]);
	assert.equal(readFileSync(join(mirror, "app", name), "utf8"), "new");
	rmSync(join(workspace, "build"));
	await mac(0, "run", "test ! -e build");
	assert.equal(readFileSync(join(mirror, "app", name), "utf8"), "new");
});

test("mac run waits for a long command through a lost answer, and ends when the Mac has stopped", async (t) => {
	const { calls, waits, mac } = await fixture(t);
	const running = { status: 200, body: JSON.stringify({ running: "a-run" }) };
	waits.push(running, { status: 502, body: "Lost contact with the Mac." }, running, { status: 200, body: JSON.stringify({ exitCode: 3, stdout: "built", stderr: "" }) });
	assert.equal((await mac(3, "run", "true")).stdout.toString(), "built");
	assert.deepEqual(calls, ["POST /run", ...Array(4).fill("GET /run/a-run")]);
	waits.push(running, { status: 409, body: "The Mac stopped before the command ended." });
	assert.equal((await mac(1, "run", "true")).stderr, "tiny mac: The Mac stopped before the command ended.\n");
	assert.equal(waits.length, 0);
});

test("a standalone workspace honors nested ignore files without creating a repository", async (t) => {
	const { workspace, cwd, mirror, mac } = await fixture(t);
	writeFileSync(join(cwd, ".gitignore"), "out\n");
	writeFileSync(join(cwd, "out"), "ignored");
	writeFileSync(join(cwd, "main.swift"), "source");
	await mac(0, "run", "test -f app/main.swift");
	assert.deepEqual(readdirSync(join(mirror, "app")).sort(), [".gitignore", "main.swift"]);
	assert.equal(existsSync(join(workspace, ".git")), false);
});

test("mac get writes raw bytes to stdout or a caller-relative path; errors leave that path intact", async (t) => {
	const { cwd, mac, remote, file } = await fixture(t);
	assert.deepEqual((await mac(0, "get", remote)).stdout, file);
	assert.equal((await mac(0, "get", remote, "shot.png")).stdout.length, 0);
	const missing = await mac(1, "get", "/tmp/missing", "shot.png");
	assert.equal(missing.stderr, "tiny mac: File not found.\n");
	assert.equal(missing.stdout.length, 0);
	assert.deepEqual(readFileSync(join(cwd, "shot.png")), file);
	assert.equal((await mac(0, "stop")).stdout.toString(), "Stopped.\n");
});

test("mac request asks for access without archiving or uploading project files", async (t) => {
	const { workspace, calls, mac } = await fixture(t);
	writeFileSync(join(workspace, ".git"), "invalid git file"); // Archiving this checkout would fail.
	assert.equal((await mac(0, "request")).stdout.toString(), "Requested.\n");
	assert.deepEqual(calls, ["POST /request"]);
});

test("mac preview waits until the app can be seen, and says why it can't", async (t) => {
	const { calls, waits, mac } = await fixture(t);
	const starting = { status: 200, body: JSON.stringify({ state: "starting", log: "" }) };
	waits.push(starting, starting, { status: 200, body: JSON.stringify({ state: "live", name: "iPhone 17 Pro" }) });
	assert.match((await mac(0, "preview")).stdout.toString(), /^iPhone 17 Pro is live/);
	assert.deepEqual(calls.splice(0), ["POST /preview", "{}", "GET /preview", "GET /preview"]);
	waits.push({ status: 409, body: "No simulator is booted." });
	assert.equal((await mac(1, "preview", "--app", "My App")).stderr, "tiny mac: No simulator is booted.\n");
	assert.deepEqual(calls.splice(0), ["POST /preview", '{"app": "My App"}']);
	await mac(2, "preview", "--app");
	assert.deepEqual(calls, []);
});

test("mac rejects malformed commands and oversized UTF-8 or compressed payloads before sending", async (t) => {
	const { cwd, calls, mac } = await fixture(t);
	assert.match((await mac(2, "run", "echo", "hello")).stderr, /tiny mac --help/);
	assert.match((await mac(1, "run", "é".repeat(4097))).stderr, /8192 bytes/);
	writeFileSync(join(cwd, "large.bin"), randomBytes(32 * 1024 * 1024));
	assert.match((await mac(1, "run", "true")).stderr, /32 MiB/);
	assert.deepEqual(calls, []);
});
