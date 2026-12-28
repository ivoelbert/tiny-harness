import assert from "node:assert/strict";
import { test } from "node:test";
import { emblemOf, givenEmblem, moreEmblems } from "../public/emblem.js";

// macos/CoreTests/ProjectTests.swift has the same pairs, so every device draws the same emblem.
test("an id gives the emblem the apps give", () => {
	const pairs = { "p-harness": "1046", "p-site": "6504", "p-notes": "5479", "p-old": "3734", "": "7342", "é": "6727", "3f2504e0-4f89-11d3-9a0c-0305e82c3301": "2428" };
	for (const [id, emblem] of Object.entries(pairs)) assert.equal(givenEmblem(id), emblem, id);
});

test("a chosen emblem wins over the one the id gives, unless it can't be drawn", () => {
	assert.equal(emblemOf({ id: "p-site", emblem: "9048" }), "9048");
	for (const emblem of [undefined, null, "", "123", "12a4"]) assert.equal(emblemOf({ id: "p-site", emblem }), "6504");
});

test("emblems on offer are all different", () => {
	const more = moreEmblems(11, ["1046"]);
	assert.equal(new Set(more).size, 11);
	assert.ok(!more.includes("1046") && more.every((emblem: string) => /^[0-9]{4}$/.test(emblem)));
});
