// The list of keyboard shortcuts: ⌘/ on Apple's keyboards and Ctrl+/ elsewhere, as in Slack and Notion, or a plain ?
// while nobody is typing, as on GitHub. It only describes them; each one is handled by the part of the page it acts on.
// The Mac app has more, in macos/TinyHarness/Window/Shortcuts.swift.
import { $, el } from "./ui.js";

export const onApple = /^(mac|ip)/i.test(navigator.platform);

// What is on the key, and what it is called where only a sign is.
const KEYS = onApple
	? { mod: ["⌘", "Command"], ctrl: ["⌃", "Control"], alt: ["⌥", "Option"], shift: ["⇧", "Shift"], enter: ["Return"] }
	: { mod: ["Ctrl"], ctrl: ["Ctrl"], alt: ["Alt"], shift: ["Shift"], enter: ["Enter"] };

const SHORTCUTS = {
	"Anywhere": [
		["Find projects and sessions", ["mod", "K"]],
		["Show keyboard shortcuts", ["mod", "/"]],
	],
	"Sessions": [
		["Choose a new session’s project", ["mod", "P"]],
		["Archive the open session", onApple ? ["ctrl", "mod", "A"] : ["ctrl", "alt", "A"]],
	],
	"Writing": [
		["Send", ["enter"]],
		["Start a new line", ["shift", "enter"]],
		["Mention someone in the project", ["@"]],
	],
	"Live iPhone app": [
		["Pinch", ["alt", "Drag"]],
	],
};

function key(name) {
	const [sign, title] = KEYS[name] ?? [name];
	const node = el("kbd", "", sign);
	if (title) node.title = title;
	return node;
}

$("shortcuts-list").append(...Object.entries(SHORTCUTS).flatMap(([group, rows]) => {
	const list = el("dl");
	for (const [what, keys] of rows) {
		const row = el("div"), held = el("dd");
		held.append(...keys.map(key));
		row.append(el("dt", "", what), held);
		list.append(row);
	}
	return [el("h3", "", group), list];
}));

const dialog = $("shortcuts");
export const showShortcuts = () => dialog.showModal();

document.addEventListener("keydown", (event) => {
	if (event.repeat || event.isComposing || event.defaultPrevented || event.altKey || $("app").hidden) return;
	// Shift may be held for the key itself, as for / on a German keyboard.
	const held = onApple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
	const plain = !event.metaKey && !event.ctrlKey && !event.target.closest?.("input, textarea, select, [contenteditable]");
	if (!(held && event.key === "/") && !(plain && event.key === "?")) return;
	if (!dialog.open && document.querySelector("dialog[open]")) return;
	event.preventDefault();
	if (dialog.open) dialog.close();
	else showShortcuts();
});
