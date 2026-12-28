import assert from "node:assert/strict";
import { test } from "node:test";
import { placeIcon } from "../public/icon.js";

// A picture of one gray, solid where `shape` says. macos/CoreTests/ProjectTests.swift places the same ones.
function picture(width: number, height: number, gray: number, shape: (x: number, y: number) => boolean) {
	const pixels = new Uint8ClampedArray(width * height * 4);
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (shape(x, y)) pixels.set([gray, gray, gray, 255], (y * width + x) * 4);
	return placeIcon(pixels, width, height);
}

test("a photo fills the square, from its middle", () => {
	assert.deepEqual(picture(256, 128, 90, () => true), { scale: 2, x: 128, y: 64, ground: "#ffffff" });
});

test("an app icon with a margin and round corners fills the square too", () => {
	const place = picture(100, 100, 90, (x, y) => x >= 10 && x < 90 && y >= 10 && y < 90 && !((x < 14 || x > 85) && (y < 14 || y > 85)))!;
	assert.ok(place.scale > 256 / 80 && place.scale < 1.1 * 256 / 80);
	assert.deepEqual([place.x, place.y], [50, 50]);
});

test("a mark on its own keeps clear of the edge, on a ground it reads on", () => {
	const mark = (gray: number) => picture(200, 100, gray, (x, y) => y >= 40 && y < 60 && x >= 50 && x < 150 && x % 4 < 2)!;
	assert.deepEqual(mark(0), { scale: 176 / 98, x: 101, y: 50, ground: "#ffffff" });
	assert.equal(mark(255).ground, "#1c1b19");
	assert.equal(picture(10, 10, 0, () => false), null);
});
