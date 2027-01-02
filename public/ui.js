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

// How a run went: a sign for each state, the agent's changing shape while it goes, and a blue dot when it waits for the person.
export const runMark = (state) => (state === "running" ? el("span", "morph small") : state === "waiting" ? el("span", "dot") : icon(`run-${state}`, `run-mark ${state}`));

// A rebuilt session row joins the same document clock as the title and status, even mid-cycle.
document.addEventListener("animationstart", (event) => {
	if (!/^(morph|tip)/.test(event.animationName)) return;
	for (const animation of event.target.getAnimations()) animation.startTime = 0;
});

let toastTimer;
// `action` is a button that takes back what the toast says. It stays longer, and as long as someone is on it.
// Over a conversation it hangs under the header (`high`), where it covers neither the composer nor the newest words.
export function toast(text, iconName = "check", action = null) {
	const node = $("toast");
	const button = action && el("button", "", action.label);
	const hide = () => {
		node.classList.remove("show");
		if (button) button.inert = true;
	};
	const wait = () => {
		clearTimeout(toastTimer);
		toastTimer = setTimeout(hide, action ? 8000 : 2600);
	};
	node.replaceChildren(icon(iconName), el("span", "", text), ...button ? [button] : []);
	node.classList.toggle("high", !!action?.high);
	node.classList.add("show");
	wait();
	if (!button) return;
	button.type = "button";
	button.onpointerenter = button.onfocus = () => clearTimeout(toastTimer);
	button.onpointerleave = button.onblur = wait;
	button.onclick = () => {
		clearTimeout(toastTimer);
		button.onpointerleave = button.onblur = null;
		hide();
		action.run();
	};
}

// An in-page replacement for confirm(). Resolves true when the person confirms.
// `safe` is for a question about something that loses nothing, so its button is not red.
export function confirmAction({ title, text, ok, safe = false }) {
	const dialog = $("confirm");
	$("confirm-title").textContent = title;
	$("confirm-text").textContent = text;
	$("confirm-ok").textContent = ok;
	$("confirm-ok").className = `btn ${safe ? "btn-primary" : "btn-danger"}`;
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

// A plain click on a link stays in this tab. Any other, such as with ⌘, is the browser's.
export function onPlainClick(link, go) {
	link.addEventListener("click", (event) => {
		if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		go(event);
	});
}

export function closeDialogs() {
	for (const dialog of [...document.querySelectorAll("dialog[open]")].reverse()) dialog.close();
}

// A dialog closes from any of its [data-close] buttons, and when the backdrop around it is clicked.
document.addEventListener("click", (event) => event.target.closest?.("dialog [data-close]")?.closest("dialog").close());
for (const dialog of document.querySelectorAll("dialog")) {
	dialog.addEventListener("click", (event) => {
		if (event.target === dialog) dialog.close();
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
