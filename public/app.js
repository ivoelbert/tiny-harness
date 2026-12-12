// The page: sign in with Google or GitHub, connect Claude, list sessions, show one session's events as they arrive, and
// send messages. Everything shown comes from the session's event log, so a reload or a second device shows the same.
// The parts live in their own modules: ui.js (small shared pieces), api.js, state.js, claude.js, connections.js, and
// transcript.js (drawing one session). This one ties them together.
import { api, onSignedOut } from "./api.js";
import { state, MODELS, EFFORTS } from "./state.js";
import { $, el, icon, toast, confirmAction, anchorPopover, crossfade, titleText } from "./ui.js";
import { openClaude, claudeHooks } from "./claude.js";
import { renderSessionMcp, openConnections } from "./connections.js";
import { hooks, blankSession, show, mount, loader, showUserMessage, setRunning, paintRunning, setLive, showUsage, usageKey, setStatus, updateAct, stopTimer } from "./transcript.js";

// Three ideas for a first message, each set on one of the three shapes.
const IDEAS = [
	{ shape: "circle", text: "Build a tiny web page and show me a screenshot" },
	{ shape: "square", text: "Clone a GitHub repo and run its tests" },
	{ shape: "triangle", text: "Write a Python script that charts some data" },
];

state.current = blankSession(null);
// Sessions opened in this tab, most recent last, so going back to one shows it at once and reads only newer events.
const opened = new Map();
const OPENED_LIMIT = 12;
let model = localStorage.getItem("model") ?? "opus";
let effort = localStorage.getItem("effort") ?? "high";
if (!MODELS.some((option) => option.value === model)) model = "opus";
if (!EFFORTS.some((option) => option.value === effort)) effort = "high";

onSignedOut(() => showSignIn(state.me ? "expired" : ""));

// The Worker sends a keep-alive every 5 seconds. A stream that stays silent much longer died without closing,
// as one can when a deploy restarts the session, so the page drops it and reconnects from its last event.
const SILENCE_MS = 20_000;

// Reads the session's server-sent events with fetch, which reports a refused sign-in where EventSource cannot.
// When the connection ends it opens a new one after the last stored event it received.
async function follow(session) {
	let delay = 500;
	while (state.current === session) {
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
			if (response.status === 401) return showSignIn(state.me ? "expired" : "");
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
					if (state.current !== session) return;
					const id = /^id: (\d+)$/m.exec(frame)?.[1];
					const data = /^data: (.*)$/m.exec(frame)?.[1];
					if (data === undefined) continue;
					if (id) session.lastSeq = Number(id);
					show(JSON.parse(data));
				}
			}
		} catch {
			if (abort.signal.aborted && !silent) return;
		} finally {
			clearInterval(watchdog);
		}
		await new Promise((resolve) => setTimeout(resolve, delay));
		delay = Math.min(delay * 2, 8000);
	}
}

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
	state.current.stream?.abort();
	state.current = blankSession(null);
	opened.clear();
	stopTimer();
	state.me = null;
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
			const link = el("a", "btn btn-secondary provider");
			link.href = `/auth/${provider.id}${next === "/" ? "" : `?next=${encodeURIComponent(next)}`}`;
			link.append(icon(provider.id), el("span", "", `Continue with ${provider.title}`));
			// Leaving for the provider can take a moment; the button says so instead of looking idle.
			link.addEventListener("click", () => {
				for (const other of $("providers").children) other.classList.add("leaving");
				link.classList.replace("leaving", "chosen");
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
		[state.me, state.sessions, state.servers] = await Promise.all([api("GET", "/me"), api("GET", "/sessions"), api("GET", "/mcp")]);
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
	await openSession(state.sessions.some((session) => session.id === linked) ? linked : null);
	// Coming back from a provider's sign-in page: show the result where the sign-in started.
	const notice = sessionStorage.getItem("mcpNotice");
	if (notice) {
		sessionStorage.removeItem("mcpNotice");
		openConnections(notice);
	}
}

// ---- The account ----

function renderAccount() {
	const { me } = state;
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
	const claudeState = me.claude?.state ?? "none";
	const connected = claudeState === "connected";
	const ended = claudeState === "ended";
	$("account-sub").textContent = connected ? "Claude plan" : ended ? "Reconnect Claude" : "Claude not connected";
	$("account-sub").classList.toggle("warn", !connected);
	$("menu-claude").textContent = connected ? "Connected" : ended ? "Reconnect" : "Connect";
	$("menu-claude").classList.toggle("on", connected);
	$("connect-claude").hidden = connected;
	$("ideas").hidden = !connected;
	$("connect-claude-title").textContent = ended ? "Reconnect Claude" : "Connect your Claude plan";
	$("connect-claude-text").textContent = ended ? "Your Claude connection ended. Sign in again to keep working." : "Sessions run on your Pro or Max plan. It takes a minute, once.";
	$("connect-claude-button").textContent = ended ? "Reconnect" : "Connect";
	// The plan's usage, from the last turn in this browser, while that plan is still the one connected.
	if (!connected) {
		localStorage.removeItem(usageKey());
		$("usage").hidden = true;
	} else if ($("usage").hidden) showUsage(JSON.parse(localStorage.getItem(usageKey()) ?? "null"));
}
claudeHooks.changed = renderAccount;
$("connect-claude-button").addEventListener("click", openClaude);

// Asks again who is signed in, as after a turn that failed because Anthropic no longer accepted the plan.
let meTimer;
hooks.turnFailed = () => {
	clearTimeout(meTimer);
	meTimer = setTimeout(async () => {
		try {
			state.me = await api("GET", "/me");
			renderAccount();
		} catch {}
	}, 500);
};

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
	else void signOut();
});
$("open-mcp").addEventListener("click", () => {
	$("app").classList.remove("menu-open");
	openConnections();
});

// ---- Sessions ----

// A session's address is /s/<id>. Back and forward move between the sessions opened in this tab.
const pathOf = (id) => (id ? `/s/${id}` : "/");
const idFromPath = () => /^\/s\/([^/]+)$/.exec(location.pathname)?.[1] ?? null;
window.addEventListener("popstate", () => {
	const id = idFromPath();
	if (!$("app").hidden && id !== state.current.id) void openSession(id && state.sessions.some((session) => session.id === id) ? id : null, { history: "none" });
});

function groupOf(time) {
	const day = new Date();
	day.setHours(0, 0, 0, 0);
	const start = day.getTime();
	if (time >= start) return "Today";
	if (time >= start - 86_400_000) return "Yesterday";
	if (time >= start - 6 * 86_400_000) return "Previous 7 days";
	return "Older";
}

// A session's name arrives a moment after its first message, and fades in where "New session" was.
let renamed = null;
let renaming = false;

function renderSessions() {
	// The list is drawn again when a session's name or state changes, which would end a rename in progress.
	if (renaming) return;
	const { current } = state;
	const nodes = [];
	let group = "";
	for (const session of state.sessions) {
		const name = groupOf(session.updatedAt);
		if (name !== group) nodes.push(el("p", "group-label", (group = name)));
		const date = new Date(session.updatedAt);
		// A link, so it can open in another tab. A plain click switches here.
		const link = el("a", "session");
		link.href = pathOf(session.id);
		link.title = titleText(session.title);
		if (session.id === current.id) link.setAttribute("aria-current", "page");
		link.append(el("span", `session-title${session.id === renamed ? " renamed" : ""}`, titleText(session.title)));
		if (session.id === current.id && current.running && current.ready) link.append(el("span", "morph small"));
		else {
			const time = el("time", "", name === "Today" ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : date.toLocaleDateString(undefined, { month: "short", day: "numeric" }));
			time.dateTime = date.toISOString();
			link.append(time);
		}
		link.addEventListener("contextmenu", (event) => openContextMenu(event, link, session.id));
		link.addEventListener("click", (event) => {
			if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
			event.preventDefault();
			if (event.target.closest(".rename-field")) return;
			void openSession(session.id, { history: "push" });
		});
		nodes.push(link);
	}
	if (state.sessions.length === 0) nodes.push(el("p", "sessions-empty", "Your sessions appear here."));
	$("sessions").replaceChildren(...nodes);
	renamed = null;
}
hooks.runningChanged = renderSessions;

hooks.title = (title) => {
	const { current } = state;
	const listed = state.sessions.find((session) => session.id === current.id);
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
};

// The welcome's shapes compose themselves when it appears, and not again while it stays.
function showWelcome(shown) {
	const welcome = $("welcome");
	if (shown && welcome.hidden) {
		welcome.classList.remove("intro");
		void welcome.offsetWidth;
		welcome.classList.add("intro");
	}
	welcome.hidden = !shown;
}

// `history` says how the address changes: "push" for a session the person chose, "replace" when the page
// moves on by itself, and "none" when the address already names the session, as after Back.
async function openSession(id, { history: how = "replace" } = {}) {
	state.current.stream?.abort();
	const session = (state.current = opened.get(id) ?? blankSession(id));
	if (id) {
		opened.delete(id);
		opened.set(id, session);
		if (opened.size > OPENED_LIMIT) opened.delete(opened.keys().next().value);
	}
	mount(session.ready ? session.log : loader);
	setLive("", "");
	$("app").classList.remove("menu-open");
	if (how === "push" && location.pathname !== pathOf(id)) history.pushState(null, "", pathOf(id));
	else if (how !== "none") history.replaceState(null, "", pathOf(id));
	$("title").textContent = titleText(state.sessions.find((candidate) => candidate.id === id)?.title);
	document.title = id ? `${$("title").textContent} · tiny-harness` : "tiny-harness";
	$("session-menu-button").hidden = !id;
	showWelcome(!id);
	paintRunning();
	renderSessions();
	renderSessionMcp();
	if (matchMedia("(hover: hover)").matches) $("input").focus();
	// A session left before its name arrived gets the name from the list.
	void api("GET", "/sessions")
		.then((fresh) => {
			let changed = false;
			for (const listed of state.sessions) {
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
		if (state.current !== session) return;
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
for (const [menu, target, inList] of [[$("session-menu"), () => state.current.id, false], [contextMenu, () => contextFor, true]]) {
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
		left: `${Math.max(8, Math.min(x, innerWidth - 12 - contextMenu.offsetWidth))}px`,
		top: `${Math.max(8, Math.min(y, innerHeight - 12 - contextMenu.offsetHeight))}px`,
	});
}

async function deleteSession(id) {
	const ok = await confirmAction({ title: "delete this session?", text: "Its container, its files, and its conversation are deleted. This cannot be undone.", ok: "Delete session" });
	if (!ok) return;
	try {
		await api("DELETE", `/sessions/${id}`);
	} catch (error) {
		return toast(error.message, "alert");
	}
	state.sessions = state.sessions.filter((session) => session.id !== id);
	opened.delete(id);
	if (state.current.id === id) await openSession(null);
	else renderSessions();
	toast("Session deleted");
}

// Turns a session's name into a text field where the menu was opened: its entry in the list, or the header.
// Enter or leaving the field saves, and Escape keeps the old name.
function renameSession(id, inList) {
	const listed = state.sessions.find((session) => session.id === id);
	if (!listed || renaming) return;
	const holder = inList ? document.querySelector(`.session[href="${pathOf(id)}"] .session-title`) : $("title");
	if (!holder) return;
	renaming = true;
	const field = el("input", "rename-field");
	field.value = listed.title ?? "";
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
			if (id === state.current.id) {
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

// ---- Writing to the agent ----

const input = $("input");
input.addEventListener("input", () => {
	input.style.height = "auto";
	input.style.height = `${input.scrollHeight}px`;
	// The box scrolls only once it reaches its maximum height, so a short message shows no scrollbar.
	input.classList.toggle("full", input.scrollHeight > input.clientHeight);
	updateAct();
});
input.addEventListener("keydown", (event) => {
	if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
		event.preventDefault();
		$("composer").requestSubmit();
	}
});

$("ideas").replaceChildren(
	...IDEAS.map(({ shape, text }) => {
		const button = el("button", "idea");
		button.type = "button";
		button.dataset.shape = shape;
		button.append(el("span", "glyph"), el("span", "", text));
		button.addEventListener("click", () => {
			input.value = text;
			input.dispatchEvent(new Event("input"));
			input.focus();
		});
		return button;
	}),
);

// The model and effort menu. Effort is a stair of five steps, lit up to the one chosen.
function renderModelMenu() {
	const chosenModel = MODELS.find((option) => option.value === model);
	const chosenEffort = EFFORTS.find((option) => option.value === effort);
	const level = EFFORTS.indexOf(chosenEffort);
	$("model-label").textContent = chosenModel.label;
	$("effort-label").textContent = chosenEffort.value === "medium" ? "Medium" : chosenEffort.label;
	$("model-options").replaceChildren(
		...MODELS.map((option) => {
			const item = el("button", "menu-item");
			item.type = "button";
			item.setAttribute("role", "radio");
			item.setAttribute("aria-checked", String(option.value === model));
			const text = el("span", "option-text");
			text.append(el("span", "", option.label), el("small", "", option.hint));
			item.append(text, el("span", "option-check"));
			item.addEventListener("click", () => {
				model = option.value;
				localStorage.setItem("model", model);
				renderModelMenu();
			});
			return item;
		}),
	);
	$("effort-options").replaceChildren(
		...EFFORTS.map((option, index) => {
			const item = el("button", index < level ? "lit" : "");
			item.type = "button";
			item.setAttribute("role", "radio");
			item.setAttribute("aria-checked", String(option.value === effort));
			item.setAttribute("aria-label", option.name);
			const box = el("span", "step-box");
			const step = el("span", "step");
			step.style.setProperty("--level", String(index + 1));
			box.append(step);
			item.append(box, el("span", "", option.label));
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
	const { current } = state;
	if (!text.trim() || current.running) return;
	state.sending = true;
	setRunning(true, "Starting");
	// The message moves from the composer to the conversation at once, and comes back if it could not be sent.
	input.value = "";
	input.dispatchEvent(new Event("input"));
	const sent = (current.sent = { text, node: showUserMessage(text, model, effort) });
	try {
		if (!current.id) {
			const chosen = current.mcpOff;
			const session = await api("POST", "/sessions");
			state.sessions.unshift(session);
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
		const session = state.sessions.find((candidate) => candidate.id === current.id);
		if (session) session.updatedAt = Date.now();
		state.sessions.sort((a, b) => b.updatedAt - a.updatedAt);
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
			state.me.claude = state.me.claude && { ...state.me.claude, state: "ended" };
			renderAccount();
			openClaude();
		} else toast(error.message, "alert");
	} finally {
		state.sending = false;
	}
});

// The one button sends, or while a turn runs, stops it.
$("act").addEventListener("click", async () => {
	if (!state.current.running) return $("composer").requestSubmit();
	$("act").disabled = true;
	setStatus("Stopping");
	await api("POST", `/sessions/${state.current.id}/stop`).catch(() => {});
});

void start();
