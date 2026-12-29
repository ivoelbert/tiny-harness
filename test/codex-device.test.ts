import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CODEX_CLIENT, CODEX_DEVICE } from "../src/privateCodex.ts";

test("the private Codex client accepts only its device completion and emits no CLI diagnostics", t => {
	const dir = mkdtempSync(join(tmpdir(), "codex-device-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const run = (mode: string) => {
		const file = join(dir, mode);
		const output = execFileSync(process.execPath, ["--input-type=module", "-e", `
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const mode = process.argv[3];
globalThis.Socket = class {
  constructor() { queueMicrotask(() => this.onopen()); }
  close() { this.onclose(); }
  send(line) {
    const { id, method, params } = JSON.parse(line);
    const reply = data => this.onmessage({ data: JSON.stringify(data) });
    if (method === "initialize") return reply({ id, result: {} });
    if (method === "initialized") return;
    assert.equal(method, "account/login/start");
    assert.deepEqual(params, { type: "chatgptDeviceCode" });
    reply({ id, result: { type: "chatgptDeviceCode", loginId: "private",
      verificationUrl: mode === "url" ? "https://untrusted.test/" : "https://auth.openai.com/codex/device",
      userCode: mode === "code" ? "private token" : "DEMO-12345" } });
    if (mode === "url" || mode === "code") return;
    const complete = (loginId, success) => reply({ method: "account/login/completed", params: { loginId, success, error: "private" } });
    complete("other", true);
    assert.equal(readFileSync(process.argv[2], "utf8"), "DEMO-12345");
    complete("private", mode === "success");
  }
};
${CODEX_DEVICE.replace(CODEX_CLIENT, "")}`, "endpoint", file, mode], { timeout: 3000, encoding: "utf8" });
		assert.equal(output, "");
		return readFileSync(file, "utf8");
	};
	assert.equal(run("success"), "approved");
	for (const mode of ["error", "url", "code"]) assert.equal(run(mode), "failed");
});
