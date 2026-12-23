// Which parts of a block of code to color: comments, strings, numbers, and the words a language keeps for itself. It
// reads tokens, not grammar, so it is right about most code in most languages and never wrong enough to mislead. A
// language it does not know is left plain. The Mac and iPhone apps read code the same way (macos/Core/CodeColors.swift).

const WORDS = {
	js: "as async await break case catch class const continue default delete do else enum export extends false finally for from function if implements import in instanceof interface let new null of private public readonly return static super switch this throw true try type typeof undefined var void while yield",
	swift: "actor as async await break case catch class continue default defer do else enum extension false for func guard if import in init inout internal is lazy let mutating nil override private protocol public return self some static struct super switch throw throws true try typealias var weak where while",
	py: "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return self True try while with yield",
	sh: "case do done elif else esac exit export fi for function if in local return set then until while",
	go: "break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var",
	rust: "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while",
	sql: "add alter and as asc between by case create delete desc distinct drop else end exists from group having in index inner insert into is join key left like limit not null on or order outer primary references right select set table then union unique update values when where with",
	c: "auto bool break case char class const continue default delete do double else enum extern false final float for if import int interface long namespace new null nullptr package private protected public return short static struct super switch template this throw true try typedef unsigned using virtual void while",
	json: "true false null",
	css: "",
};
const NAMES = {
	js: "js", jsx: "js", ts: "js", tsx: "js", javascript: "js", typescript: "js", mjs: "js",
	swift: "swift", py: "py", python: "py", rb: "py", ruby: "py", sh: "sh", bash: "sh", zsh: "sh", shell: "sh", console: "sh",
	yaml: "sh", yml: "sh", toml: "sh", dockerfile: "sh", go: "go", rust: "rust", rs: "rust", sql: "sql",
	c: "c", h: "c", cpp: "c", cs: "c", java: "c", kotlin: "c", json: "json", jsonc: "json", css: "css",
};
const KINDS = ["comment", "string", "keyword", "number"];

const BLOCK_COMMENT = String.raw`/\*[^]*?(?:\*/|$)`;
const patterns = new Map();
function patternOf(name) {
	if (!patterns.has(name)) {
		const comment = name === "py" || name === "sh" ? String.raw`(?<!\S)#[^\n]*` : name === "sql" ? String.raw`--[^\n]*|${BLOCK_COMMENT}` : name === "css" ? BLOCK_COMMENT : String.raw`//[^\n]*|${BLOCK_COMMENT}`;
		const string = String.raw`"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'` + (name === "js" || name === "go" ? "|`(?:\\\\[^]|[^`\\\\])*(?:`|$)" : "");
		const keyword = WORDS[name] ? String.raw`(?<![\w.$-])(?:${WORDS[name].replaceAll(" ", "|")})(?![\w-])` : "(?!)";
		patterns.set(name, new RegExp(String.raw`(${comment})|(${string})|(${keyword})|((?<![\w#.-])\d[\w.]*)`, name === "sql" ? "gi" : "g"));
	}
	return patterns.get(name);
}

// Returns the parts to color, in order: {start, end, kind}.
export function marks(text, lang) {
	lang = lang.toLowerCase();
	// A very long block is read as text by everyone, and coloring it would hold up the reply.
	if (text.length >= 60_000) return [];
	if (lang === "diff" || lang === "patch") {
		return [...text.matchAll(/^([+-]).*$/gm)].map((match) => ({ start: match.index, end: match.index + match[0].length, kind: match[1] === "+" ? "added" : "removed" }));
	}
	if (!Object.hasOwn(NAMES, lang)) return [];
	return [...text.matchAll(patternOf(NAMES[lang]))].map((match) => ({
		start: match.index, end: match.index + match[0].length, kind: KINDS[match.slice(1).findIndex((part) => part !== undefined)],
	}));
}

// Fills `node` with the code, its parts colored by the c-* classes in style.css.
export function colorCode(node, text, lang) {
	const parts = [];
	let at = 0;
	for (const { start, end, kind } of marks(text, lang)) {
		const span = document.createElement("span");
		span.className = `c-${kind}`;
		span.textContent = text.slice(start, end);
		parts.push(text.slice(at, start), span);
		at = end;
	}
	node.replaceChildren(...parts, text.slice(at));
}
