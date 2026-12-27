import assert from "node:assert/strict";
import { test } from "node:test";
import { guardPage } from "../src/page.ts";

test("a page carries its policy before anything it governs and keeps its doctype first", () => {
	const guarded = (html: string) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(guardPage(new TextEncoder().encode(html)));
	const added = /<meta http-equiv="Content-Security-Policy" content="default-src 'none';[^"]*"><script>.*?<\/script>/;
	for (const start of ["<!doctype html>", "\ufeff<!DOCTYPE html>", "<!-- a --> \n<!-- b --><!doctype html>", ""]) {
		const html = start + "<html><script>fetch('https://example.com')</script>é</html>";
		const out = guarded(html), found = added.exec(out)!;
		assert.equal(found.index, start.length);
		assert.equal(out.replace(found[0], ""), html);
	}
	// A doctype that is only text further down does not move the policy past a script.
	assert.equal(added.exec(guarded("<script>1</script><!doctype html>"))!.index, 0);
	assert.equal(added.exec(guarded("<!-- -->".repeat(500) + "<p>"))!.index, 0);
});
