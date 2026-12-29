// A small Markdown reader for the agent's replies. parse() turns text into plain data, and render() turns that
// data into DOM nodes with createElement and textContent only, so nothing the agent writes is read as HTML. What a
// person sent is read by message.js.

const FENCE = /^(\s*)(```+|~~~+)\s*([\w+#.-]*)\s*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

// A cell ends at a "|", unless that is written "\|" or stands inside code.
const CELL_PART = /(`+)[^`](?:.*?[^`])?\1(?!`)|\\\||[^|`\\]+|[^]/g;
function cells(line) {
	const out = [""];
	for (const [part] of line.trim().replace(/^\|/, "").matchAll(CELL_PART)) {
		if (part === "|") out.push("");
		else out[out.length - 1] += part.replaceAll("\\|", "|");
	}
	if (out.length > 1 && out.at(-1) === "") out.pop();
	return out.map((cell) => cell.trim());
}

// Returns blocks: {type: "code", lang, text} | {type: "heading", level, inline} | {type: "rule"} |
// {type: "list", ordered, items: [{depth, number?, inline}]} | {type: "quote", blocks} | {type: "table", head, rows} |
// {type: "paragraph", inline}. `inline` is a list from parseInline().
export function parse(text) {
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	const blocks = [];
	let i = 0;
	const startsBlock = (line) => FENCE.test(line) || HEADING.test(line) || RULE.test(line) || ITEM.test(line) || QUOTE.test(line);
	// A row of cells over a divider, such as "| a | b |" then "|---|---|". It may follow a line of text with no blank line between.
	const startsTable = (at) => lines[at].includes("|") && at + 1 < lines.length && TABLE_DIVIDER.test(lines[at + 1]) && lines[at + 1].includes("-");

	while (i < lines.length) {
		const line = lines[i];
		if (line.trim() === "") {
			i++;
			continue;
		}
		const fence = FENCE.exec(line);
		if (fence) {
			const body = [];
			const indent = new RegExp(`^\\s{0,${fence[1].length}}`);
			i++;
			// A fence closes with the same character, at least as long. An unclosed fence runs to the end,
			// which is what a reply that is still being written looks like.
			while (i < lines.length && !(lines[i].trim().startsWith(fence[2]) && /^[`~]+$/.test(lines[i].trim()))) body.push(lines[i++].replace(indent, ""));
			i++;
			blocks.push({ type: "code", lang: fence[3], text: body.join("\n") });
			continue;
		}
		const heading = HEADING.exec(line);
		if (heading) {
			blocks.push({ type: "heading", level: heading[1].length, inline: parseInline(heading[2]) });
			i++;
			continue;
		}
		if (RULE.test(line)) {
			blocks.push({ type: "rule" });
			i++;
			continue;
		}
		if (QUOTE.test(line)) {
			const body = [];
			while (i < lines.length && QUOTE.test(lines[i])) body.push(QUOTE.exec(lines[i++])[1]);
			blocks.push({ type: "quote", blocks: parse(body.join("\n")) });
			continue;
		}
		const item = ITEM.exec(line);
		if (item) {
			const items = [];
			const ordered = /\d/.test(item[2]);
			while (i < lines.length) {
				const next = ITEM.exec(lines[i]);
				if (next) {
					const depth = Math.floor(next[1].replace(/\t/g, "    ").length / 2);
					// A numbered item after bullets, or the reverse, starts a new list.
					if (depth === 0 && /\d/.test(next[2]) !== ordered) break;
					items.push({ depth, number: /\d/.test(next[2]) ? parseInt(next[2], 10) : undefined, text: next[3] });
				} else if (FENCE.test(lines[i])) {
					// Code under an item is a block of its own. The list goes on after it with the number written there.
					break;
				} else if (lines[i].trim() !== "" && /^\s/.test(lines[i]) && items.length > 0) {
					// An indented line continues the item above it.
					items[items.length - 1].text += " " + lines[i].trim();
				} else if (lines[i].trim() === "" && i + 1 < lines.length && ITEM.test(lines[i + 1])) {
					// A blank line between two items does not end the list.
					const after = ITEM.exec(lines[i + 1]);
					if (after[1] === "" && /\d/.test(after[2]) !== ordered) break;
				} else break;
				i++;
			}
			blocks.push({ type: "list", ordered, items: items.map(({ depth, number, text }) => ({ depth, number, inline: parseInline(text) })) });
			continue;
		}
		if (startsTable(i)) {
			const head = cells(line).map(parseInline);
			const rows = [];
			i += 2;
			while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") rows.push(cells(lines[i++]).map(parseInline));
			blocks.push({ type: "table", head, rows });
			continue;
		}
		const body = [];
		while (i < lines.length && lines[i].trim() !== "" && !(body.length > 0 && (startsBlock(lines[i]) || startsTable(i)))) body.push(lines[i++].trim());
		blocks.push({ type: "paragraph", inline: parseInline(body.join("\n")) });
	}
	return blocks;
}

// One pattern per inline form, tried at each position in this order. Code comes first so that nothing inside
// backticks is read as formatting.
const INLINE = [
	{ type: "code", pattern: /^(`+)([^]*?[^`])\1(?!`)/, value: (m) => ({ text: m[2].replace(/^ (.*) $/s, "$1") }) },
	{ type: "link", pattern: /^!?\[([^\]]*)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/, value: (m) => ({ inline: parseInline(m[1] || m[2]), href: m[2] }) },
	{ type: "link", pattern: /^https?:\/\/[^\s<>()\[\]`"']*[^\s<>()\[\]`"'.,;:!?]/, value: (m) => ({ inline: [{ type: "text", text: m[0] }], href: m[0] }) },
	{ type: "strong", pattern: /^(\*\*|__)(?=\S)([^]*?\S)\1/, value: (m) => ({ inline: parseInline(m[2]) }) },
	{ type: "em", pattern: /^(\*|_)(?=\S)([^]*?\S)\1(?![\w*])/, value: (m) => ({ inline: parseInline(m[2]) }) },
	{ type: "strike", pattern: /^~~(?=\S)([^]*?\S)~~/, value: (m) => ({ inline: parseInline(m[1]) }) },
];

// Returns a list of {type: "text" | "code", text} and {type: "strong" | "em" | "strike" | "link", inline, href?}.
export function parseInline(text) {
	const out = [];
	let plain = "";
	const flush = () => {
		if (plain) out.push({ type: "text", text: plain });
		plain = "";
	};
	let i = 0;
	while (i < text.length) {
		const rest = text.slice(i);
		if (rest[0] === "\\" && /[\\`*_{}\[\]()#+\-.!|~<>]/.test(rest[1] ?? "")) {
			plain += rest[1];
			i += 2;
			continue;
		}
		// An underscore or a bare URL inside a word is plain text, as in snake_case names.
		const insideWord = /\w/.test(text[i - 1] ?? "");
		let matched = false;
		for (const { type, pattern, value } of INLINE) {
			if (insideWord && (rest[0] === "_" || rest[0] === "h")) break;
			const match = pattern.exec(rest);
			if (!match) continue;
			flush();
			out.push({ type, ...value(match) });
			i += match[0].length;
			matched = true;
			break;
		}
		if (!matched) plain += text[i++];
	}
	flush();
	return out;
}

// Only web and mail links become links. Anything else, such as javascript:, is shown as its text.
export const safeHref = (href) => (/^(https?:\/\/|mailto:)/i.test(href) ? href : undefined);

export function renderInline(parent, inline) {
	for (const node of inline) {
		if (node.type === "text") parent.append(node.text);
		else if (node.type === "code") parent.append(element("code", node.text));
		else if (node.type === "link") {
			const href = safeHref(node.href);
			const link = element(href ? "a" : "span");
			if (href) Object.assign(link, { href, target: "_blank", rel: "noopener noreferrer" });
			renderInline(link, node.inline);
			parent.append(link);
		} else {
			const child = element({ strong: "strong", em: "em", strike: "s" }[node.type]);
			renderInline(child, node.inline);
			parent.append(child);
		}
	}
}

export function element(tag, text) {
	const node = document.createElement(tag);
	if (text !== undefined) node.textContent = text;
	return node;
}

// The number of each item of a list, or undefined for a bullet. Every depth counts for itself from the first number
// written there, and starts over under a new item.
export function numbered(items) {
	const counts = [];
	return items.map(({ depth, number }) => {
		counts.length = Math.min(counts.length, depth + 1);
		if (number === undefined) return undefined;
		return (counts[depth] = counts[depth] === undefined ? number : counts[depth] + 1);
	});
}

function renderBlocks(parent, blocks) {
	for (const block of blocks) {
		if (block.type === "code") {
			const pre = element("pre");
			if (block.lang) pre.dataset.lang = block.lang;
			pre.append(element("code", block.text));
			parent.append(pre);
		} else if (block.type === "heading") {
			const heading = element(`h${Math.min(block.level + 2, 6)}`);
			renderInline(heading, block.inline);
			parent.append(heading);
		} else if (block.type === "rule") {
			parent.append(element("hr"));
		} else if (block.type === "quote") {
			const quote = element("blockquote");
			renderBlocks(quote, block.blocks);
			parent.append(quote);
		} else if (block.type === "list") {
			const list = element(block.ordered ? "ol" : "ul");
			const numbers = numbered(block.items);
			for (const [index, item] of block.items.entries()) {
				const li = element("li");
				// One list can hold both, such as bullets under a numbered step.
				if (numbers[index] !== undefined) Object.assign(li, { value: numbers[index], className: "numbered" });
				li.style.marginInlineStart = `${item.depth * 1.25}em`;
				renderInline(li, item.inline);
				list.append(li);
			}
			parent.append(list);
		} else if (block.type === "table") {
			const table = element("table");
			const row = (tag, values) => {
				const tr = element("tr");
				for (const value of values) {
					const cell = element(tag);
					renderInline(cell, value);
					tr.append(cell);
				}
				return tr;
			};
			table.append(row("th", block.head), ...block.rows.map((values) => row("td", values)));
			const scroll = element("div");
			scroll.className = "table";
			scroll.append(table);
			parent.append(scroll);
		} else {
			const paragraph = element("p");
			renderInline(paragraph, block.inline);
			parent.append(paragraph);
		}
	}
}

// Replaces the content of `parent` with the rendered Markdown.
export function render(parent, text) {
	parent.replaceChildren();
	renderBlocks(parent, parse(text));
}
