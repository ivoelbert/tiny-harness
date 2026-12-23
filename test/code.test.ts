import assert from "node:assert/strict";
import { test } from "node:test";
import { marks } from "../public/code.js";

const read = (text: string, lang: string) => marks(text, lang).map(({ start, end, kind }) => `${kind} ${text.slice(start, end)}`);

test("comments, strings, words, and numbers", () => {
	assert.deepEqual(read('const wait = "a // b"; // 2 more\nreturn 50', "ts"), ["keyword const", 'string "a // b"', "comment // 2 more", "keyword return", "number 50"]);
	assert.deepEqual(read("for i in $(seq 1 20); do echo a#b; done # twice", "sh"), ["keyword for", "keyword in", "number 1", "number 20", "keyword do", "keyword done", "comment # twice"]);
	assert.deepEqual(read("SELECT 1 -- one", "sql"), ["keyword SELECT", "number 1", "comment -- one"]);
	// A property, a flag, and a longer name are not the language's own words.
	assert.deepEqual(read("a.default + $new + for-each + newest", "js"), []);
});

test("a string or comment that is still being written runs to the end", () => {
	assert.deepEqual(read("x = `one\ntwo", "js"), ["string `one\ntwo"]);
	assert.deepEqual(read("/* one\ntwo", "css"), ["comment /* one\ntwo"]);
});

test("a diff is colored by line, and an unknown language is left plain", () => {
	assert.deepEqual(read("-old\n+new\n same", "diff"), ["removed -old", "added +new"]);
	assert.deepEqual(read("const a = 1", "brainfuck"), []);
	assert.deepEqual(read("const a = 1", "constructor"), []);
});
