import assert from "node:assert/strict";
import { test } from "node:test";
import { LineReader, classify, toStored } from "../src/events.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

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
