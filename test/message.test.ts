import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMessage, parseMessageInline } from "../public/message.js";

// What a message shows, with [type ...] around what is formatted.
const inline = (nodes: any[]): string => nodes.map((node) => node.type === "text" ? node.text : `[${node.type} ${node.inline ? inline(node.inline) : node.text}]`).join("");
const shown = (text: string) => inline(parseMessageInline(text));
const blocks = (text: string): any[] => parseMessage(text).map((block: any) => {
	if (block.type === "text") return inline(block.inline);
	if (block.type === "list") return block.items.map((item: any) => `${"  ".repeat(item.depth)}${item.marker || "-"} ${inline(item.inline)}`);
	return block.type === "code" ? { lang: block.lang, code: block.text } : { quote: block.blocks.map((inner: any) => inline(inner.inline ?? [])) };
});

test("marks a person means are formatted", () => {
	assert.equal(shown("run `npm test` **now**, *please* ~~later~~"), "run [code npm test] [strong now], [em please] [strike later]");
	assert.equal(shown("**bold with `code` and *more***"), "**bold with [code code] and *more***");
	assert.equal(shown("**bold with `code` and *more* in it**"), "[strong bold with [code code] and [em more] in it]");
	assert.equal(shown("(**a**) “*b*”: **Note:** 这是**重点**"), "([strong a]) “[em b]”: [strong Note:] 这是[strong 重点]");
	assert.equal(shown("look in **src/** and **.env**"), "look in [strong src/] and [strong .env]");
	assert.equal(shown("`` a`b `` and `x`s"), "[code  a`b ] and [code x]s");
});

// Each of these comes out of the replies' reader with letters missing.
test("code, globs, paths and arithmetic are shown as typed", () => {
	for (const text of [
		"fix __init__ and _private_ in snake_case", "def f(*args, **kwargs): g(*args, **kwargs)", "2*3*4 and 2 * 3 * 4 and 2**3**4",
		"src/*.ts and test/*.ts", "*.ts, lib/*", "**/*.ts, test/**", "only *test*.js", "SELECT *, count(*) FROM t", "*/5 * * * *", "char *p, *q; (*p) = (*q)",
		"C:\\*foo\\* \\_bar", "\\*not em\\*", "***", "/* a comment */", "don`t and won`t", "html`x`", "~/a and ~/b", "a unclosed ` tick", "[x](foo.md) [y](javascript:alert)",
	]) assert.equal(shown(text), text);
	assert.equal(shown("don`t use `foo`"), "don`t use [code foo]");
});

test("links", () => {
	assert.deepEqual(parseMessageInline("[the `docs`](https://example.com/a_(b)) or https://example.org/x_y_z."), [
		{ type: "link", inline: [{ type: "text", text: "the " }, { type: "code", text: "docs" }], href: "https://example.com/a_(b)" },
		{ type: "text", text: " or " },
		{ type: "link", inline: [{ type: "text", text: "https://example.org/x_y_z" }], href: "https://example.org/x_y_z" },
		{ type: "text", text: "." },
	]);
	assert.equal(shown("[https://a.com](https://b.com)"), "[link https://a.com]");
});

test("lines, blank lines and indentation stay", () => {
	for (const text of ["one\ntwo\n\n\nthree", "if x:\n    return\n        y", "# TODO remove this", "| a | b |\n|---|---|\n| 1 | 2 |", "a\n---\nb", "* * *", ">= 5\n>>> print()", "+ added"]) {
		assert.deepEqual(blocks(text), [text]);
	}
	const [first, list, last]: any[] = parseMessage("a\n\n- b\n\n\n- c\nd");
	assert.deepEqual([first.gap, list.gap, list.items[1].gap, last.gap], [0, 1, 2, 0]);
});

test("lists keep their numbers and what belongs to an item", () => {
	assert.deepEqual(blocks("Do:\n1) a\n5) b\n  - c\n- d"), ["Do:", ["1) a", "5) b", "  - c", "- d"]]);
	assert.deepEqual(blocks("- a\n  more\n      code\nafter"), [["- a\nmore\n    code"], "after"]);
});

test("code between fences, also when the fences share its lines", () => {
	assert.deepEqual(blocks("Look:\n```js\n  a *b* c\n\n# d\n```\nok"), ["Look:", { lang: "js", code: "  a *b* c\n\n# d" }, "ok"]);
	assert.deepEqual(blocks("```select *\nfrom x```\nok"), [{ lang: "", code: "select *\nfrom x" }, "ok"]);
	assert.deepEqual(blocks("- run\n  ```\n  a\n    b\n  ```\n2. then"), [["- run"], { lang: "", code: "a\n  b" }, ["2. then"]]);
	assert.deepEqual(blocks("```sh\nnpm test\n"), [{ lang: "sh", code: "npm test" }]);
	assert.deepEqual(blocks("```\n```\nok"), ["```\n```\nok"]);
	assert.deepEqual(blocks("```not closed\nok"), ["```not closed\nok"]);
	assert.deepEqual(blocks("```a b```"), ["[code a b]"]);
});

test("quotations", () => {
	assert.deepEqual(blocks("> a\n>\n> **b**\nno"), [{ quote: ["a\n\n[strong b]"] }, "no"]);
	assert.doesNotThrow(() => parseMessage("> ".repeat(100_000) + "a"));
});

test("a million characters are read quickly", () => {
	for (const piece of ["**a ", "*a ", "`a ", "``` a b\n", "[a](https://", "~~a ", "((", "https://", "- a\n", "> a\n", "x".repeat(80) + "\n", "     "]) {
		const text = piece.repeat(1_000_000 / piece.length);
		const start = performance.now();
		parseMessage(text);
		assert.ok(performance.now() - start < 3000, `${JSON.stringify(piece)} took ${Math.round(performance.now() - start)}ms`);
	}
});
