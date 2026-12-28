// Reads what a person sent, which is not Markdown the way a reply is: people type fast and paste code, logs and globs.
// So a mark is taken only when it can hardly be anything else, and what is left keeps its line breaks, indentation and
// numbers. A heading, a table, a backslash or __init__ is shown as typed. macos/Core/Message.swift is this file's twin,
// with the same patterns; change them together.
import { element, renderInline } from "./markdown.js";
import { mentionsIn } from "./mentions.js";

const FENCE = /^(\s*)(`{3,}|~{3,})(.*)$/;
const LANG = /^\s*([\w+#.-]*)\s*$/;
const RULE = /^\s*([-*])(\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*]|\d{1,9}[.)])(\s+)(\S.*)$/;
// ">= 5" and ">>> print()" are no quotations.
const QUOTE = /^ {0,3}> (.*\S.*)$/;
const QUOTED = /^ {0,3}>(?: (.*))?$/;

// A star opens only where a word could start and closes only where one could end, so **kwargs, 2*3*4, src/*.ts and
// *test*.js are left alone. Underscores never format. Each mark must close on its own line and within a limited
// distance, which keeps reading a pasted log in proportion to its length.
const OPEN = "(?<![A-Za-z0-9_*~/\\\\.)\\]`$=+&%^@#-])";
const CLOSE = "(?![A-Za-z0-9_*~/\\\\(\\[`$=+&%^@#-]|\\.[A-Za-z0-9])";
const MARKS = new RegExp([
	"(?<![A-Za-z0-9_`\\\\])(`+)(?!`)([^\\n]{0,1000}?[^`\\n])\\1(?!`)",
	"\\[([^\\[\\]\\n]{1,400})\\]\\(((?:https?://|mailto:)(?:[^\\s()<>]|\\([^\\s()<>]{0,400}\\)){1,2000})\\)",
	"(?<![A-Za-z0-9_])(https?://[^\\s<>()\\[\\]`\"']{0,4000}[^\\s<>()\\[\\]`\"'.,;:!?])",
	`${OPEN}\\*\\*(?![\\s/*])((?:(?!\\*\\*)[^\\n]){0,400}?[^\\s(\\[{\\\\*])\\*\\*${CLOSE}`,
	`${OPEN}\\*(?![\\s/.,)\\]*])([^*\\n]{0,400}?[^\\s(\\[{/\\\\*])\\*${CLOSE}`,
	`${OPEN}~~(?![\\s~])((?:(?!~~)[^\\n]){0,400}?[^\\s~])~~${CLOSE}`,
].join("|"), "gi");

// The same nodes as parseInline() in markdown.js. The words of a link hold no other link.
export function parseMessageInline(text, links = true) {
	const out = [];
	let at = 0;
	for (const match of text.matchAll(MARKS)) {
		const [all, , code, label, href, url, strong, em, strike] = match;
		if (!links && (href || url)) continue;
		if (match.index > at) out.push({ type: "text", text: text.slice(at, match.index) });
		at = match.index + all.length;
		if (code !== undefined) out.push({ type: "code", text: /^ `|` $/.test(code) ? code.trim() : code });
		else if (href) out.push({ type: "link", inline: parseMessageInline(label, false), href });
		else if (url) out.push({ type: "link", inline: [{ type: "text", text: url }], href: url });
		else if (strong !== undefined) out.push({ type: "strong", inline: parseMessageInline(strong, links) });
		else if (em !== undefined) out.push({ type: "em", inline: parseMessageInline(em, links) });
		else out.push({ type: "strike", inline: parseMessageInline(strike, links) });
	}
	if (at < text.length) out.push({ type: "text", text: text.slice(at) });
	return out;
}

// Takes up to `count` spaces or tabs off the start of a line.
const outdent = (line, count) => line.slice(Math.min(count, line.length - line.trimStart().length));

// Returns blocks: {type: "text", inline} | {type: "list", items: [{gap, depth, marker, inline}]} |
// {type: "code", lang, text} | {type: "quote", blocks}. `gap` is the number of blank lines typed above a block or an
// item, and `marker` is a number as typed, or "" for a bullet.
export function parseMessage(text, level = 0) {
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	const blocks = [];
	let gap = 0;
	let i = 0;
	// The shortest fence that nothing below closes, so that a long message is not searched to its end again and again.
	let unclosed = Infinity;

	const add = (block) => {
		blocks.push({ ...block, gap: blocks.length ? gap : 0 });
		gap = 0;
	};
	const addText = (line) => {
		const last = blocks.at(-1);
		const breaks = "\n".repeat(gap + 1);
		if (last?.type === "text") last.text += breaks + line;
		else if (last?.type === "list" && /^\s/.test(line)) {
			// An indented line belongs to the item above it, and keeps what it is set in beyond the item's own words.
			const item = last.items.at(-1);
			item.text += breaks + outdent(line, item.inset);
		} else return add({ type: "text", text: line });
		gap = 0;
	};
	// The code that starts at this line, with `end` the line after it. People also write code on the fence's own lines.
	const codeAt = (start) => {
		const fence = FENCE.exec(lines[start]);
		if (!fence) return;
		const [, indent, mark, rest] = fence;
		const lang = LANG.exec(rest)?.[1];
		if (lang === undefined && (mark[0] === "~" || rest.includes("`") || mark.length >= unclosed)) return;
		const body = lang === undefined ? [rest] : [];
		let end = start + 1;
		let closed = false;
		while (end < lines.length && !closed) {
			let line = lines[end++];
			closed = line.trimEnd().endsWith(mark);
			if (closed) {
				line = line.trimEnd();
				while (line.endsWith(mark[0])) line = line.slice(0, -1);
			}
			if (!closed || line.trim()) body.push(outdent(line, indent.length));
		}
		if (!closed) {
			unclosed = Math.min(unclosed, mark.length);
			if (lang === undefined) return;
			while (body.length && !body.at(-1).trim()) body.pop();
		}
		return { lang: lang ?? "", text: body.join("\n"), end };
	};

	while (i < lines.length) {
		const line = lines[i];
		if (!line.trim()) {
			gap++;
			i++;
			continue;
		}
		const code = codeAt(i);
		if (code) {
			if (code.text.trim()) add({ type: "code", lang: code.lang, text: code.text });
			// Fences around nothing are what was typed.
			else for (const typed of lines.slice(i, code.end)) typed.trim() ? addText(typed) : gap++;
			i = code.end;
			continue;
		}
		if (level < 4 && QUOTE.test(line)) {
			const body = [];
			while (i < lines.length && QUOTED.test(lines[i])) body.push(QUOTED.exec(lines[i++])[1] ?? "");
			add({ type: "quote", blocks: parseMessage(body.join("\n"), level + 1) });
			continue;
		}
		const item = !RULE.test(line) && ITEM.exec(line);
		if (item) {
			const [, indent, marker, space, words] = item;
			if (blocks.at(-1)?.type !== "list") add({ type: "list", items: [] });
			blocks.at(-1).items.push({
				gap, text: words, marker: /\d/.test(marker) ? marker : "", inset: indent.length + marker.length + space.length,
				depth: Math.min(6, Math.floor(indent.replace(/\t/g, "    ").length / 2)),
			});
			gap = 0;
		} else addText(line);
		i++;
	}
	return blocks.map((block) => {
		if (block.type === "text") return { type: "text", gap: block.gap, inline: parseMessageInline(block.text) };
		if (block.type !== "list") return block;
		return { ...block, items: block.items.map(({ gap, depth, marker, text }) => ({ gap, depth, marker, inline: parseMessageInline(text) })) };
	});
}

function renderBlocks(parent, blocks) {
	// Blank lines stay as they were typed. Code and a quotation have room of their own around them instead.
	const boxed = (block) => block?.type === "code" || block?.type === "quote";
	const space = (node, gap) => {
		if (gap) node.style.marginTop = `calc(var(--message-line) * ${gap})`;
	};
	for (const [index, block] of blocks.entries()) {
		let node;
		if (block.type === "code") {
			node = element("pre");
			if (block.lang) node.dataset.lang = block.lang;
			node.append(element("code", block.text));
		} else if (block.type === "quote") {
			node = element("blockquote");
			renderBlocks(node, block.blocks);
		} else if (block.type === "list") {
			node = element("ul");
			for (const item of block.items) {
				const li = element("li");
				li.style.setProperty("--depth", item.depth);
				space(li, item.gap);
				const marker = element("span", item.marker ? `${item.marker} ` : "- ");
				marker.className = item.marker ? "marker" : "marker bullet";
				li.append(marker);
				renderInline(li, item.inline);
				node.append(li);
			}
		} else {
			node = element("p");
			renderInline(node, block.inline);
		}
		if (!boxed(block) && !boxed(blocks[index - 1])) space(node, block.gap);
		parent.append(node);
	}
}

// Sets the names of `people` and Tiny apart, in words but not in code, a link or a quotation in a reply. Someone named
// by their address who has joined since shows by their name.
export function markMentions(parent, people) {
	for (const node of [...parent.childNodes]) {
		if (node.nodeType === Node.ELEMENT_NODE && !node.matches("pre, code, a, .assistant blockquote")) markMentions(node, people);
		if (node.nodeType !== Node.TEXT_NODE) continue;
		// From the end, so the places before stay right.
		for (const { start, end, person } of mentionsIn(node.data, people).reverse()) {
			node.splitText(end);
			const words = node.splitText(start);
			const name = element("span", person.now ? `@${person.now}` : words.data);
			name.className = "mention";
			words.replaceWith(name);
		}
	}
}

// Replaces the content of `parent` with the message. `people` are those it may name.
export function renderMessage(parent, text, people) {
	parent.replaceChildren();
	renderBlocks(parent, parseMessage(text));
	if (people) markMentions(parent, people);
}
