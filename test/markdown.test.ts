import assert from "node:assert/strict";
import { test } from "node:test";
import { numbered, parse, parseInline, safeHref } from "../public/markdown.js";

test("blocks", () => {
	const blocks = parse("# Title\n\nA paragraph\nover two lines.\n\n- one\n- two\n  - nested\n\n1. first\n\n```js\nconst a = `x`;\n# not a heading\n```\n\n> quoted\n\n---\n");
	assert.deepEqual(blocks.map((block) => block.type), ["heading", "paragraph", "list", "list", "code", "quote", "rule"]);
	assert.equal(blocks[0].level, 1);
	assert.deepEqual(blocks[2].items.map((item) => item.depth), [0, 0, 1]);
	assert.equal(blocks[2].ordered, false);
	assert.equal(blocks[3].ordered, true);
	assert.deepEqual({ lang: blocks[4].lang, text: blocks[4].text }, { lang: "js", text: "const a = `x`;\n# not a heading" });
});

test("each depth of an ordered list counts for itself", () => {
	const [list] = parse("1. a\n2. b\n   1. c\n   2. d\n3. e\n   1. f");
	assert.deepEqual(numbered(list.items), [1, 2, 1, 2, 3, 1]);
});

test("a fence that is still being written runs to the end", () => {
	assert.deepEqual(parse("```sh\nnpm test"), [{ type: "code", lang: "sh", text: "npm test" }]);
});

test("a list starts right after a paragraph, and a table needs its divider", () => {
	assert.deepEqual(parse("Steps:\n- a\n- b").map((block) => block.type), ["paragraph", "list"]);
	const [table] = parse("| a | b |\n|---|:-:|\n| 1 | `2` |");
	assert.equal(table.type, "table");
	assert.equal(table.head.length, 2);
	assert.deepEqual(table.rows[0][1], [{ type: "code", text: "2" }]);
	assert.equal(parse("a | b")[0].type, "paragraph");
	// Models often put a table right under its label, with no blank line.
	const [label, under] = parse("**Active**\n| Repo | Lang |\n|---|---|\n| x | TS |");
	assert.deepEqual([label.type, under.type, under.rows.length], ["paragraph", "table", 1]);
	assert.deepEqual(parse("Use a | b\nor c | d").map((block) => block.type), ["paragraph"]);
});

test("inline forms", () => {
	assert.deepEqual(parseInline("a **b** `c*d*` _e_ ~~f~~"), [
		{ type: "text", text: "a " },
		{ type: "strong", inline: [{ type: "text", text: "b" }] },
		{ type: "text", text: " " },
		{ type: "code", text: "c*d*" },
		{ type: "text", text: " " },
		{ type: "em", inline: [{ type: "text", text: "e" }] },
		{ type: "text", text: " " },
		{ type: "strike", inline: [{ type: "text", text: "f" }] },
	]);
	// Underscores and stars inside names and arithmetic are plain text.
	assert.deepEqual(parseInline("snake_case_name and 2 * 3 * 4"), [{ type: "text", text: "snake_case_name and 2 * 3 * 4" }]);
	assert.deepEqual(parseInline("\\*not em\\*"), [{ type: "text", text: "*not em*" }]);
});

test("links", () => {
	assert.deepEqual(parseInline("[site](https://example.com/a_b) and https://example.org/x."), [
		{ type: "link", inline: [{ type: "text", text: "site" }], href: "https://example.com/a_b" },
		{ type: "text", text: " and " },
		{ type: "link", inline: [{ type: "text", text: "https://example.org/x" }], href: "https://example.org/x" },
		{ type: "text", text: "." },
	]);
	assert.equal(safeHref("https://example.com"), "https://example.com");
	assert.equal(safeHref("javascript:alert(1)"), undefined);
	assert.equal(safeHref("data:text/html,x"), undefined);
});
