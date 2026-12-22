import assert from "node:assert/strict";
import { test } from "node:test";
import { findMicrophone, microphones, trackName } from "../public/microphones.js";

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

test("the name shown is the microphone in use, also behind the browser's default", () => {
	const inputs = microphones(devices);
	const track = (deviceId: string, groupId: string, label: string) => ({ label, getSettings: () => ({ deviceId, groupId }) });
	assert.equal(trackName(track("b", "desk", "Desk Mic (046d:0ab7)"), inputs), "Desk Mic");
	assert.equal(trackName(track("default", "mac", "Default - MacBook Pro Microphone (Built-in)"), inputs), "MacBook Pro Microphone");
	assert.equal(trackName(track("x", "", "Headset (Built-in)"), inputs), "Headset");
});
