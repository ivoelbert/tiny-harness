// The page: sign in with Google or GitHub, connect Claude, list sessions, show one session's events as they arrive, and send messages.
// Everything shown comes from the session's event log, so a reload or a second device shows the same thing.
import { render } from "./markdown.js";

const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
};
const SVG = "http://www.w3.org/2000/svg";
// An icon from the sprite in index.html.
function icon(name, className = "") {
	const svg = document.createElementNS(SVG, "svg");
	svg.setAttribute("class", `icon ${className}`.trim());
	svg.setAttribute("aria-hidden", "true");
	const use = document.createElementNS(SVG, "use");
	use.setAttribute("href", `#i-${name}`);
	svg.append(use);
	return svg;
}

const MODELS = [
	{ value: "opus", label: "Opus", hint: "Strong all-rounder for long tasks" },
	{ value: "fable", label: "Fable", hint: "Deepest reasoning, slower" },
	{ value: "sonnet", label: "Sonnet", hint: "Faster, for everyday work" },
];
const EFFORTS = [
	{ value: "low", label: "Low", hint: "Quick answers with little thinking." },
	{ value: "medium", label: "Med", hint: "Some thinking before each step." },
	{ value: "high", label: "High", hint: "Thorough. A good default." },
	{ value: "xhigh", label: "XHigh", hint: "More thinking for hard problems." },
	{ value: "max", label: "Max", hint: "As much thinking as it needs. Slowest." },
];
const IDEAS = [
	"Build a tiny web page and show me a screenshot",
	"Clone a GitHub repo and run its tests",
	"Write a Python script that charts some data",
];

// Who is signed in, from /api/me: their profile, and their Claude connection or null.
let me = null;
let sessions = [];
let servers = [];
// A session as the page shows it: its ID, the last stored event shown, the request that carries its event stream,
// and its transcript element. `mcpOff` is the connections switched off, which a new session keeps until it is
// created. `pending` holds tool calls waiting for their result, by tool_use ID. `startedAt` is when the running
// turn started, for the timer next to the status. A session is `ready` once its history is drawn: until then its
// transcript is built off the page, so it appears complete in one step instead of piece by piece.
const blankSession = (id) => {
	const log = el("div", "transcript");
	// A finished entrance animation is removed, so it does not play again when the transcript is shown again.
	log.addEventListener("animationend", (event) => event.target.classList.remove("enter", "reveal"));
	return { id, lastSeq: 0, stream: null, running: false, mcpOff: [], log, pending: new Map(), startedAt: 0, ready: !id, usage: null };
};
let current = blankSession(null);
// Sessions opened in this tab, most recent last, so going back to one shows it at once and reads only newer events.
const opened = new Map();
const OPENED_LIMIT = 12;
let liveText = "";
// True from pressing Send until the Worker has answered, so an older "nothing is running" does not hide the Stop button.
let sending = false;
let timer;
let model = localStorage.getItem("model") ?? "opus";
let effort = localStorage.getItem("effort") ?? "high";
if (!MODELS.some((option) => option.value === model)) model = "opus";
if (!EFFORTS.some((option) => option.value === effort)) effort = "high";

// ---- Talking to the Worker ----

async function api(method, path, body) {
	const response = await fetch(`/api${path}`, {
		method,
		headers: body === undefined ? {} : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	if (response.status === 401) {
		// Only someone who was signed in on this page had a sign-in that ended.
		showSignIn(me ? "expired" : "");
		throw new Error("Sign in to continue.");
	}
	const data = await response.json().catch(() => ({}));
	if (!response.ok) throw Object.assign(new Error(data.error ?? `The request failed (${response.status}).`), { code: data.code });
	return data;
}

// The Worker sends a keep-alive every 5 seconds. A stream that stays silent much longer died without closing,
// as one can when a deploy restarts the session, so the page drops it and reconnects from its last event.
const SILENCE_MS = 20_000;

// Reads the session's server-sent events with fetch, which reports a refused sign-in where EventSource cannot.
// When the connection ends it opens a new one after the last stored event it received.
async function follow(session) {
	let delay = 500;
	while (current === session) {
		const abort = new AbortController();
		session.stream = abort;
		let heard = Date.now();
		let silent = false;
		const watchdog = setInterval(() => {
			if (Date.now() - heard < SILENCE_MS) return;
			silent = true;
			abort.abort();
		}, 5000);
		try {
			const response = await fetch(`/api/sessions/${session.id}/stream?after=${session.lastSeq}`, { signal: abort.signal });
			if (response.status === 401) return showSignIn(me ? "expired" : "");
			if (response.status === 404) return openSession(null);
			if (!response.ok) throw new Error(String(response.status));
			delay = 500;
			const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
			let buffer = "";
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				heard = Date.now();
				buffer += value;
				const frames = buffer.split("\n\n");
				buffer = frames.pop();
				for (const frame of frames) {
					if (current !== session) return;
					const id = /^id: (\d+)$/m.exec(frame)?.[1];
					const data = /^data: (.*)$/m.exec(frame)?.[1];
					if (data === undefined) continue;
					if (id) session.lastSeq = Number(id);
					show(JSON.parse(data));
				}
			}
		} catch (error) {
			if (abort.signal.aborted && !silent) return;
		} finally {
			clearInterval(watchdog);
		}
		await new Promise((resolve) => setTimeout(resolve, delay));
		delay = Math.min(delay * 2, 8000);
	}
}

// ---- Small pieces of interface ----

let toastTimer;
function toast(text, iconName = "check") {
	const node = $("toast");
	node.replaceChildren(icon(iconName), el("span", "", text));
	node.classList.add("show");
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => node.classList.remove("show"), 2600);
}

// An in-page replacement for confirm(). Resolves true when the person confirms.
function confirmAction({ title, text, ok }) {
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
function anchorPopover(popover, anchor, align = "start") {
	popover.addEventListener("beforetoggle", (event) => {
		const button = typeof anchor === "function" ? anchor() : anchor;
		if (event.newState !== "open") return button.setAttribute("aria-expanded", "false");
		button.setAttribute("aria-expanded", "true");
		const rect = button.getBoundingClientRect();
		const above = rect.top > innerHeight / 2;
		popover.classList.toggle("above", above);
		Object.assign(popover.style, {
			top: above ? "auto" : `${rect.bottom + 6}px`,
			bottom: above ? `${innerHeight - rect.top + 6}px` : "auto",
			// A menu that would run past the right edge moves left. Its width is the one its stylesheet sets.
			left: align === "start" ? `${Math.max(8, Math.min(rect.left, innerWidth - 8 - (parseFloat(getComputedStyle(popover).width) || 0)))}px` : "auto",
			right: align === "end" ? `${Math.max(8, innerWidth - rect.right)}px` : "auto",
		});
	});
}

// Closes dialogs when the backdrop around them is clicked.
for (const dialog of document.querySelectorAll("dialog")) {
	dialog.addEventListener("click", (event) => {
		if (event.target === dialog) dialog.close();
	});
}

const duration = (ms) => {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
	return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
};
const shortDuration = (ms) => (ms < 1000 ? `${Math.max(1, Math.round(ms / 100)) / 10}s` : ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : duration(ms));
// Claude Code stamps messages with `timestamp` and its other events with `written_at`.
const timeOf = (event) => Date.parse(event.timestamp ?? event.written_at ?? "");
// A title of 80 characters may be the start of the first message, which the Worker keeps when naming fails.
const titleText = (title) => (!title ? "New session" : title.length >= 80 ? `${title}…` : title);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// ---- Sign in ----

// What the sign-in page says after a sign-in did not finish. The provider's own words are never shown.
const SIGN_IN_ERRORS = {
	cancelled: "The sign-in was cancelled. Choose an account to continue.",
	expired: "Your sign-in has ended. Sign in again to continue.",
	"no-email": "That account has no verified email address. Verify one with the provider, or use the other provider.",
	"not-invited": "tiny-harness is invite-only for now, and that account isn't on the list yet.",
	unavailable: "That way of signing in is not set up on this tiny-harness.",
	failed: "The sign-in did not finish. Please try again.",
};

let providers = null;
async function showSignIn(reason = "") {
	current.stream?.abort();
	current = blankSession(null);
	opened.clear();
	clearInterval(timer);
	me = null;
	$("app").hidden = true;
	$("signin").hidden = false;
	document.title = "Sign in · tiny-harness";
	const params = new URLSearchParams(location.search);
	// Where to come back to: the session that was open, or the one a link named.
	const next = location.pathname.startsWith("/s/") ? location.pathname : params.get("next") ?? "/";
	if (location.pathname !== "/signin") history.replaceState(null, "", next === "/" ? "/signin" : `/signin?next=${encodeURIComponent(next)}`);
	$("signin-error").replaceChildren(...(SIGN_IN_ERRORS[reason] ? [icon("info"), el("span", "", SIGN_IN_ERRORS[reason])] : []));
	providers ??= await fetch("/auth/providers").then((response) => response.json()).then((body) => body.providers, () => []);
	$("providers").replaceChildren(
		...providers.map((provider) => {
			const link = el("a", "btn btn-secondary btn-block provider");
			link.href = `/auth/${provider.id}${next === "/" ? "" : `?next=${encodeURIComponent(next)}`}`;
			link.append(icon(provider.id), el("span", "", `Continue with ${provider.title}`));
			// Leaving for the provider can take a moment; the button says so instead of looking idle.
			link.addEventListener("click", () => {
				for (const other of $("providers").children) other.classList.add("leaving");
				link.classList.add("chosen");
			});
			return link;
		}),
	);
	if (providers.length === 0) $("signin-error").replaceChildren(icon("info"), el("span", "", "No way of signing in is set up yet. Whoever runs this tiny-harness adds Google or GitHub with npm run sign-in."));
}
// Coming back with Back from a provider's page shows the buttons as they were.
window.addEventListener("pageshow", (event) => {
	if (event.persisted) for (const link of $("providers").children) link.classList.remove("leaving", "chosen");
});

async function signOut() {
	await fetch("/auth/signout", { method: "POST" }).catch(() => {});
	localStorage.removeItem(usageKey());
	location.replace("/signin");
}

async function start() {
	const params = new URLSearchParams(location.search);
	if (location.pathname === "/signin" && params.has("error")) return showSignIn(params.get("error"));
	try {
		[me, sessions, servers] = await Promise.all([api("GET", "/me"), api("GET", "/sessions"), api("GET", "/mcp")]);
	} catch {
		return;
	}
	if (location.pathname === "/signin") history.replaceState(null, "", "/");
	$("signin").hidden = true;
	$("app").hidden = false;
	// Before accounts, the last reading was kept under one key for everyone who used this browser.
	localStorage.removeItem("usage");
	renderAccount();
	renderSessions();
	// Links from before sessions had their own path put the ID after "#".
	const linked = idFromPath() ?? (location.hash.slice(1) || null);
	await openSession(sessions.some((session) => session.id === linked) ? linked : null);
	// Coming back from a provider's sign-in page: show the result where the sign-in started.
	const notice = sessionStorage.getItem("mcpNotice");
	if (notice) {
		sessionStorage.removeItem("mcpNotice");
		openConnections();
		$("mcp-notice").replaceChildren(icon("check"), el("span", "", notice));
	}
}

// ---- The account, and its Claude ----

function renderAccount() {
	const profile = me.profile ?? { name: "Owner", email: "" };
	$("account-name").textContent = profile.name;
	$("menu-name").textContent = profile.name;
	$("menu-email").textContent = profile.email;
	$("menu-email").hidden = !profile.email;
	$("avatar-letter").textContent = profile.name.slice(0, 1).toUpperCase();
	const img = $("avatar-img");
	if (profile.avatar && !img.dataset.loaded) {
		img.onload = () => {
			img.hidden = false;
			img.dataset.loaded = "1";
		};
		img.src = "/auth/avatar";
	}
	const state = me.claude?.state ?? "none";
	const connected = state === "connected";
	$("account-sub").textContent = connected ? "Claude plan" : state === "ended" ? "Reconnect Claude" : "Claude not connected";
	$("account-sub").classList.toggle("warn", !connected);
	$("menu-claude").textContent = connected ? "Connected" : state === "ended" ? "Reconnect" : "Connect";
	$("menu-claude").classList.toggle("on", connected);
	$("connect-claude").hidden = connected;
	$("ideas").hidden = !connected;
	$("connect-claude-title").textContent = state === "ended" ? "Reconnect Claude" : "Connect your Claude plan";
	$("connect-claude-text").textContent = state === "ended" ? "Your Claude connection ended. Sign in again to keep working." : "Sessions run on your Pro or Max plan. It takes a minute, once.";
	$("connect-claude-button").textContent = state === "ended" ? "Reconnect" : "Connect";
	// The plan's usage, from the last turn in this browser, while that plan is still the one connected.
	if (!connected) {
		localStorage.removeItem(usageKey());
		$("usage").hidden = true;
	} else if ($("usage").hidden) showUsage(JSON.parse(localStorage.getItem(usageKey()) ?? "null"));
}

let meTimer;
// Asks again who is signed in, as after a turn that failed because Anthropic no longer accepted the plan.
async function refreshMe() {
	try {
		me = await api("GET", "/me");
		renderAccount();
	} catch {}
}

// The theme, from theme.js, which applied the stored one before the page painted. The picker shows each theme as a
// small page in its own colors. Picking one leaves the dialog open, so the person sees the page change behind it.
const THEMES = [
	{ value: "warm", label: "Warm" },
	{ value: "volt", label: "Volt" },
	{ value: "riso", label: "Riso" },
	{ value: "klein", label: "Klein" },
	{ value: "bauhaus", label: "Bauhaus" },
	{ value: "panel", label: "Panel" },
];
$("theme-options").replaceChildren(
	...THEMES.map((option) => {
		const card = el("button", "theme-card");
		card.type = "button";
		card.setAttribute("role", "radio");
		card.dataset.themeChoice = option.value;
		const preview = $("theme-preview").content.firstElementChild.cloneNode(true);
		preview.dataset.theme = option.value;
		card.append(preview, el("span", "theme-name", option.label));
		return card;
	}),
);
function renderThemes(theme) {
	$("menu-theme").textContent = THEMES.find((option) => option.value === theme).label;
	for (const card of $("theme-options").children) card.setAttribute("aria-checked", String(card.dataset.themeChoice === theme));
}
renderThemes(document.documentElement.dataset.theme ?? "warm");
$("theme-options").addEventListener("click", (event) => {
	const theme = event.target.closest("[data-theme-choice]")?.dataset.themeChoice;
	if (!theme) return;
	localStorage.setItem("theme", theme);
	renderThemes(theme);
	crossfade(() => applyTheme(theme));
});
$("close-theme").addEventListener("click", () => $("theme").close());
function crossfade(change) {
	if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) change();
	else document.startViewTransition(change);
}

// Light and dark, from the account menu: Auto follows the device. The menu stays open, so the person sees the change.
const APPEARANCES = [
	{ value: "auto", label: "Auto" },
	{ value: "light", label: "Light" },
	{ value: "dark", label: "Dark" },
];
function renderAppearance(appearance) {
	$("appearance-options").replaceChildren(
		...APPEARANCES.map((option) => {
			const button = el("button", "", option.label);
			button.type = "button";
			button.setAttribute("role", "radio");
			button.setAttribute("aria-checked", String(option.value === appearance));
			button.addEventListener("click", () => {
				if (option.value === "auto") localStorage.removeItem("appearance");
				else localStorage.setItem("appearance", option.value);
				renderAppearance(option.value);
				crossfade(() => applyAppearance(option.value));
			});
			return button;
		}),
	);
}
renderAppearance(document.documentElement.dataset.appearance ?? "auto");

anchorPopover($("account-menu"), $("account-button"));
$("account-menu").addEventListener("click", (event) => {
	const item = event.target.closest("[data-action]");
	if (!item) return;
	$("account-menu").hidePopover();
	$("app").classList.remove("menu-open");
	if (item.dataset.action === "claude") openClaude();
	else if (item.dataset.action === "connections") openConnections();
	else if (item.dataset.action === "theme") $("theme").showModal();
	else void signOut();
});

const claudeDialog = $("claude");
const claudeForm = $("claude-form");
const codeField = $("claude-code");
const longDate = (time) => new Date(time).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
// What a refused connection means for the person. Claude Code's own wording is not shown: it speaks of a terminal.
const CLAUDE_REFUSALS = {
	code: "That code didn't work. Each code works once, for a few minutes. Open claude.ai again for a new one.",
	policy: "Your Claude organization doesn't allow connecting Claude outside Anthropic's own apps. Ask its admin, or use a personal plan.",
	"on-hold": "Anthropic has put this Claude account on hold. claude.ai has the details.",
	failed: "Claude couldn't finish connecting. Open claude.ai again and try once more.",
};

// The dialog shows the two steps, or the connected plan. Both are in the dialog from the start, so it only swaps them.
function showClaudeState(connected) {
	claudeForm.hidden = connected;
	$("claude-done").hidden = !connected;
	if (!connected) return;
	$("claude-when").textContent = longDate(me.claude.connectedAt);
	$("claude-until").textContent = longDate(me.claude.expiresAt);
}

// The claude.ai address takes a few seconds to prepare, so the dialog asks for it as soon as it opens.
// Until it is there the button says so, at the same size.
function setOpenLink(url) {
	const link = $("claude-open");
	link.classList.toggle("busy", !url);
	link.classList.remove("done");
	$("claude-step-open").classList.remove("done");
	if (url) {
		link.href = url;
		link.removeAttribute("aria-disabled");
	} else {
		link.removeAttribute("href");
		link.setAttribute("aria-disabled", "true");
	}
	$("claude-open-label").textContent = url ? "Open claude.ai" : "Preparing sign-in";
}
let preparing = 0;
async function prepareSignIn() {
	const attempt = ++preparing;
	setOpenLink(null);
	try {
		const step = await api("POST", "/claude");
		if (attempt !== preparing) return;
		if (step.step === "open") setOpenLink(step.url);
		else showClaudeError(step.reason);
	} catch (error) {
		if (attempt === preparing) showClaudeError("failed");
	}
}
function showClaudeError(reason) {
	$("claude-error").textContent = CLAUDE_REFUSALS[reason] ?? CLAUDE_REFUSALS.failed;
	if (reason === "code") codeField.setAttribute("aria-invalid", "true");
}
function clearClaudeError() {
	$("claude-error").textContent = "";
	codeField.removeAttribute("aria-invalid");
}

function openClaude() {
	claudeForm.reset();
	clearClaudeError();
	const connected = me.claude?.state === "connected";
	$("claude-title").textContent = me.claude?.state === "ended" ? "Reconnect Claude" : "Connect your Claude plan";
	$("claude-lede").textContent =
		me.claude?.state === "ended"
			? "Your Claude connection ended, so sessions can't run. Sign in again; your sessions and their files are untouched."
			: "Sign in to Claude once. Every session then runs on your plan, the way Claude Code does on your own computer.";
	showClaudeState(connected);
	if (!connected) void prepareSignIn();
	claudeDialog.showModal();
	if (connected) $("claude-done").querySelector(".btn-primary").focus();
}
for (const button of claudeDialog.querySelectorAll("[data-close]")) button.addEventListener("click", () => claudeDialog.close());
$("connect-claude-button").addEventListener("click", openClaude);
// claude.ai opens in a new tab. Step one is done, and the field waits for the code when the person comes back.
$("claude-open").addEventListener("click", (event) => {
	if (!$("claude-open").href) return event.preventDefault();
	$("claude-step-open").classList.add("done");
	clearClaudeError();
	codeField.focus();
});
codeField.addEventListener("input", clearClaudeError);
// A pasted code is sent at once; there is nothing else to do with it.
codeField.addEventListener("paste", () => setTimeout(() => codeField.value.trim().length >= 8 && claudeForm.requestSubmit(), 0));
claudeForm.addEventListener("submit", async (event) => {
	event.preventDefault();
	const button = $("claude-submit");
	if (button.disabled) return;
	button.disabled = true;
	codeField.readOnly = true;
	// Claude Code takes a few seconds to finish; the button says what is happening only if it takes that long.
	const slow = setTimeout(() => button.classList.add("busy"), 250);
	try {
		const step = await api("POST", "/claude/code", { code: codeField.value.trim() });
		if (step.step === "connected") {
			me.claude = step.claude;
			renderAccount();
			showClaudeState(true);
			$("claude-done").querySelector(".btn-primary").focus();
		} else {
			showClaudeError(step.reason);
			// A code works once, so a refused one comes with a fresh sign-in.
			if (step.again) {
				preparing++;
				setOpenLink(step.again);
				codeField.value = "";
			}
		}
	} catch {
		showClaudeError("failed");
	} finally {
		clearTimeout(slow);
		button.classList.remove("busy");
		button.disabled = false;
		codeField.readOnly = false;
	}
});
$("claude-remove").addEventListener("click", async () => {
	claudeDialog.close();
	const ok = await confirmAction({
		title: "Disconnect Claude?",
		text: "Sessions stop running on your plan until you connect it again. Your sessions and their files stay. To revoke the connection at Anthropic too, open claude.ai, then Settings, then Claude Code.",
		ok: "Disconnect",
	});
	if (!ok) return;
	try {
		await api("DELETE", "/claude");
		me.claude = null;
		renderAccount();
		toast("Claude is disconnected");
	} catch (error) {
		toast(error.message, "alert");
	}
});

// A session's address is /s/<id>. Back and forward move between the sessions opened in this tab.
const pathOf = (id) => (id ? `/s/${id}` : "/");
const idFromPath = () => /^\/s\/([^/]+)$/.exec(location.pathname)?.[1] ?? null;
window.addEventListener("popstate", () => {
	const id = idFromPath();
	if (!$("app").hidden && id !== current.id) void openSession(id && sessions.some((session) => session.id === id) ? id : null, { history: "none" });
});

// ---- Sessions ----

function groupOf(time) {
	const day = new Date();
	day.setHours(0, 0, 0, 0);
	const start = day.getTime();
	if (time >= start) return "Today";
	if (time >= start - 86_400_000) return "Yesterday";
	if (time >= start - 6 * 86_400_000) return "Previous 7 days";
	return "Older";
}

function renderSessions() {
	// The list is drawn again when a session's name or state changes, which would end a rename in progress.
	if (renaming) return;
	const nodes = [];
	let group = "";
	for (const session of sessions) {
		const name = groupOf(session.updatedAt);
		if (name !== group) nodes.push(el("p", "group-label", (group = name)));
		const date = new Date(session.updatedAt);
		// A link, so it can open in another tab. A plain click switches here.
		const button = el("a", "session");
		button.href = pathOf(session.id);
		button.title = titleText(session.title);
		if (session.id === current.id) button.setAttribute("aria-current", "page");
		const time = el("time", "", name === "Today" ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : date.toLocaleDateString(undefined, { month: "short", day: "numeric" }));
		time.dateTime = date.toISOString();
		button.append(el("span", `session-title${session.id === renamed ? " renamed" : ""}`, titleText(session.title)));
		if (session.id === current.id && current.running && current.ready) button.append(el("span", "live"));
		else button.append(time);
		button.addEventListener("contextmenu", (event) => openContextMenu(event, button, session.id));
		button.addEventListener("click", (event) => {
			if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
			event.preventDefault();
			if (event.target.closest(".rename-field")) return;
			void openSession(session.id, { history: "push" });
		});
		nodes.push(button);
	}
	if (sessions.length === 0) nodes.push(el("p", "sessions-empty", "Your sessions appear here."));
	$("sessions").replaceChildren(...nodes);
	renamed = null;
}

// A session's name arrives a moment after its first message, and fades in where "New session" was.
let renamed = null;
function showTitle(title) {
	const listed = sessions.find((session) => session.id === current.id);
	if (!listed || listed.title === title) return;
	listed.title = title;
	if (renaming) return;
	$("title").textContent = titleText(title);
	document.title = `${$("title").textContent} · tiny-harness`;
	if (current.ready) {
		renamed = current.id;
		$("title").classList.remove("renamed");
		void $("title").offsetWidth;
		$("title").classList.add("renamed");
	}
	renderSessions();
}

// `history` says how the address changes: "push" for a session the person chose, "replace" when the page
// moves on by itself, and "none" when the address already names the session, as after Back.
async function openSession(id, { history: how = "replace" } = {}) {
	current.stream?.abort();
	const session = (current = opened.get(id) ?? blankSession(id));
	if (id) {
		opened.delete(id);
		opened.set(id, session);
		if (opened.size > OPENED_LIMIT) opened.delete(opened.keys().next().value);
	}
	following = true;
	mount(session.ready ? session.log : loader);
	setLive("", "");
	$("app").classList.remove("menu-open");
	if (how === "push" && location.pathname !== pathOf(id)) history.pushState(null, "", pathOf(id));
	else if (how !== "none") history.replaceState(null, "", pathOf(id));
	$("title").textContent = titleText(sessions.find((candidate) => candidate.id === id)?.title);
	document.title = id ? `${$("title").textContent} · tiny-harness` : "tiny-harness";
	$("session-menu-button").hidden = !id;
	$("welcome").hidden = Boolean(id);
	paintRunning();
	renderSessions();
	renderSessionMcp();
	if (matchMedia("(hover: hover)").matches) $("input").focus();
	// A session left before its name arrived gets the name from the list.
	void api("GET", "/sessions")
		.then((fresh) => {
			let changed = false;
			for (const listed of sessions) {
				const title = fresh.find((other) => other.id === listed.id)?.title;
				if (title && title !== listed.title) [listed.title, changed] = [title, true];
			}
			if (changed) renderSessions();
		})
		.catch(() => {});
	if (!id) return;
	void follow(session);
	try {
		const view = await api("GET", `/sessions/${id}`);
		if (current !== session) return;
		session.mcpOff = view.mcpOff ?? [];
		renderSessionMcp();
	} catch {}
}

$("new").addEventListener("click", () => openSession(null, { history: "push" }));
document.querySelector(".brand").addEventListener("click", (event) => {
	if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
	event.preventDefault();
	void openSession(null, { history: "push" });
});
$("menu").addEventListener("click", () => $("app").classList.toggle("menu-open"));
$("scrim").addEventListener("click", () => $("app").classList.remove("menu-open"));
document.addEventListener("keydown", (event) => {
	if (event.key === "Escape") $("app").classList.remove("menu-open");
});
// ---- Renaming and deleting ----

// The session menu acts on the open session from the header's button, and on any session from a right-click on
// its entry in the list. Both show the same items.
const contextMenu = $("session-menu").cloneNode(true);
contextMenu.id = "session-context";
document.body.append(contextMenu);
let contextFor = null;
anchorPopover($("session-menu"), $("session-menu-button"), "end");
for (const [menu, target, inList] of [[$("session-menu"), () => current.id, false], [contextMenu, () => contextFor, true]]) {
	menu.addEventListener("click", (event) => {
		const item = event.target.closest("[data-action]");
		if (!item) return;
		menu.hidePopover();
		const id = target();
		if (!id) return;
		if (item.dataset.action === "rename") renameSession(id, inList);
		else void deleteSession(id);
	});
}
contextMenu.addEventListener("toggle", (event) => {
	if (event.newState === "closed") document.querySelector(".session.menu-target")?.classList.remove("menu-target");
});

function openContextMenu(event, entry, id) {
	event.preventDefault();
	contextFor = id;
	if (contextMenu.matches(":popover-open")) contextMenu.hidePopover();
	document.querySelector(".session.menu-target")?.classList.remove("menu-target");
	entry.classList.add("menu-target");
	// The menu key and Shift+F10 open it below the entry instead of at the pointer.
	const rect = entry.getBoundingClientRect();
	const x = event.clientX || rect.left + 10;
	const y = event.clientY || rect.bottom + 4;
	contextMenu.showPopover();
	Object.assign(contextMenu.style, {
		left: `${Math.max(8, Math.min(x, innerWidth - 8 - contextMenu.offsetWidth))}px`,
		top: `${Math.max(8, Math.min(y, innerHeight - 8 - contextMenu.offsetHeight))}px`,
	});
}

async function deleteSession(id) {
	const ok = await confirmAction({ title: "Delete this session?", text: "Its container, its files, and its conversation are deleted. This cannot be undone.", ok: "Delete session" });
	if (!ok) return;
	try {
		await api("DELETE", `/sessions/${id}`);
	} catch (error) {
		return toast(error.message, "alert");
	}
	sessions = sessions.filter((session) => session.id !== id);
	opened.delete(id);
	if (current.id === id) await openSession(null);
	else renderSessions();
	toast("Session deleted");
}

// Turns a session's name into a text field where the menu was opened: its entry in the list, or the header.
// Enter or leaving the field saves, and Escape keeps the old name.
let renaming = false;
function renameSession(id, inList) {
	const listed = sessions.find((session) => session.id === id);
	if (!listed || renaming) return;
	const holder = inList ? document.querySelector(`.session[href="${pathOf(id)}"] .session-title`) : $("title");
	if (!holder) return;
	renaming = true;
	const field = el("input", "rename-field");
	field.value = listed.title;
	field.placeholder = "New session";
	field.maxLength = 80;
	field.spellcheck = false;
	field.setAttribute("aria-label", "Session name");
	holder.replaceChildren(field);
	holder.classList.add("renaming");
	field.focus();
	field.select();
	let done = false;
	const finish = async (save) => {
		if (done) return;
		done = true;
		renaming = false;
		holder.classList.remove("renaming");
		const before = listed.title;
		const title = field.value.trim().replace(/\s+/g, " ");
		const changed = save && title !== "" && title !== before;
		if (changed) listed.title = title;
		const shown = () => {
			if (id === current.id) {
				$("title").textContent = titleText(listed.title);
				document.title = `${$("title").textContent} · tiny-harness`;
			}
			renderSessions();
		};
		shown();
		if (!changed) return;
		try {
			await api("PATCH", `/sessions/${id}`, { title });
		} catch (error) {
			listed.title = before;
			shown();
			toast(error.message, "alert");
		}
	};
	field.addEventListener("keydown", (event) => {
		if (event.key === "Enter" && !event.isComposing) {
			event.preventDefault();
			void finish(true);
		} else if (event.key === "Escape") {
			event.stopPropagation();
			void finish(false);
		}
	});
	field.addEventListener("blur", () => void finish(true));
}

// ---- Composer ----

const input = $("input");
const updateSend = () => {
	$("send").disabled = !input.value.trim();
};
input.addEventListener("input", () => {
	input.style.height = "auto";
	input.style.height = `${input.scrollHeight}px`;
	// The box scrolls only once it reaches its maximum height, so a short message shows no scrollbar.
	input.classList.toggle("full", input.scrollHeight > input.clientHeight);
	updateSend();
});
input.addEventListener("keydown", (event) => {
	if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
		event.preventDefault();
		$("composer").requestSubmit();
	}
});

$("ideas").replaceChildren(
	...IDEAS.map((text) => {
		const button = el("button", "idea");
		button.type = "button";
		button.append(icon("spark"), el("span", "", text));
		button.addEventListener("click", () => {
			input.value = text;
			input.dispatchEvent(new Event("input"));
			input.focus();
		});
		return button;
	}),
);

// The model and effort menu.
function renderModelMenu() {
	const chosenModel = MODELS.find((option) => option.value === model);
	const chosenEffort = EFFORTS.find((option) => option.value === effort);
	$("model-label").textContent = chosenModel.label;
	$("effort-label").textContent = chosenEffort.label === "Med" ? "Medium" : chosenEffort.label;
	$("model-options").replaceChildren(
		...MODELS.map((option) => {
			const item = el("button", "menu-item");
			item.type = "button";
			item.setAttribute("role", "radio");
			item.setAttribute("aria-checked", String(option.value === model));
			const text = el("span", "option-text");
			text.append(el("span", "", option.label), el("small", "", option.hint));
			item.append(text, icon("check", "option-check"));
			item.addEventListener("click", () => {
				model = option.value;
				localStorage.setItem("model", model);
				renderModelMenu();
			});
			return item;
		}),
	);
	$("effort-options").replaceChildren(
		...EFFORTS.map((option) => {
			const item = el("button", "", option.label);
			item.type = "button";
			item.setAttribute("role", "radio");
			item.setAttribute("aria-checked", String(option.value === effort));
			item.addEventListener("click", () => {
				effort = option.value;
				localStorage.setItem("effort", effort);
				renderModelMenu();
			});
			return item;
		}),
	);
	$("effort-hint").textContent = chosenEffort.hint;
}
renderModelMenu();
anchorPopover($("model-menu"), $("model-button"));
$("model-menu").addEventListener("toggle", (event) => {
	if (event.newState === "closed" && matchMedia("(hover: hover)").matches) input.focus();
});

$("composer").addEventListener("submit", async (event) => {
	event.preventDefault();
	const text = input.value;
	if (!text.trim() || current.running) return;
	sending = true;
	setRunning(true, "Starting");
	// The message moves from the composer to the conversation at once, and comes back if it could not be sent.
	input.value = "";
	input.dispatchEvent(new Event("input"));
	const sent = (current.sent = { text, node: showUserMessage(text, model, effort) });
	try {
		if (!current.id) {
			const chosen = current.mcpOff;
			const session = await api("POST", "/sessions");
			sessions.unshift(session);
			// The page already shows this session, so it keeps its transcript and only starts reading its events.
			current.id = session.id;
			opened.set(session.id, current);
			history.replaceState(null, "", pathOf(session.id));
			$("session-menu-button").hidden = false;
			void follow(current);
			if (chosen.length > 0) current.mcpOff = (await api("PUT", `/sessions/${session.id}/mcp`, { off: chosen })).off;
			renderSessionMcp();
			setRunning(true, "Starting the container");
		}
		const answer = await api("POST", `/sessions/${current.id}/messages`, { text, model, effort });
		if (!answer.accepted) throw new Error(answer.reason);
		const session = sessions.find((candidate) => candidate.id === current.id);
		if (session) session.updatedAt = Date.now();
		sessions.sort((a, b) => b.updatedAt - a.updatedAt);
		renderSessions();
	} catch (error) {
		setRunning(false);
		if (current.sent === sent) {
			sent.node.remove();
			current.sent = null;
		}
		if (!input.value) {
			input.value = text;
			input.dispatchEvent(new Event("input"));
		}
		if (error.code === "claude-missing") {
			me.claude = me.claude && { ...me.claude, state: "ended" };
			renderAccount();
			openClaude();
		} else toast(error.message, "alert");
	} finally {
		sending = false;
	}
});

$("stop").addEventListener("click", async () => {
	$("stop").disabled = true;
	setStatus("Stopping");
	await api("POST", `/sessions/${current.id}/stop`).catch(() => {});
});

function setStatus(text) {
	$("status-text").textContent = text;
}

function setRunning(running, label = "Working") {
	const changed = current.running !== running;
	current.running = running;
	if (running) current.startedAt ||= Date.now();
	else current.startedAt = 0;
	if (!current.ready) return;
	paintRunning(label);
	if (changed) renderSessions();
}

// Shows whether the open session is running: Stop or Send, and the status line with its timer.
function paintRunning(label = "Working") {
	const running = current.running && current.ready;
	$("send").hidden = running;
	$("stop").hidden = !running;
	$("stop").disabled = false;
	$("status").hidden = !running;
	$("live-dot").hidden = !running;
	if (running) setStatus(label);
	clearInterval(timer);
	if (!running) return;
	// -1 means a replayed turn whose first timestamped event has not arrived yet.
	const tick = () => {
		$("status-time").textContent = current.startedAt > 0 ? duration(Date.now() - current.startedAt) : "";
	};
	tick();
	timer = setInterval(tick, 1000);
}

// ---- Showing events ----

const scroller = $("scroll");
const nearBottom = (margin = 80) => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < margin;
const toBottom = () => {
	scroller.scrollTop = scroller.scrollHeight;
};
// Keeps the newest output in view unless the reader has scrolled up. Only output that arrives while the reader
// watches animates in; history drawn off the page does not.
function append(parent, ...nodes) {
	if (!current.ready) return parent.append(...nodes);
	const pinned = nearBottom();
	if (parent === current.log) for (const node of nodes) node.classList.add("enter");
	parent.append(...nodes);
	if (pinned) toBottom();
}

// Whether the view follows the newest output. Content that grows later, such as a picture that finishes
// loading, keeps a following view at the bottom. Only scrolling up stops following, because a scroll event
// can arrive after the content already grew.
let following = true;
let lastTop = 0;
const updateScrollUi = () => {
	$("bar").classList.toggle("scrolled", scroller.scrollTop > 4);
	$("to-bottom").hidden = nearBottom(240);
};
scroller.addEventListener("scroll", () => {
	if (nearBottom()) following = true;
	else if (scroller.scrollTop < lastTop - 2) following = false;
	lastTop = scroller.scrollTop;
	updateScrollUi();
}, { passive: true });
new ResizeObserver(() => {
	if (following) toBottom();
	updateScrollUi();
}).observe($("column"));
$("to-bottom").addEventListener("click", () => scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" }));

// Shown in place of a transcript while its history loads. It fades in only when loading takes long enough to notice.
const loader = el("div", "transcript loading");
loader.setAttribute("aria-label", "Loading the session");
loader.append(el("div", "bone user-bone"), el("div", "bone"), el("div", "bone"), el("div", "bone short"));

// Puts a transcript in the column and shows its newest part.
function mount(node) {
	const shown = $("column").querySelector(":scope > .transcript");
	if (shown !== node) shown.replaceWith(node);
	// An entrance cut short when the transcript was last taken off the page would otherwise play again.
	node.classList.remove("reveal");
	for (const entering of node.querySelectorAll(".enter")) entering.classList.remove("enter");
	toBottom();
	lastTop = scroller.scrollTop;
	updateScrollUi();
}

// Shows a session whose history is drawn: once the newest pictures are decoded, so none of them grows the page
// after it appears, and at most a moment later.
async function reveal(session) {
	const pictures = [...session.log.querySelectorAll("img")].slice(-6);
	await Promise.race([Promise.all(pictures.map((image) => image.decode().catch(() => {}))), new Promise((resolve) => setTimeout(resolve, 800))]);
	if (current !== session) return;
	session.ready = true;
	following = true;
	mount(session.log);
	session.log.classList.add("reveal");
	paintRunning();
	renderSessions();
	if (session.usage) showUsage(session.usage);
}

// Gives each code block in a rendered reply a header with its language and a copy button.
function decorateCode(container) {
	for (const pre of container.querySelectorAll(":scope > pre, blockquote > pre")) {
		const box = el("div", "code");
		const head = el("div", "code-head");
		const lang = pre.dataset.lang;
		head.append(el("span", "", lang || "text"), el("span", "grow"));
		const copy = el("button", "copy");
		copy.type = "button";
		copy.append(icon("copy"), el("span", "", "Copy"));
		copy.addEventListener("click", async () => {
			await navigator.clipboard.writeText(pre.textContent);
			copy.classList.add("done");
			copy.replaceChildren(icon("check"), el("span", "", "Copied"));
			setTimeout(() => {
				copy.classList.remove("done");
				copy.replaceChildren(icon("copy"), el("span", "", "Copy"));
			}, 1600);
		});
		head.append(copy);
		pre.replaceWith(box);
		box.append(head, pre);
	}
}

function renderReply(node, text) {
	render(node, text);
	decorateCode(node);
}

function note(text, iconName, className = "") {
	const node = el("p", `note ${className}`.trim());
	if (iconName) node.append(icon(iconName));
	node.append(el("span", "", text));
	append(current.log, node);
}

function problem(text) {
	const node = el("div", "problem");
	node.append(icon("alert"), el("span", "", text));
	append(current.log, node);
}

function setLive(kind, text) {
	liveText = text;
	const live = $("live");
	if (kind === "text") renderReply(live, text);
	else live.replaceChildren();
	if (kind && current.running) setStatus({ text: "Writing", thinking: "Thinking", tool_use: "Writing a command" }[kind] ?? "Working");
	if (kind === "text" && nearBottom(200)) toBottom();
}

const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((block) => block.text ?? `[${block.type}]`).join("\n"));

// A run of commands shares one card. A reply or note between them starts a new card.
function stepsCard() {
	const last = current.log.lastElementChild;
	if (last?.classList.contains("steps")) return last;
	const steps = el("div", "steps");
	append(current.log, steps);
	return steps;
}

function showUserMessage(text, modelName, effortName) {
	$("welcome").hidden = true;
	const turn = el("div", "turn-start");
	turn.append(el("div", "user", text));
	if (modelName) turn.append(el("div", "turn-meta", `${MODEL_NAMES[modelName] ?? modelName} · ${EFFORT_NAMES[effortName] ?? effortName} effort`));
	append(current.log, turn);
	if (current.ready) toBottom();
	return turn;
}

function showAssistantBlock(block, at, streamed) {
	if (block.type === "text" && block.text.trim()) {
		const message = el("div", "assistant");
		renderReply(message, block.text);
		append(current.log, message);
		if (streamed) message.classList.remove("enter");
	} else if (block.type === "thinking" && block.thinking?.trim()) {
		const details = el("details", "thinking");
		const summary = el("summary");
		summary.append(icon("chevron-right", "icon-sm"), el("span", "", "Thought"));
		details.append(summary, el("div", "", block.thinking));
		append(current.log, details);
	} else if (block.type === "tool_use") {
		const command = block.input?.command;
		const description = block.input?.description;
		const firstLine = (command ?? block.name).split("\n")[0];
		const tool = stepRow(icon("terminal"), description ? description + (block.input.run_in_background ? " (background)" : "") : firstLine, description ? firstLine : undefined);
		if (!description) tool.querySelector(".tool-title").classList.add("mono");
		tool.dataset.started = String(at);
		if (current.running) tool.querySelector(".tool-meta").append(el("span", "spinner"));
		tool.querySelector(".tool-body > div").append(el("pre", "cmd", command ?? `${block.name} ${JSON.stringify(block.input)}`));
		current.pending.set(block.id, tool);
		append(stepsCard(), tool);
		if (current.running) setStatus(description || "Running a command");
	}
}

// One row of a steps card: a mark, a title, an optional dim detail, facts on the right, and a body it opens to.
function stepRow(mark, title, detail, className = "") {
	const row = el("div", `tool ${className}`.trim());
	const head = el("button", "tool-head");
	head.type = "button";
	head.setAttribute("aria-expanded", "false");
	const box = el("span", "tool-icon");
	box.append(mark);
	const text = el("span", "tool-text");
	text.append(el("span", "tool-title", title));
	if (detail !== undefined) text.append(el("span", "tool-cmd", detail));
	head.append(box, text, el("span", "tool-meta"), icon("chevron-right", "tool-chev"));
	const body = el("div", "tool-body");
	body.append(el("div"));
	head.addEventListener("click", () => {
		const open = row.classList.toggle("open");
		head.setAttribute("aria-expanded", String(open));
	});
	row.append(head, body);
	return row;
}

// Calls the agent made to an MCP server. Calls in a row to the same server share one row of the steps card,
// which says which tools were called and opens to list each call.
function showMcpCall(event) {
	const card = stepsCard();
	let group = card.lastElementChild;
	if (!group?.classList.contains("mcp-group") || group.dataset.server !== event.server) {
		const server = servers.find((candidate) => candidate.name === event.server);
		const mark = MARKS[event.server] ? icon(MARKS[event.server]) : el("span", "letter", (server ? titleOf(server) : event.server).slice(0, 1).toUpperCase());
		group = stepRow(mark, server ? titleOf(server) : event.server, "", "mcp-group");
		group.dataset.server = event.server;
		group.calls = [];
		group.querySelector(".tool-body > div").append(el("div", "calls"));
		append(card, group);
	}
	group.calls.push(event);
	const { calls } = group;
	// "file_read ×6, file_list", in the order the tools were first called.
	const counts = new Map();
	for (const call of calls) counts.set(call.tool, (counts.get(call.tool) ?? 0) + 1);
	group.querySelector(".tool-cmd").textContent = [...counts].map(([tool, n]) => (n > 1 ? `${tool} ×${n}` : tool)).join(", ");
	const failed = calls.filter((call) => !call.ok).length;
	const facts = [calls.length === 1 ? shortDuration(event.ms) : plural(calls.length, "call")];
	if (failed > 0) facts.push(`${failed} failed`);
	group.querySelector(".tool-meta").textContent = facts.join(" · ");
	group.classList.toggle("failed", failed > 0);

	const row = el("div", `call${event.ok ? "" : " failed"}`);
	row.append(icon(event.ok ? "check" : "x", "call-status"), el("span", "call-tool", event.tool));
	const args = (event.arguments ?? "").trim();
	const argsNode = el("span", "call-args");
	argsNode.title = args;
	// An object of arguments reads as its keys and values. Anything else, such as text cut at 2,000 characters, shows as sent.
	let parsed;
	try {
		parsed = JSON.parse(args);
	} catch {}
	if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
		Object.entries(parsed).forEach(([key, value], index) => {
			if (index > 0) argsNode.append("  ");
			argsNode.append(el("span", "call-key", key), " ", typeof value === "string" ? value : JSON.stringify(value));
		});
	} else argsNode.textContent = args;
	row.append(argsNode, el("span", "call-ms", shortDuration(event.ms)));
	if (!event.ok && event.error) row.append(el("span", "call-error", event.error));
	group.querySelector(".calls").append(row);
}

// A picture a command returned to the agent. Only the formats Claude Code produces are drawn, as data in the page.
const PICTURE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const isPicture = (part) =>
	part?.type === "image" && part.source?.type === "base64" && PICTURE_TYPES.includes(part.source.media_type) && typeof part.source.data === "string" && /^[A-Za-z0-9+/]+=*$/.test(part.source.data);

function showToolResult(block, at) {
	const tool = current.pending.get(block.tool_use_id);
	if (!tool) return;
	current.pending.delete(block.tool_use_id);
	const parts = Array.isArray(block.content) ? block.content : [];
	const pictures = parts.filter(isPicture);
	const output = (typeof block.content === "string" ? block.content : textOf(parts.filter((part) => !pictures.includes(part)))).replace(/\n+$/, "");
	const facts = [];
	if (block.is_error) facts.push("Failed");
	if (pictures.length > 0) facts.push(plural(pictures.length, "picture"));
	const started = Number(tool.dataset.started);
	if (Number.isFinite(started) && Number.isFinite(at) && at >= started) facts.push(shortDuration(at - started));
	tool.querySelector(".tool-meta").replaceChildren(facts.join(" · ") || (output === "" && pictures.length === 0 ? "No output" : ""));
	const inner = tool.querySelector(".tool-body > div");
	if (output !== "") inner.append(el("pre", "out", output));
	else if (pictures.length === 0) inner.append(el("pre", "out empty", "The command printed nothing."));
	if (block.is_error) {
		tool.classList.add("failed");
		tool.querySelector(".tool-icon").replaceChildren(icon("x"));
	}
	if (pictures.length > 0) {
		const strip = el("div", "pictures");
		for (const picture of pictures) {
			const button = el("button", "picture");
			button.type = "button";
			button.setAttribute("aria-label", "Open the picture");
			const image = el("img");
			image.alt = "Picture the agent received from this command";
			image.src = `data:${picture.source.media_type};base64,${picture.source.data}`;
			// A picture of a few pixels is drawn larger, with sharp edges, so it can be seen at all.
			image.addEventListener("load", () => image.classList.toggle("tiny", image.naturalWidth < 48 && image.naturalHeight < 48), { once: true });
			button.append(image);
			button.addEventListener("click", () => {
				$("viewer-img").src = image.src;
				$("viewer").showModal();
			});
			strip.append(button);
		}
		const pinned = current.ready && nearBottom();
		tool.append(strip);
		if (pinned) toBottom();
	}
	if (current.running) setStatus("Working");
}

// A command that never got a result, because the turn ended first.
function settlePending() {
	for (const tool of current.pending.values()) tool.querySelector(".tool-meta").replaceChildren("No result");
	current.pending.clear();
}

const WINDOW_NAMES = { five_hour: "5-hour limit", seven_day: "Weekly limit", seven_day_opus: "Weekly, Opus", seven_day_sonnet: "Weekly, Sonnet" };
// The last reading is kept per account, so a browser two people use never shows one the other's plan.
const usageKey = () => `usage:${me?.profile?.email ?? ""}`;
function showUsage(info) {
	const windows = Object.entries(info?.unifiedWindows ?? {}).filter(([, window]) => typeof window.utilization === "number");
	if (windows.length === 0 || me?.claude?.state !== "connected") return;
	localStorage.setItem(usageKey(), JSON.stringify({ unifiedWindows: info.unifiedWindows }));
	const usage = $("usage");
	usage.hidden = false;
	usage.title = "How much of your Claude plan's limits is used";
	usage.replaceChildren(
		...windows.map(([name, window]) => {
			const percent = Math.round(window.utilization * 100);
			const meter = el("div", `meter${percent >= 95 ? " full" : percent >= 75 ? " warn" : ""}`);
			const track = el("div", "meter-track");
			const fill = el("div", "meter-fill");
			track.append(fill);
			track.setAttribute("role", "meter");
			track.setAttribute("aria-valuenow", String(percent));
			track.setAttribute("aria-label", WINDOW_NAMES[name] ?? name);
			meter.append(el("span", "", WINDOW_NAMES[name] ?? name), el("span", "meter-value", `${percent}%`), track);
			requestAnimationFrame(() => {
				fill.style.setProperty("--used", String(Math.min(100, percent) / 100));
			});
			return meter;
		}),
	);
}

const MODEL_NAMES = Object.fromEntries(MODELS.map((option) => [option.value, option.label]));
const EFFORT_NAMES = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };

function show(event) {
	const at = timeOf(event);
	// The first timestamped event of a turn sets when it started, so a reloaded page shows the right time.
	if (current.running && Number.isFinite(at) && current.startedAt === -1) current.startedAt = at;
	switch (event.type) {
		case "harness.user": {
			// The message the person just sent is already on the page.
			const shown = current.sent;
			current.sent = null;
			if (shown?.text !== event.text) {
				shown?.node.remove();
				showUserMessage(event.text, event.model, event.effort);
			}
			// A turn runs from the user's message to its turn_end event.
			current.startedAt = sending ? Date.now() : -1;
			setRunning(true);
			break;
		}
		case "assistant": {
			// A reply that streamed in is already on the page, so its final copy replaces it without an entrance.
			const streamed = liveText.trim() !== "";
			setLive("", "");
			for (const block of event.message?.content ?? []) showAssistantBlock(block, at, streamed);
			break;
		}
		case "user":
			for (const block of Array.isArray(event.message?.content) ? event.message.content : []) if (block.type === "tool_result") showToolResult(block, at);
			break;
		case "stream_event": {
			const inner = event.event ?? {};
			if (inner.type === "content_block_start") setLive(inner.content_block?.type ?? "", "");
			else if (inner.type === "content_block_delta" && inner.delta?.type === "text_delta") setLive("text", liveText + inner.delta.text);
			break;
		}
		case "rate_limit_event":
			if (current.ready) showUsage(event.rate_limit_info);
			else current.usage = event.rate_limit_info;
			break;
		case "system":
			if (event.subtype === "compact_boundary") note("Earlier conversation summarized to save room", "compress", "divider");
			else if (event.subtype === "status" && event.status === "compacting" && current.running) setStatus("Summarizing the conversation so far");
			break;
		case "result":
			// The turn's result takes the status line's place in the same frame. The turn itself ends a moment later.
			if (current.ready) $("status").hidden = true;
			if (event.is_error && event.result) problem(String(event.result));
			else if (typeof event.duration_ms === "number") {
				const end = el("p", "turn-end");
				end.append(icon("check"), el("span", "", [duration(event.duration_ms), event.num_turns > 1 ? plural(event.num_turns, "step") : ""].filter(Boolean).join(" · ")));
				append(current.log, end);
			}
			break;
		case "harness.mcp":
			showMcpCall(event);
			break;
		case "harness.title":
			showTitle(event.title);
			break;
		case "harness.notice":
			note(event.message, "info");
			break;
		case "harness.turn_end":
			setLive("", "");
			settlePending();
			setRunning(false);
			if (event.stopped) {
				const end = el("p", "turn-end stopped");
				end.append(icon("stop"), el("span", "", "Stopped"));
				append(current.log, end);
			} else if (event.error) problem(event.error);
			else if (event.exitCode !== 0) problem(`The turn ended with exit code ${event.exitCode}.`);
			// A turn can fail because Anthropic stopped accepting the plan. The account menu then says so.
			if (event.error || event.exitCode !== 0) {
				clearTimeout(meTimer);
				meTimer = setTimeout(refreshMe, 500);
			}
			break;
		case "harness.caught_up":
			if (!sending) setRunning(event.running);
			if (!event.running) settlePending();
			if (current.ready) toBottom();
			else void reveal(current);
			break;
	}
}

// ---- MCP servers ----

const titleOf = (server) => server.builtin?.title ?? server.title ?? server.name;

// A server's mark: its logo when the sprite has one, otherwise its first letter.
function markOf(server, className = "mark") {
	const mark = el("span", className);
	mark.append(MARKS[server.name] ? icon(MARKS[server.name]) : titleOf(server).slice(0, 1).toUpperCase());
	return mark;
}

// The connections chip in the composer, and its menu of switches. Every connection is on unless switched off here.
function renderSessionMcp() {
	// A built-in server can be used once it is connected.
	const usable = servers.filter((server) => !server.builtin || server.oauth.signedIn);
	const on = usable.filter((server) => !current.mcpOff.includes(server.name));
	const button = $("mcp-button");
	button.hidden = usable.length === 0;
	button.classList.toggle("none", on.length === 0);
	$("mcp-label").textContent =
		on.length === 0 ? "Connections off" : on.length === usable.length ? (usable.length === 1 ? titleOf(usable[0]) : `${usable.length} connections`) : `${on.length} of ${usable.length} connections`;
	button.title = on.length === 0 ? "The agent can use no connections in this session" : `The agent can use ${on.map(titleOf).join(", ")} in this session`;

	$("mcp-options").replaceChildren(
		...usable.map((server) => {
			const enabled = on.includes(server);
			const item = el("button", `menu-item${enabled ? "" : " off"}`);
			item.type = "button";
			item.setAttribute("role", "switch");
			item.setAttribute("aria-checked", String(enabled));
			const text = el("span", "option-text");
			text.append(el("span", "", titleOf(server)));
			item.append(markOf(server), text, el("span", "switch"));
			item.addEventListener("click", () => setConnection(server.name, !enabled));
			return item;
		}),
	);
	$("open-mcp").querySelector(".side-count")?.remove();
	const connected = servers.filter((server) => server.oauth.signedIn || !server.builtin).length;
	if (connected > 0) $("open-mcp").append(el("span", "side-count", String(connected)));
}

const say = (node, text, iconName) => node.replaceChildren(...(text ? [icon(iconName), el("span", "", text)] : []));
const clearMessages = () => {
	say($("mcp-error"), "");
	say($("mcp-notice"), "");
};

// Switches a connection on or off for the open session. A new session applies its choice when it is created.
// Saves run one at a time and each sends the latest choice, so quick changes reach the Worker in order.
let savingConnections = Promise.resolve();
function setConnection(name, enabled) {
	const session = current;
	const before = session.mcpOff;
	session.mcpOff = enabled ? before.filter((other) => other !== name) : [...before, name];
	renderSessionMcp();
	if (!session.id) return;
	savingConnections = savingConnections.then(async () => {
		try {
			await api("PUT", `/sessions/${session.id}/mcp`, { off: session.mcpOff });
		} catch (error) {
			session.mcpOff = before;
			toast(error.message, "alert");
			if (current === session) renderSessionMcp();
		}
	});
}

// A button that starts a sign-in at the server's provider, or forgets the sign-in. For a provider with a server
// per region, it first asks where the person uses it.
function signButton(server, labels) {
	const signedIn = server.oauth.signedIn;
	const button = el("button", `btn ${signedIn ? "btn-ghost" : "btn-secondary"}`, signedIn ? labels.out : labels.in);
	button.type = "button";
	if (!signedIn && server.builtin?.regions) {
		button.setAttribute("aria-haspopup", "menu");
		button.popoverTargetElement = $("region-menu");
		// Runs before the button opens the menu, so the menu shows this server's regions.
		button.addEventListener("click", () => {
			clearMessages();
			regionsFor = { server, button, labels };
			renderRegions();
		});
		return button;
	}
	button.addEventListener("click", () => signInOrOut(server, button, labels));
	return button;
}

async function signInOrOut(server, button, labels, region) {
	const signedIn = server.oauth.signedIn;
	clearMessages();
	button.disabled = true;
	try {
		if (signedIn) {
			await api("POST", `/mcp/${server.name}/signout`);
			await loadServers();
			toast(`${titleOf(server)} disconnected`);
		} else {
			// The Worker answers with the provider's sign-in page. The provider sends the browser back to /oauth/callback.
			button.replaceChildren(el("span", "spinner"), el("span", "", "Opening"));
			const { url } = await api("POST", `/mcp/${server.name}/signin`, region ? { region } : undefined);
			if (new URL(url).protocol === "https:") location.assign(url);
		}
	} catch (error) {
		button.disabled = false;
		button.textContent = signedIn ? labels.out : labels.in;
		say($("mcp-error"), error.message, "alert");
	}
}

// The region a built-in server is stored at, once someone chose one.
const regionOf = (server) => server.builtin?.regions?.find((region) => region.url === server.url);

// The menu of a provider's regions, each shown by the address people open the provider at.
let regionsFor;
function renderRegions() {
	const { server, button, labels } = regionsFor;
	const chosen = regionOf(server);
	$("region-label").textContent = `Where do you use ${titleOf(server)}?`;
	$("region-options").replaceChildren(
		...server.builtin.regions.map((region) => {
			const item = el("button", "menu-item");
			item.type = "button";
			item.setAttribute("role", "menuitemradio");
			item.setAttribute("aria-checked", String(region === chosen));
			item.append(el("span", "option-text", region.host), el("span", "menu-state on", region.title), icon("check", "option-check"));
			item.addEventListener("click", () => {
				$("region-menu").hidePopover();
				void signInOrOut(server, button, labels, region.id);
			});
			return item;
		}),
	);
}
anchorPopover($("region-menu"), () => regionsFor.button, "end");

function renderServers() {
	$("mcp-list").replaceChildren(
		...servers.map((server) => {
			const item = el("li");
			const signedIn = server.oauth.signedIn;
			const mark = markOf(server, "server-mark");
			const text = el("div", "server-text");
			const name = el("div", "server-name", titleOf(server));
			if (signedIn) name.append(el("span", "badge badge-ok", "Connected"));
			text.append(name);
			const actions = el("div", "server-actions");
			if (server.builtin) {
				// A built-in server: one button, and nothing to fill in.
				const { ready } = server.builtin;
				item.className = "builtin";
				const region = regionOf(server);
				if (signedIn) text.append(el("span", "server-sub wrap", region ? `Signed in at ${region.host}` : "Available in every session"));
				else if (ready) text.append(el("span", "server-sub", "Sign in once with OAuth"));
				else {
					const sub = el("span", "server-sub wrap", "Not set up on this deployment yet. Whoever runs it sets it up once with ");
					sub.append(el("code", "", `npm run oauth-app ${server.name}`));
					text.append(sub);
				}
				const connect = signButton(server, { in: "Connect", out: "Disconnect" });
				connect.disabled = !signedIn && !ready;
				actions.append(connect);
				item.append(mark, text, actions);
				return item;
			}
			const facts = [
				signedIn ? `Signed in through ${hostOf(server.oauth.issuer)}` : server.headerNames.length ? `Token in ${server.headerNames.join(", ")}` : "Not signed in",
				server.tools ? `Tools: ${server.tools.join(", ")}` : "All tools",
			];
			const address = el("span", "server-sub");
			address.append(el("code", "", `mcp.internal/${server.name}`), ` · ${hostOf(server.url)}`);
			text.append(address, el("span", "server-sub", facts.join(" · ")));
			const remove = el("button", "icon-btn", undefined);
			remove.type = "button";
			remove.setAttribute("aria-label", `Remove ${titleOf(server)}`);
			remove.title = "Remove";
			remove.append(icon("trash"));
			remove.addEventListener("click", async () => {
				const ok = await confirmAction({ title: `Remove ${titleOf(server)}?`, text: "Its stored credential is deleted, and sessions can no longer use it.", ok: "Remove" });
				if (!ok) return;
				try {
					await api("DELETE", `/mcp/${server.name}`);
					await loadServers();
					toast(`${titleOf(server)} removed`);
				} catch (error) {
					say($("mcp-error"), error.message, "alert");
				}
			});
			actions.append(signButton(server, { in: "Sign in", out: "Sign out" }), remove);
			item.append(mark, text, actions);
			return item;
		}),
	);
}

// The built-in servers that have a mark in the sprite. Others show their first letter.
const MARKS = { github: "github", slack: "slack", posthog: "posthog", datadog: "datadog" };

// The address key the Worker derives from a server's name, as toKey() in src/mcp.ts does: "GlideOS" becomes glideos.
const toKey = (title) =>
	title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+/, "").slice(0, 32).replace(/-+$/, "");
// A name from a server's address: its most specific part that is not a generic word, as "Glideapps" for mcp.glideapps.dev.
function nameFromUrl(address) {
	try {
		const label = new URL(address).hostname.split(".").slice(0, -1).filter((part) => !["mcp", "www", "api"].includes(part)).at(-1) ?? "";
		return label.charAt(0).toUpperCase() + label.slice(1);
	} catch {
		return "";
	}
}
const nameInput = $("mcp-form").elements.name;
const urlInput = $("mcp-form").elements.url;
// True once the person typed a name, so the address no longer fills it in.
let nameTyped = false;
const showAddress = () => {
	$("mcp-address-name").textContent = toKey(nameInput.value) || "example";
};
nameInput.addEventListener("input", () => {
	nameTyped = nameInput.value !== "";
	showAddress();
});
urlInput.addEventListener("input", () => {
	if (nameTyped) return;
	nameInput.value = nameFromUrl(urlInput.value);
	showAddress();
});

const hostOf = (address) => {
	try {
		return new URL(address).host;
	} catch {
		return "the provider";
	}
};

async function loadServers() {
	servers = await api("GET", "/mcp");
	renderServers();
	renderSessionMcp();
}

function openConnections() {
	renderServers();
	clearMessages();
	$("mcp").showModal();
}
$("open-mcp").addEventListener("click", () => {
	$("app").classList.remove("menu-open");
	openConnections();
});
$("close-mcp").addEventListener("click", () => $("mcp").close());
anchorPopover($("mcp-menu"), $("mcp-button"));
$("manage-mcp").addEventListener("click", () => {
	$("mcp-menu").hidePopover();
	openConnections();
});
$("mcp-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	const form = new FormData(event.target);
	const tools = String(form.get("tools")).split(",").map((tool) => tool.trim()).filter(Boolean);
	const value = String(form.get("value"));
	const button = event.target.querySelector("button:not([type])");
	button.disabled = true;
	try {
		const title = String(form.get("name")).trim();
		await api("PUT", `/mcp/${encodeURIComponent(title)}`, {
			url: form.get("url"),
			headers: value ? { [String(form.get("header")).trim() || "Authorization"]: value } : {},
			tools: tools.length ? tools : null,
		});
		event.target.reset();
		nameTyped = false;
		showAddress();
		$("mcp-add").open = false;
		clearMessages();
		await loadServers();
		say($("mcp-notice"), `${title} saved`, "check");
	} catch (error) {
		say($("mcp-error"), error.message, "alert");
	} finally {
		button.disabled = false;
	}
});

$("viewer").addEventListener("click", () => $("viewer").close());

void start();
