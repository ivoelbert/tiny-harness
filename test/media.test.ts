import assert from "node:assert/strict";
import { test } from "node:test";
import { references } from "../src/media.ts";

test("only deliberate local Markdown lines attach files", () => {
	const text = [
		"![Outside](/etc/passwd.png)", "![Hidden](.git/config.txt)", "![Escape](%2e%2e/private.mov)",
		"![Hidden](folder/.env.json)", "[External](https://example.org/video.mp4)", "[Web](//host/file.csv)",
		"`![Code](shot.png)`", "    ![Code](shot.png)", "~~~md", "![Example](sample.jpg)", "~~~",
		"```markdown", "![Example](sample.jpg)", "```", "> ![Example](sample.jpg)", "Paragraph [notes](notes.md)",
		"![A](./a.png)", "![B](/workspace/folder/b.mp4)", "[Report](<a b.pdf>)", "![Bad](a%00.png)",
	];
	assert.deepEqual(references(text.join("\r\n")), [
		{ line: 16, label: "A", path: "a.png", embed: true },
		{ line: 17, label: "B", path: "folder/b.mp4", embed: true },
		{ line: 18, label: "Report", path: "a b.pdf", embed: false },
	]);
});

test("attachments are bounded and percent encoding cannot turn a URL into a local path", () => {
	assert.deepEqual(references("[x](https%3A%2F%2Fexample.com%2Fa.pdf)\n[x](%2Foutside.zip)\n![Draft](a/%2E%2E/b.png)\n[broken](%zz.pdf)"), []);
	assert.equal(references("![Image](photo.jpg)\n".repeat(20)).length, 12);
});
