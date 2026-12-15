import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_WAIT_SECONDS, parseThread, parseThreadMessage, replyOf, waitSeconds } from "../src/threads.ts";

test("a thread needs a name and a prompt, and takes its session's model unless it names one", () => {
	assert.deepEqual(parseThread({ name: "  Fix   login ", prompt: " do it \n" }, { model: "sonnet", effort: "low" }), { name: "Fix login", prompt: "do it", model: "sonnet", effort: "low" });
	assert.deepEqual(parseThread({ name: "a", prompt: "b", effort: "max" }, { model: "sonnet", effort: "low" }), { name: "a", prompt: "b", model: "sonnet", effort: "max" });
	assert.deepEqual(parseThread({ name: "a", prompt: "b" }, {}), { name: "a", prompt: "b", model: "opus", effort: "high" });
	for (const bad of [null, [], "x", { prompt: "b" }, { name: "a" }, { name: " ", prompt: "b" }, { name: "a".repeat(81), prompt: "b" }, { name: "a", prompt: "b", model: "gpt" }, { name: "a", prompt: "b", projectId: "p" }]) {
		assert.ok("error" in parseThread(bad, {}), JSON.stringify(bad));
	}
	// A later message has no name to give.
	assert.deepEqual(parseThreadMessage({ prompt: "more" }, { model: "fable", effort: "xhigh" }), { prompt: "more", model: "fable", effort: "xhigh" });
	assert.ok("error" in parseThreadMessage({ name: "a", prompt: "more" }, {}));
});

test("a wait is at most what one command can sit through", () => {
	assert.equal(waitSeconds(null), 0);
	assert.equal(waitSeconds("abc"), 0);
	assert.equal(waitSeconds("-5"), 0);
	assert.equal(waitSeconds("30"), 30);
	assert.equal(waitSeconds("100000"), MAX_WAIT_SECONDS);
});

// Newest first, as the session reads its log.
const log = (...events: object[]) => events.reverse();
const user = { type: "harness.user", turn: 1, text: "go" };
const state = (running: boolean, started = true) => ({ running, started });

test("a thread's reply is the last turn's result, and its state how that turn ended", () => {
	assert.deepEqual(replyOf([], state(false, false)), { state: "idle", reply: null, error: null });
	assert.deepEqual(replyOf(log(user, { type: "assistant" }), state(true)), { state: "running", reply: null, error: null });
	assert.deepEqual(
		replyOf(log(user, { type: "result", result: "Pushed fix-login." }, { type: "harness.turn_end", exitCode: 0 }, { type: "harness.title", title: "x" }), state(false)),
		{ state: "done", reply: "Pushed fix-login.", error: null },
	);
	// An earlier turn's reply is not this turn's.
	const second = log(user, { type: "result", result: "old" }, { type: "harness.turn_end", exitCode: 0 }, user, { type: "harness.turn_end", exitCode: 143, stopped: true });
	assert.deepEqual(replyOf(second, state(false)), { state: "stopped", reply: null, error: null });
	// While the second turn runs, the first turn's reply is not offered as if it were new.
	assert.deepEqual(replyOf(log(user, { type: "result", result: "old" }, { type: "harness.turn_end", exitCode: 0 }, user), state(true)).reply, null);
	assert.deepEqual(replyOf(log(user, { type: "harness.turn_end", exitCode: null, error: "The turn did not start." }), state(false)), { state: "failed", reply: null, error: "The turn did not start." });
	assert.equal(replyOf(log(user, { type: "harness.turn_end", exitCode: 2 }), state(false)).error, "The turn ended with exit code 2.");
});

test("a background notification cannot hide or replace the answer", () => {
	const first = { type: "result", result: "The report is in findings.md." };
	const noise = Array(60).fill({ type: "tool_progress" });
	assert.deepEqual(replyOf(log(user, first, ...noise), state(true)), { state: "running", reply: first.result, error: null });
	const events = log(user, first, ...noise, { type: "result", result: "The wait timed out." }, { type: "harness.turn_end", exitCode: 0 });
	assert.deepEqual(replyOf(events, state(false)), { state: "done", reply: `${first.result}\n\nThe wait timed out.`, error: null });
});
