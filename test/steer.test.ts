import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { CLAUDE_TURN, claudeInput } from "../src/claudeTurn.ts";
import { CODEX_CLIENT, CODEX_TURN } from "../src/privateCodex.ts";
import { NEON_TURN } from "../src/privateGemini.ts";
import { STEER } from "../src/process.ts";

function turn(t) {
	const dir = mkdtempSync(join(tmpdir(), "steer-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	// From a file, because a duplicate ends the script before it reads, and a pipe would then fail now and then.
	const steer = (id, text, images = []) => {
		writeFileSync(join(dir, "sent"), JSON.stringify({ id, text, images }));
		execFileSync("bash", ["-c", STEER, "agent", dir, id], { stdio: [openSync(join(dir, "sent"), "r"), "pipe", "pipe"] });
	};
	const run = (...args) => execFileSync(process.execPath, ["--input-type=module", "-e", ...args], {
		cwd: dir, env: { PATH: `${dir}:${process.env.PATH}`, HOME: dir }, timeout: 5000,
		input: JSON.stringify({ dir, prompt: "prompt", text: "initial" }), encoding: "utf8",
	}).trim().split("\n").map(line => JSON.parse(line));
	return { dir, steer, run };
}

test("Claude reads a follow-up from the running turn's file and forwards only its receipt", t => {
	const { dir } = turn(t);
	writeFileSync(join(dir, "input"), claudeInput("initial"));
	writeFileSync(join(dir, "claude"), `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const event = JSON.parse(line);
  if (event.message.content === "initial") return appendFileSync("input", ${JSON.stringify(claudeInput("correction", undefined, "later"))});
  console.log(JSON.stringify({ ...event, isReplay: true }));
  console.log(JSON.stringify({ type: "result", result: "done" }));
});
`, { mode: 0o700 });
	const output = execFileSync("bash", ["-c", 'exec node --input-type=module -e "$1" input < input', "turn", CLAUDE_TURN], {
		cwd: dir, env: { PATH: `${dir}:${process.env.PATH}` }, timeout: 5000, encoding: "utf8",
	});
	assert.deepEqual(output.trim().split("\n").map(line => JSON.parse(line)), [{ type: "tiny.delivered", id: "later" }, { type: "result", result: "done" }]);
});

for (const accepted of [true, false]) test(`Codex waits for a ${accepted ? "successful" : "rejected"} steer racing completion`, t => {
	const { steer, run } = turn(t);
	steer("second", "also", ["abc"]);
	steer("third", "too late");
	const events = run(`
import assert from "node:assert/strict";
globalThis.Socket = class {
  static OPEN = 1;
  readyState = 1;
  constructor() { queueMicrotask(() => this.onopen()); }
  close() {}
  send(line) {
    const { id, params } = JSON.parse(line);
    const reply = data => queueMicrotask(() => this.onmessage({ data: JSON.stringify(data) }));
    const turn = { id: "active", status: "completed" };
    if (id === "turn/steer") {
      assert.deepEqual(params, { threadId: "thread", expectedTurnId: "active", input: [
        { type: "image", url: "data:image/jpeg;base64,abc" }, { type: "text", text: "also" },
      ] });
      const usage = rateLimits => reply({ method: "account/rateLimits/updated", params: { rateLimits } });
      const primary = { windowDurationMins: 300, usedPercent: 37 };
      usage({ limitId: "other", primary });
      usage({ limitId: "codex", credits: { balance: "private" }, primary });
      usage({ secondary: { windowDurationMins: 10080, usedPercent: 0 } });
      usage({ primary });
      reply({ method: "item/agentMessage/delta", params: { threadId: "sibling", turnId: turn.id, delta: "private" } });
      reply({ method: "item/completed", params: { threadId: "thread", turnId: turn.id, item: { type: "agentMessage", text: "answer" } } });
      reply({ method: "turn/completed", params: { threadId: "thread", turn } });
      reply(${accepted} ? { id, result: { turnId: turn.id } } : { id, error: { message: "No active turn" } });
    } else if (id) reply({ id, result: { thread: { id: "thread" }, turn } });
  }
};
${CODEX_TURN.replace(CODEX_CLIENT, "")}`, "endpoint", "model", "high", "url");
	assert.doesNotMatch(JSON.stringify(events), /private/);
	assert.deepEqual(events.filter(e => e.type === "tiny.usage").map(e => e.windows), [
		{ five_hour: { utilization: 0.37 } },
		{ five_hour: { utilization: 0.37 }, seven_day: { utilization: 0 } },
	]);
	assert.deepEqual(events.filter(e => e.type === "tiny.delivered"), accepted ? [{ type: "tiny.delivered", id: "second" }] : []);
	assert.equal(events.at(-1).result, "answer");
});

test("Neon injects each queued message once, not a late arrival after the last invocation", t => {
	const { dir, steer, run } = turn(t);
	steer("b", "second");
	steer("a", "third");
	steer("b", "duplicate");
	writeFileSync(join(dir, "agy"), `#!/usr/bin/env node
const { execSync } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const emit = data => console.log(JSON.stringify(data));
emit({ event: "init", conversation_id: "chat" });
const [{ command }] = require("./.agents/hooks.json").tiny.PreInvocation;
const invoke = conversationId => JSON.parse(execSync(command, { input: JSON.stringify({ conversationId, rootConversationId: "chat" }) })).injectSteps;
const steps = [invoke("child"), invoke("chat"), invoke("chat")];
writeFileSync("steer-0000000002-c", JSON.stringify({ id: "c", text: "late" }));
emit({ event: "result", result: { status: "SUCCESS", response: steps, duration_seconds: 1 } });
`, { mode: 0o700 });
	const events = run(NEON_TURN, resolve("scripts/neon-turn.mjs"), dir, "high", "url", "chat");
	assert.deepEqual(events.find(e => e.type === "tiny.result").result, [null, [{ userMessage: "second" }, { userMessage: "third" }], []]);
	assert.deepEqual(events.filter(e => e.type === "tiny.delivered").map(e => e.id), ["b", "a"]);
});
