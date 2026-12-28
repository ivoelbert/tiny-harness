import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { webSockets } from "../scripts/worker.ts";
import { parsePreview, previewFiles, Relay } from "../src/preview.ts";

const frame = (tag: number) => new Uint8Array([tag, 7]).buffer;
const tags = (socket: any) => socket.sent.filter((data: unknown) => typeof data !== "string").map((data: ArrayBuffer) => new Uint8Array(data)[0]);
const end = (response: Response) => (response as any).webSocket;

test("a preview shows the simulator, a named simulator or a Mac app, and nothing else", () => {
	assert.deepEqual(parsePreview("{}"), { kind: "phone" });
	assert.deepEqual(parsePreview('{"device":" iPhone 17 "}'), { kind: "phone", device: "iPhone 17" });
	assert.deepEqual(parsePreview('{"app":"Notes"}'), { kind: "mac", app: "Notes" });
	for (const bad of ["", "null!", '{"app":""}', '{"app":3}', '{"app":"a\\nb"}', '{"app":"a","device":"b"}', JSON.stringify({ app: "a".repeat(201) })]) assert.equal(parsePreview(bad), undefined, bad);
});

test("the program for the Mac is whole JavaScript", () => {
	const { status, stderr } = spawnSync(process.execPath, ["--input-type=module", "--check", "-"], { input: previewFiles({})[1], encoding: "utf8" });
	assert.equal(status, 0, stderr);
});

test("a slow viewer misses pictures until a whole one, and holds nobody else up", t => {
	webSockets(t);
	const relay = new Relay(() => {});
	const mac = end(relay.attach()), slow = end(relay.view()), quick = end(relay.view());
	mac.receive(frame(3)); // It needs the picture before, which neither has.
	mac.receive(frame(1));
	mac.receive(frame(2));
	assert.deepEqual([tags(slow), tags(quick)], [[1, 2], [1, 2]]);
	for (let i = 0; i < 60; i++) {
		mac.receive(frame(3));
		quick.receive('{"type":"seen","count":1}');
	}
	assert.equal(tags(quick).length, 62);
	const kept = tags(slow).length;
	assert.ok(kept < 50);
	mac.sent.length = 0;
	slow.receive(JSON.stringify({ type: "seen", count: kept }));
	assert.deepEqual(mac.sent, ['{"type":"refresh"}']);
	mac.receive(frame(3));
	assert.equal(tags(slow).length, kept);
	mac.receive(frame(2));
	mac.receive(frame(3));
	assert.deepEqual(tags(slow).slice(kept), [2, 3]);
});

test("the Mac rests while nobody watches, and one that connects again takes over", t => {
	webSockets(t);
	const heard: unknown[] = [];
	const relay = new Relay(message => heard.push(message));
	const first = end(relay.attach());
	first.receive('{"state":"ready"}');
	assert.deepEqual(first.sent, []);
	const viewer = end(relay.view());
	assert.deepEqual(first.sent, ['{"type":"refresh"}']);
	// A device that is turned or folded says so, and its pictures go on.
	first.receive('{"state":"ready","hinge":130}');
	assert.deepEqual(first.sent, ['{"type":"refresh"}']);
	assert.equal(viewer.sent.at(-1), '{"state":"ready","hinge":130}');
	const second = end(relay.attach());
	assert.ok(first.closed);
	first.receive('{"state":"failed"}');
	second.receive("not JSON");
	assert.deepEqual(heard, [{ state: "ready" }, { state: "ready", hinge: 130 }]);
	viewer.receive("x".repeat(5000));
	viewer.receive('{"type":"pause"}');
	assert.deepEqual(second.sent, []);
	second.close();
	assert.deepEqual(viewer.sent.at(-1), '{"state":"connecting"}');
	const third = end(relay.attach());
	viewer.close();
	assert.deepEqual(third.sent, ['{"type":"pause"}']);
});
