import assert from "node:assert/strict";
import { test } from "node:test";
import { LineReader, classify, toStored, turnOutput } from "../src/events.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

test("new runner events and old disks produce the same replay, with live content kept out of storage", () => {
	for (const [event, replay] of [
		[{ type: "tiny.open", conversation: "a", model: "neon" }, { type: "system", subtype: "init", session_id: "a", model: "neon" }],
		[{ type: "tiny.start" }, { type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } }],
		[{ type: "tiny.delta", text: "hi" }, { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "hi" } } }],
		[{ type: "tiny.text", text: "hi" }, { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "hi" }] } }],
		[{ type: "tiny.result", result: "hi", durationMs: 40 }, { type: "result", result: "hi", duration_ms: 40 }],
		[{ type: "tiny.compacted" }, { type: "system", subtype: "compact_boundary" }],
	]) {
		const output = turnOutput(JSON.stringify(event), "gemini");
		assert.deepEqual(output, turnOutput(JSON.stringify(replay), "gemini"));
		assert.equal(output.kind, replay.type === "stream_event" ? "live" : "store");
	}
	const windows = { five_hour: { utilization: 0.4 } };
	const usage = turnOutput(JSON.stringify({ type: "tiny.usage", windows }), "codex");
	assert.equal(usage.kind, "store");
	const { written_at, ...reading } = JSON.parse(usage.json);
	assert.ok(Number.isFinite(Date.parse(written_at)));
	assert.deepEqual(reading, { type: "harness.usage", provider: "codex", rate_limit_info: { unifiedWindows: windows } });
});

test("LineReader reports the offset just past each line, across chunk boundaries", () => {
	const file = bytes('{"a":1}\n{"b":"é"}\n{"c":3}\npartial');
	// Feed the file in uneven chunks, one of which splits the two-byte "é".
	const reader = new LineReader(0);
	const lines = [];
	for (const [from, to] of [[0, 3], [3, 15], [15, 16], [16, 30], [30, file.length]]) {
		lines.push(...reader.push(file.subarray(from, to)));
	}
	assert.deepEqual(lines.map((line) => line.text), ['{"a":1}', '{"b":"é"}', '{"c":3}']);
	// Each offset is where a reader that stopped after that line would resume.
	for (const line of lines) assert.equal(file[line.end - 1], 10);
	assert.deepEqual(lines.map((line) => line.end), [8, 19, 27]);
});

test("LineReader started at an offset continues the same numbering", () => {
	const file = bytes("first\nsecond\nthird\n");
	const reader = new LineReader(6);
	const lines = reader.push(file.subarray(6));
	assert.deepEqual(lines, [
		{ text: "second", end: 13 },
		{ text: "third", end: 19 },
	]);
});

test("classify keeps messages, forwards partial output and progress, and drops token counts", () => {
	assert.equal(classify({ type: "stream_event" }), "live");
	assert.equal(classify({ type: "system", subtype: "status" }), "live");
	assert.equal(classify({ type: "system", subtype: "thinking_tokens" }), "skip");
	assert.equal(classify({ type: "harness.connection" }), "skip");
	assert.equal(classify({ type: "harness.connection_answer" }), "skip");
	assert.equal(classify({ type: "harness.secret" }), "skip");
	assert.equal(classify({ type: "harness.secret_answer" }), "skip");
	assert.equal(classify({ type: "harness.mac_request" }), "skip");
	assert.equal(classify({ type: "harness.mac_answer" }), "skip");
	assert.equal(classify({ type: "harness.preview" }), "skip");
	assert.equal(classify({ type: "harness.preview_ended" }), "skip");
	assert.equal(classify({ type: "harness.tool" }), "skip");
	assert.equal(classify({ type: "harness.tool_answer" }), "skip");
	assert.equal(classify({ type: "system", subtype: "init" }), "store");
	assert.equal(classify({ type: "system", subtype: "compact_boundary" }), "store");
	for (const type of ["assistant", "user", "result", "rate_limit_event"]) assert.equal(classify({ type }), "store");
});

test("toStored trims the init event and replaces oversized events", () => {
	const init = { type: "system", subtype: "init", session_id: "s", model: "m", tools: ["Bash"], agents: ["x"], mcp_servers: [] };
	assert.deepEqual(JSON.parse(toStored(init)), { type: "system", subtype: "init", session_id: "s", model: "m", tools: ["Bash"] });

	const small = { type: "assistant", message: { content: [{ type: "text", text: "hi" }] } };
	assert.deepEqual(JSON.parse(toStored(small)), small);

	const huge = JSON.parse(toStored({ type: "user", blob: "x".repeat(1_200_000) }));
	assert.equal(huge.type, "harness.notice");
});

// The shape Claude Code gives a Bash result that is a picture: the picture the model receives in
// message.content, and the command's raw output again in tool_use_result.
const pictureResult = (data: string, raw: string) => ({
	type: "user",
	message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data } }] }] },
	tool_use_result: { stdout: `data:image/png;base64,${raw}`, stderr: "", isImage: true },
});

test("toStored keeps a picture whose raw copy alone would make the event too large", () => {
	const stored = JSON.parse(toStored(pictureResult("A".repeat(600_000), "B".repeat(900_000))));
	assert.equal(stored.type, "user");
	assert.equal(stored.message.content[0].content[0].source.data.length, 600_000);
	assert.equal("tool_use_result" in stored, false);
});

test("toStored keeps the tool result's place when the picture itself is too large", () => {
	const stored = JSON.parse(toStored(pictureResult("A".repeat(2_600_000), "B".repeat(3_600_000))));
	assert.equal(stored.type, "user");
	assert.equal(stored.message.content[0].tool_use_id, "toolu_1");
	assert.deepEqual(stored.message.content[0].content, [{ type: "text", text: "The agent saw a picture here. It is too large to keep in this log (2.6 MB)." }]);
});
