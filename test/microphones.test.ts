import assert from "node:assert/strict";
import { test } from "node:test";
import { findMicrophone, microphones, openMicrophone, savedMicrophone, saveMicrophone } from "../public/microphones.js";

const input = (deviceId: string, groupId: string, label: string) => ({ kind: "audioinput", deviceId, groupId, label });
const devices = [
	input("default", "mac", "Default - MacBook Pro Microphone (Built-in)"),
	input("communications", "mac", "Communications - MacBook Pro Microphone (Built-in)"),
	input("a", "mac", "MacBook Pro Microphone (Built-in)"),
	input("b", "desk", "Desk Mic (046d:0ab7)"),
	{ kind: "videoinput", deviceId: "c", groupId: "mac", label: "FaceTime Camera" },
];

test("the microphones to choose from are the real ones, once each", () => {
	assert.deepEqual(microphones(devices).map(({ id, name }) => [id, name]), [["a", "MacBook Pro Microphone"], ["b", "Desk Mic"]]);
	// Before the person allows a microphone, browsers hide the names or the ids.
	assert.deepEqual(microphones([input("", "", ""), input("a", "", "")]), []);
});

test("a saved microphone survives a new id and is never swapped for another", () => {
	const inputs = microphones(devices);
	assert.equal(findMicrophone(inputs, { id: "b", name: "Renamed" })?.id, "b");
	assert.equal(findMicrophone(inputs, { id: "old", name: "Desk Mic" })?.id, "b");
	assert.equal(findMicrophone(inputs, { id: "gone", name: "AirPods" }), undefined);
	assert.equal(findMicrophone(inputs, null), undefined);
});

test("dictation opens exactly the saved microphone, and the default only when that one is away", async () => {
	const store = new Map<string, string>();
	const opened: unknown[] = [];
	let connected = devices;
	let blocked = false;
	const mediaDevices = {
		enumerateDevices: async () => connected,
		getUserMedia: async ({ audio }: { audio: { deviceId?: { exact: string } } }) => {
			const id = audio.deviceId?.exact;
			if (blocked) throw new DOMException("", "NotAllowedError");
			if (id && !connected.some(({ deviceId }) => deviceId === id)) throw new DOMException("", "OverconstrainedError");
			opened.push(id ?? "default");
			return { id: id ?? "default", getTracks: () => [{ stop: () => opened.push("closed") }] };
		},
	};
	Object.defineProperty(globalThis, "navigator", { value: { mediaDevices }, configurable: true });
	Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
		getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value), removeItem: (key: string) => store.delete(key),
	} });
	const open = async () => {
		opened.length = 0;
		return (await openMicrophone() as unknown as { id: string }).id;
	};

	assert.equal(await open(), "default");
	saveMicrophone({ id: "b", name: "Desk Mic" });
	assert.equal(await open(), "b");
	assert.deepEqual(opened, ["b"]);
	saveMicrophone({ id: "old", name: "Desk Mic" });
	assert.equal(await open(), "b");
	assert.deepEqual(opened, ["default", "closed", "b"]);
	assert.equal(savedMicrophone().id, "b");
	connected = devices.filter(({ deviceId }) => deviceId !== "b");
	assert.equal(await open(), "default");
	assert.equal(savedMicrophone().name, "Desk Mic");
	blocked = true;
	await assert.rejects(open(), { name: "NotAllowedError" });
});
