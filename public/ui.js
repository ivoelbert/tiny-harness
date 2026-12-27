// Small pieces every part of the page uses: finding and making elements, icons, the toast, confirming an action,
// placing a popover by its button, and the words for durations.
import { modelsFor } from "./state.js";

export const $ = (id) => document.getElementById(id);

export const el = (tag, className, text) => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
};

// Project and schedule settings keep an unavailable model visible until the person replaces it.
export function fillModels(field, model, ...before) {
	const models = modelsFor();
	field.replaceChildren(...before, ...models.map(({ label, value }) => new Option(label, value)));
	if (model && !models.some(({ value }) => value === model)) {
		const unavailable = new Option(`${model} (unavailable)`, model);
		unavailable.disabled = true;
		field.append(unavailable);
	}
	field.value = model ?? "";
}

const SVG = "http://www.w3.org/2000/svg";
// An icon from the sprite in index.html.
export function icon(name, className = "") {
	const svg = document.createElementNS(SVG, "svg");
	svg.setAttribute("class", `icon ${className}`.trim());
	svg.setAttribute("aria-hidden", "true");
	const use = document.createElementNS(SVG, "use");
	use.setAttribute("href", `#i-${name}`);
	svg.append(use);
	return svg;
}

// A rebuilt session row joins the same document clock as the title and status, even mid-cycle.
document.addEventListener("animationstart", (event) => {
	if (!/^(morph|tip)/.test(event.animationName)) return;
	for (const animation of event.target.getAnimations()) animation.startTime = 0;
});

let toastTimer;
export function toast(text, iconName = "check") {
	const node = $("toast");
	node.replaceChildren(icon(iconName), el("span", "", text));
	node.classList.add("show");
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => node.classList.remove("show"), 2600);
}

// An in-page replacement for confirm(). Resolves true when the person confirms.
export function confirmAction({ title, text, ok }) {
	const dialog = $("confirm");
	$("confirm-title").textContent = title;
	$("confirm-text").textContent = text;
	$("confirm-ok").textContent = ok;
	dialog.returnValue = "";
	dialog.showModal();
	$("confirm-ok").focus();
	return new Promise((resolve) => dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok"), { once: true }));
}

// Places a popover next to the button that opens it: above when the button is in the lower half of the window.
// `anchor` is the button, or a function that returns it for a popover several buttons open.
export function anchorPopover(popover, anchor, align = "start") {
	popover.addEventListener("beforetoggle", (event) => {
		const button = typeof anchor === "function" ? anchor() : anchor;
		if (event.newState !== "open") return button.setAttribute("aria-expanded", "false");
		button.setAttribute("aria-expanded", "true");
		const rect = button.getBoundingClientRect();
		const above = rect.top > innerHeight / 2;
		popover.classList.toggle("above", above);
		Object.assign(popover.style, {
			top: above ? "auto" : `${rect.bottom + 8}px`,
			bottom: above ? `${innerHeight - rect.top + 8}px` : "auto",
			// A menu that would run past the right edge moves left. Its width is the one its stylesheet sets.
			left: align === "start" ? `${Math.max(8, Math.min(rect.left, innerWidth - 12 - (parseFloat(getComputedStyle(popover).width) || 0)))}px` : "auto",
			right: align === "end" ? `${Math.max(12, innerWidth - rect.right)}px` : "auto",
		});
	});
}

// Opens a dialog, which is a page of Settings when it opens from there: it stands exactly over Settings with a Back
// button, so Settings reads as one dialog. Closing a page alone, as Back and Esc do, shows the one it came from.
export function showPage(dialog) {
	dialog.classList.remove("leaving");
	dialog.classList.toggle("page", $("settings").open);
	dialog.showModal();
}

// Closes every open dialog. The one on top fades, and those behind it go at once, so none of them shows on the way.
export function closeDialogs() {
	const open = [...document.querySelectorAll("dialog[open]")];
	const top = open.findLast((dialog) => dialog.classList.contains("page"));
	for (const dialog of open.reverse()) {
		if (top) dialog.classList.add(dialog === top ? "leaving" : "covered");
		dialog.close();
	}
}

// A dialog closes from any of its [data-close] buttons, and when the backdrop around it is clicked. From a page, both
// close all of Settings.
const dismiss = (dialog) => (dialog.classList.contains("page") ? closeDialogs() : dialog.close());
document.addEventListener("click", (event) => {
	const button = event.target.closest?.("dialog :is([data-close], [data-back])");
	if (!button) return;
	const dialog = button.closest("dialog");
	if (button.matches("[data-back]")) dialog.close();
	else dismiss(dialog);
});
for (const dialog of document.querySelectorAll("dialog")) {
	dialog.addEventListener("click", (event) => {
		if (event.target === dialog) dismiss(dialog);
	});
}

// A change to the whole page, such as light to dark, cross-fades instead of snapping.
export function crossfade(change) {
	if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) change();
	else document.startViewTransition(change);
}

export const duration = (ms) => {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
	return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
};
export const shortDuration = (ms) => (ms < 1000 ? `${Math.max(1, Math.round(ms / 100)) / 10}s` : ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : duration(ms));
// The log can stamp events with either `timestamp` or `written_at`.
export const timeOf = (event) => Date.parse(event.timestamp ?? event.written_at ?? "");
// A title of 80 characters may be the start of the first message, which the Worker keeps when naming fails.
export const titleText = (title) => (!title ? "New session" : title.length >= 80 ? `${title}…` : title);
export const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
