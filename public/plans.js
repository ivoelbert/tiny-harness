// The account's AI providers. Each CLI handles its own sign-in, outside the session.
import { api } from "./api.js";
import { state, providers, planFor, connected, hasDraft, usageKey, usagePlan, usageWindows } from "./state.js";
import { onSettingsPage, openSettings, settingsPages } from "./settings.js";
import { $, el, icon, confirmAction, plural, timeOf, toast } from "./ui.js";

export const planHooks = { refresh: () => {}, changed: () => {} };
const byId = id => providers().find(plan => plan.id === id);

// The stock CLIs have different sign-in requirements and retain different data on disconnect.
const PROMPTS = {
	claude: {
		welcome: "Claude runs on your Pro or Max plan. It takes a minute, once.",
		summary: "Claude sessions count toward your plan's limits, as Claude Code on your computer would.",
		disconnect: "This stops Claude turns and removes the private login, conversation memory and private fork points. Your messages and files stay. Revoke access separately in Claude Code settings on claude.ai.",
	},
	gemini: {
		welcome: "Antigravity uses your Google AI Pro or Ultra plan, without extra credits.",
		summary: "Choose Gemini for a new session or a schedule. Antigravity uses your plan’s allowance and won’t spend extra credits.",
		disconnect: "This stops your Gemini sessions and removes your private login, conversation memory and fork points. Your messages and project files stay.",
	},
	codex: {
		welcome: "Use your ChatGPT plan with Codex.",
		summary: "Choose a GPT model for a new session or a schedule. Sessions and their threads share your ChatGPT allowance.",
		disconnect: "This stops your Codex turns and removes the private machine and its conversation memory. Your messages and project files stay.",
	},
};

settingsPages.plans = renderPlans;

// The sidebar and welcome follow the selected model, not whichever plan was connected last.
export function renderPlan() {
	const plan = state.view === "session" && planFor(state.current.model);
	const active = connected(plan);
	const subtitle = $("account-sub");
	subtitle.classList.toggle("warn", state.view === "session" && !active);
	if (!plan) {
		subtitle.textContent = state.view === "session" ? "Model unavailable" : `${plural(providers().filter(connected).length, "plan")} connected`;
		return;
	}
	const { id, name } = plan;
	const ended = state.me[id]?.state === "ended";
	subtitle.textContent = active ? `${name} plan` : choosingPlan() ? "No plan connected" : ended ? `Reconnect ${name}` : `${name} not connected`;
}

function choosingPlan() {
	const { current, project } = state;
	return !current.id && !current.draft?.model && !hasDraft(current) && project?.defaultModel !== current.model
		&& providers().length > 1 && !providers().some(connected);
}

// The plan's row among what a new session still needs (ready.js).
export function planStep() {
	const plan = planFor(state.current.model);
	if (!plan) return null;
	if (choosingPlan()) return { title: "Connect a plan", text: "Use your own plan to run sessions on all your devices.", action: "Connect", open: () => openSettings("plans") };
	const { id, name } = plan;
	if (connected(plan)) return { title: name, text: "Runs your sessions", done: true };
	const ended = state.me[id]?.state === "ended";
	return {
		title: `${ended ? "Reconnect" : "Connect"} ${name}`, action: ended ? "Reconnect" : "Connect", open: () => openPlan(id),
		text: ended ? `Your ${name} connection ended. Sign in again to keep working.` : PROMPTS[id]?.welcome ?? `Sessions run on your ${name} plan.`,
	};
}

// A provider to a card: whether its plan is connected, what can be done about that, and how much of it is used.
// Keep each button in place so closing the sign-in returns focus to it.
let rows = [];
function planRow({ id, name }) {
	const row = el("section", "plan-row");
	const label = el("div", "server-text");
	const status = el("span");
	label.append(el("span", "server-name", name), status);
	const action = el("button", "btn");
	action.type = "button";
	action.addEventListener("click", () => (connected(byId(id)) ? void disconnectHere(id, action) : openPlan(id)));
	const usage = el("div", "usage");
	row.append(el("span", `plan-mark ${id}`), label, action, usage);
	return { id, name, row, status, action, usage };
}

export function renderPlans() {
	const plans = providers();
	if (!rows.length) {
		// Only Claude reported usage before readings were keyed by provider. Never reuse a browser-wide reading.
		const legacy = `usage:${state.me.profile?.email ?? ""}`;
		if (!localStorage.getItem(usageKey("claude"))) recordUsage({ provider: "claude", rate_limit_info: cachedUsage(legacy) });
		localStorage.removeItem(legacy);
		localStorage.removeItem("usage");
	}
	if (rows.length !== plans.length || plans.some(({ id, name }, i) => id !== rows[i].id || name !== rows[i].name)) {
		for (const { id } of rows) if (!byId(id)) localStorage.removeItem(usageKey(id));
		rows = plans.map(planRow);
		$("plan-list").replaceChildren(...rows.map(({ row }) => row));
	}
	if (!rows.length) $("plan-list").replaceChildren(el("p", "sessions-empty", "No providers are available for this account."));
	for (const { id, name, status, action, usage } of rows) {
		const plan = byId(id);
		const info = state.me[id];
		const active = connected(plan);
		const ended = info?.state === "ended";
		status.className = active ? "badge badge-ok" : ended ? "badge badge-ended" : "badge";
		status.textContent = active ? `Connected ${longDate(info.connectedAt)}${info.expiresAt ? `, good until ${longDate(info.expiresAt)}` : ""}` : ended ? "Connection ended" : "Not connected";
		action.className = `btn ${active ? "btn-ghost" : "btn-secondary"}`;
		action.textContent = active ? "Disconnect" : ended ? "Reconnect" : "Connect";
		action.setAttribute("aria-label", `${action.textContent} ${name}`);
		if (!active) localStorage.removeItem(usageKey(id));
		const cached = active && cachedUsage(usageKey(id));
		renderUsage(usage, plan, active && cached?.connectedAt === info.connectedAt ? usageWindows(plan, cached) : []);
	}
}

function cachedUsage(key) {
	try {
		return JSON.parse(localStorage.getItem(key));
	} catch {
		localStorage.removeItem(key);
	}
}

// A live reading updates only its own plan, even while someone is managing a different one.
export function recordUsage(event, model) {
	const plan = usagePlan(event, model);
	if (!connected(plan)) return;
	const windows = usageWindows(plan, event.rate_limit_info);
	if (!windows.length) return;
	const { connectedAt } = state.me[plan.id];
	const key = usageKey(plan.id);
	const at = timeOf(event);
	const cached = cachedUsage(key);
	if (at < connectedAt || (cached?.connectedAt === connectedAt && cached?.at > (at || 0))) return;
	localStorage.setItem(key, JSON.stringify({ connectedAt, at, unifiedWindows: event.rate_limit_info.unifiedWindows }));
	if (onSettingsPage("plans")) renderPlans();
}

const focusDone = () => $("plan-done").querySelector(".btn-primary").focus();

function renderUsage(usage, plan, windows) {
	const drawing = JSON.stringify(windows);
	if (usage.dataset.drawn === drawing) return;
	usage.dataset.drawn = drawing;
	usage.title = `How much of your ${plan.name} plan’s limits is used`;
	usage.replaceChildren(
		...windows.map(({ label, percent }) => {
			const meter = el("div", `meter${percent >= 95 ? " full" : percent >= 75 ? " warn" : ""}`);
			const track = el("div", "meter-track");
			const fill = el("div", "meter-fill");
			track.append(fill);
			track.setAttribute("role", "meter");
			track.setAttribute("aria-valuenow", String(percent));
			track.setAttribute("aria-label", label);
			fill.style.setProperty("--used", String(Math.min(100, percent) / 100));
			meter.append(el("span", "", label), el("span", "meter-value", `${percent}% used`), track);
			return meter;
		}),
	);
}

const dialog = $("plan");
const form = $("plan-form");
const codeField = $("plan-code");
const link = $("plan-open");
const button = $("plan-submit");
let provider;
let attempt = 0;
let geminiAttempt;
const longDate = (time) => new Date(time).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
const GEMINI_REFUSALS = {
	expired: "This sign-in expired or was replaced. Try again for a new link.",
	code: "That code didn't work. Sign in again for a new code.",
	failed: "Gemini couldn't connect. Try again with a Google AI Pro or Ultra account.",
};

// The dialog shows the two steps, and then the connected plan. Both are in the dialog from the start, so it only swaps them.
function showState(connected) {
	const codex = provider === "codex";
	form.hidden = connected || provider !== "gemini";
	$("claude-setup").hidden = connected || provider !== "claude";
	$("codex-setup").hidden = connected || !codex;
	$("plan-done").hidden = !connected;
	dialog.setAttribute("aria-labelledby", connected ? "plan-connected" : codex ? "codex-title" : provider === "claude" ? "claude-title" : "plan-title");
	if (!connected) return;
	// Settings shows the plan itself, so there the sign-in has nothing left to say.
	const done = afterConnect ?? ($("settings").open ? () => {} : undefined);
	if (done) {
		afterConnect = undefined;
		queueMicrotask(() => {
			dialog.close();
			done();
		});
	}
	const plan = byId(provider);
	const info = state.me[provider];
	$("plan-connected").textContent = `${plan.name} is connected`;
	$("plan-summary").textContent = PROMPTS[provider]?.summary ?? `Sessions and their threads share your ${plan.name} allowance.`;
	$("plan-name").textContent = provider === "gemini" ? "Google AI Pro or Ultra" : `Your ${plan.name} plan`;
	$("plan-when").textContent = longDate(info.connectedAt);
	$("plan-expiry").hidden = $("plan-until").hidden = !info.expiresAt;
	if (info.expiresAt) $("plan-until").textContent = longDate(info.expiresAt);
	codeField.value = "";
	geminiAttempt = undefined;
	link.removeAttribute("href");
}

// The sign-in address takes a few seconds to prepare, so the dialog asks for it as soon as it opens.
// Until it is there the button says so, at the same size.
function setOpenLink(url, login) {
	geminiAttempt = login;
	link.hidden = false;
	$("plan-retry").hidden = true;
	button.disabled = codeField.disabled = !url;
	link.classList.toggle("busy", !url);
	$("plan-step-open").classList.remove("done");
	if (url) {
		link.href = url;
		link.removeAttribute("aria-disabled");
	} else {
		link.removeAttribute("href");
		link.setAttribute("aria-disabled", "true");
	}
	$("plan-open-label").textContent = !url ? "Preparing sign-in" : "Open Google";
}
async function prepareSignIn(reset) {
	const current = ++attempt;
	$("plan-forget").disabled = true;
	setOpenLink(null);
	$("plan-retry").textContent = "Try again";
	try {
		const step = await api("POST", `/${provider}`, reset ? { reset } : undefined);
		if (current !== attempt) return;
		if (provider === "gemini" && step.gemini) {
			state.me.gemini = step.gemini;
			planHooks.changed();
			return showState(true);
		}
		if (step.step === "open" && step.attempt && new URL(step.url).origin === "https://accounts.google.com") {
			if (reset) {
				state.me.gemini = null;
				planHooks.changed();
				$("plan-forget").hidden = true;
			}
			return setOpenLink(step.url, step.attempt);
		}
		showError(step.reason);
	} catch (error) {
		if (current !== attempt) return;
		if (error.status === 409) $("plan-error").textContent = error.message;
		else showError("failed");
	} finally {
		if (current === attempt) $("plan-forget").disabled = false;
	}
	link.hidden = true;
	$("plan-retry").hidden = false;
}
$("plan-retry").addEventListener("click", () => {
	clearError();
	const plan = state.me[provider];
	void prepareSignIn(provider === "gemini" && plan?.state === "ended" ? plan.connectedAt : undefined);
});
function showError(reason) {
	const refusals = GEMINI_REFUSALS;
	$("plan-error").textContent = refusals[reason] ?? refusals.failed;
	if (reason === "code") codeField.setAttribute("aria-invalid", "true");
}
function clearError() {
	$("plan-error").textContent = "";
	codeField.removeAttribute("aria-invalid");
}

const claudeLink = $("claude-open");
const paste = $("claude-paste");
let claudeAttempt, claudeSocket, claudeTimer;
function cancelClaude(id) {
	if (id) void api("POST", "/claude/cancel", { attempt: id }).catch(() => {});
}
function clearClaude() {
	clearTimeout(claudeTimer);
	claudeSocket?.close();
	claudeSocket = undefined;
	cancelClaude(claudeAttempt);
	claudeAttempt = undefined;
	claudeLink.removeAttribute("href");
	claudeLink.setAttribute("aria-disabled", "true");
	paste.disabled = true;
	paste.classList.remove("busy");
	paste.textContent = "Paste into Claude Code";
}
function claudeFailed(step) {
	clearClaude();
	claudeLink.hidden = true;
	$("claude-retry").hidden = false;
	$("claude-error").textContent = step.message || (step.reason === "expired" ? "This sign-in ended. Try again for a new link."
		: step.reason === "code" ? "Claude Code couldn’t use that code. Sign in again for a new one."
		: step.reason === "busy" ? "Wait for your Claude turns to finish, then try again."
		: "Couldn’t reach Claude Code. Try again in a moment.");
}
async function prepareClaude(current, checking = false) {
	const step = await api("POST", checking ? "/claude/status" : "/claude/start", checking ? { attempt: claudeAttempt } : undefined)
		.catch(error => ({ message: error.status === 409 ? error.message : null }));
	if (current !== attempt || !dialog.open || !state.me) {
		if (step.step === "open") cancelClaude(step.attempt);
		return;
	}
	$("claude-forget").disabled = false;
	if (step.step === "connected") {
		claudeAttempt = undefined;
		clearClaude();
		state.me.claude = step.claude;
		planHooks.changed();
		showState(true);
		focusDone();
	} else if (checking && step.step === "pending") {
		claudeTimer = setTimeout(() => prepareClaude(current, true), 1000);
	} else if (!checking && step.step === "open" && /^[a-f0-9-]{36}$/.test(step.attempt)
		&& /^https:\/\/claude\.ai\/oauth\/authorize\?\S+$/.test(step.url)) {
		claudeAttempt = step.attempt;
		claudeLink.href = step.url;
		claudeLink.removeAttribute("aria-disabled");
		claudeLink.classList.remove("busy");
		$("claude-open-label").textContent = "Open Claude";
		paste.disabled = false;
	} else claudeFailed(step);
}
function startClaude() {
	$("claude-step-open").classList.remove("done");
	$("claude-open-label").textContent = "Preparing sign-in";
	$("claude-forget").disabled = true;
	$("claude-error").textContent = "";
	$("claude-retry").hidden = true;
	claudeLink.hidden = false;
	claudeLink.classList.add("busy");
	return prepareClaude(++attempt);
}

// One terminal paste, directly to the CLI. Never put clipboard text in a
// field, an API request or application state. Wait for echo to be disabled.
function pasteClaude(text) {
	if (provider !== "claude" || !claudeAttempt || paste.disabled || !dialog.open) return;
	if (text.length > 2048 || !/^[!-~]+#[!-~]+$/.test(text)) {
		$("claude-error").textContent = "Copy the full code from Claude, including the #, then paste again.";
		return;
	}
	const current = attempt;
	paste.disabled = true;
	paste.textContent = "Connecting…";
	paste.classList.add("busy");
	$("claude-error").textContent = "";
	claudeLink.removeAttribute("href");
	claudeLink.setAttribute("aria-disabled", "true");
	const url = new URL(`/api/claude/terminal/${claudeAttempt}/ws`, location.origin);
	url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
	try {
		claudeSocket = new WebSocket(url, "tty");
	} catch {
		return claudeFailed({});
	}
	const socket = claudeSocket;
	socket.binaryType = "arraybuffer";
	const timeout = setTimeout(() => socket.close(), 15000);
	socket.onopen = () => socket.send(JSON.stringify({ columns: 80, rows: 24 }));
	socket.onmessage = event => {
		if (current !== attempt || socket !== claudeSocket || !text) return;
		if (!new TextDecoder().decode(event.data).startsWith("0ready")) return;
		socket.send(new TextEncoder().encode("0" + text + "\r"));
		text = "";
	};
	socket.onclose = () => {
		clearTimeout(timeout);
		if (current !== attempt || socket !== claudeSocket) return;
		if (text) return claudeFailed({ reason: "expired" });
		void prepareClaude(current, true);
	};
}
claudeLink.addEventListener("click", () => $("claude-step-open").classList.add("done"));
$("claude-retry").addEventListener("click", startClaude);
paste.addEventListener("click", async () => {
	const current = attempt;
	try {
		const text = await navigator.clipboard.readText();
		if (current === attempt) pasteClaude(text.trim());
	} catch {
		if (current === attempt) $("claude-error").textContent = "Allow clipboard access or use your browser’s Paste command here.";
	}
});
dialog.addEventListener("paste", event => {
	if (provider !== "claude" || !claudeAttempt || paste.disabled) return;
	event.preventDefault();
	pasteClaude(event.clipboardData.getData("text/plain").trim());
});
$("claude-forget").addEventListener("click", disconnect);

const deviceCode = $("codex-code");
const copy = $("codex-copy");
const deviceLink = $("codex-open");
const retry = $("codex-retry");
let device, poll;
function clearDevice() {
	clearTimeout(poll);
	deviceCode.textContent = "";
	copy.disabled = true;
	copy.textContent = "Copy";
	deviceLink.removeAttribute("href");
	deviceLink.setAttribute("aria-disabled", "true");
	deviceLink.classList.add("busy");
}
function cancelDevice(id) {
	if (id) void api("POST", "/codex/cancel", { attempt: id }).catch(() => {});
}
async function prepareCodex(current) {
	if (current !== attempt || !dialog.open) return;
	const step = await api("POST", device ? "/codex/check" : "/codex", device ? { attempt: device } : undefined)
		.catch(error => ({ message: error.status === 409 ? error.message : null }));
	if (current !== attempt || !dialog.open || !state.me) {
		if (step.step === "device") cancelDevice(step.attempt);
		return;
	}
	if (step.step === "connected") {
		device = undefined;
		clearDevice();
		state.me.codex = step.codex;
		planHooks.changed();
		showState(true);
		focusDone();
		return;
	}
	if (step.step === "device" && typeof step.attempt === "string" && /^[A-Z0-9]{3,6}-[A-Z0-9]{3,6}$/.test(step.code)) {
		device = step.attempt;
		deviceCode.textContent = step.code;
		copy.disabled = false;
		deviceLink.href = "https://auth.openai.com/codex/device";
		deviceLink.removeAttribute("aria-disabled");
		deviceLink.classList.remove("busy");
	} else if (!device || step.step !== "pending") {
		clearDevice();
		deviceLink.hidden = true;
		retry.hidden = false;
		$("codex-error").textContent = step.message || (step.reason === "expired" ? "This sign-in ended. Try again for a new code."
			: step.reason === "busy" ? "Wait for your Codex turns to finish, then try again."
			: "Couldn’t reach Codex. Try again in a moment.");
		device = undefined;
		return;
	}
	poll = setTimeout(() => prepareCodex(current), 4000);
}
function startCodex() {
	clearDevice();
	deviceCode.textContent = "Preparing…";
	deviceLink.hidden = false;
	retry.hidden = true;
	$("codex-error").textContent = "";
	return prepareCodex(++attempt);
}
retry.addEventListener("click", startCodex);
copy.addEventListener("click", async () => {
	const current = attempt;
	try {
		await navigator.clipboard.writeText(deviceCode.textContent);
		if (current === attempt) copy.textContent = "Copied";
	} catch {
		if (current === attempt) $("codex-error").textContent = "Select and copy the code above.";
	}
});

let afterConnect;
export function openPlan(id, onConnected) {
	const plan = byId(id);
	if (!plan || state.me[id] === undefined) return;
	const gemini = id === "gemini";
	clearClaude();
	afterConnect = onConnected;
	provider = id;
	attempt++;
	$("plan-mark").className = `plan-mark ${id}`;
	$("disconnect-error").textContent = "";
	form.reset();
	clearError();
	button.classList.remove("busy");
	codeField.readOnly = false;
	const active = connected(plan);
	const ended = state.me[id]?.state === "ended";
	showState(active);
	const title = `${ended ? "Reconnect" : "Connect"} ${plan.name}`;
	if (active || id === "codex" || id === "claude") {
		dialog.showModal();
		if (active) return focusDone();
		if (id === "claude") {
			$("claude-title").textContent = title;
			$("claude-forget").hidden = !ended;
			return startClaude();
		}
		$("codex-title").textContent = title;
		$("codex-forget").hidden = !ended;
		return startCodex();
	}
	$("plan-title").textContent = title;
	if (gemini) {
		$("plan-lede").textContent = ended
			? "Your connection ended. Starting a new sign-in clears Gemini’s conversation memory. Your messages and project files stay."
			: `${plan.models[0].label} runs through Antigravity on your Google AI Pro or Ultra plan. It won’t spend extra credits.`;
	} else return;
	$("plan-signin").textContent = "Sign in with Google";
	$("plan-paste").textContent = "Paste the code from Google";
	codeField.placeholder = "Code from Google";
	$("plan-assurance").textContent = "Paste the code here within 10 minutes. We pass it to Antigravity on your private machine. Your password stays with Google.";
	$("plan-forget").hidden = !ended;
	$("plan-forget").disabled = false;
	// Preparing a fresh Antigravity login replaces the old runtime. Don't do that just by opening the dialog.
	if (gemini && ended) {
		setOpenLink(null);
		link.hidden = true;
		$("plan-retry").textContent = "Reset and start sign-in";
		$("plan-retry").hidden = false;
	} else void prepareSignIn();
	dialog.showModal();
}
dialog.addEventListener("close", () => {
	if (dialog.open) return;
	afterConnect = undefined;
	attempt++;
	clearClaude();
	clearDevice();
	cancelDevice(device);
	device = undefined;
	codeField.value = "";
	geminiAttempt = undefined;
	link.removeAttribute("href");
});

// Sign-in opens in a new tab. The field waits for the code when the person comes back.
link.addEventListener("click", (event) => {
	if (!link.href) return event.preventDefault();
	$("plan-step-open").classList.add("done");
	clearError();
	codeField.focus();
});
codeField.addEventListener("input", clearError);
// A pasted code is sent at once; there is nothing else to do with it.
codeField.addEventListener("paste", () => setTimeout(() => codeField.value.trim().length >= 8 && form.requestSubmit(), 0));
form.addEventListener("submit", async (event) => {
	event.preventDefault();
	if (provider !== "gemini" || !geminiAttempt || button.disabled || !dialog.open) return;
	const current = attempt;
	const id = provider;
	button.disabled = $("plan-forget").disabled = true;
	codeField.readOnly = true;
	const slow = setTimeout(() => current === attempt && button.classList.add("busy"), 250);
	const code = codeField.value.trim();
	codeField.value = "";
	const step = await api("POST", `/${id}/code`, { code, attempt: geminiAttempt }).catch(error => ({ message: error.status === 409 ? error.message : null }));
	clearTimeout(slow);
	if (!state.me || state.me[id] === undefined) return;
	if (step.step === "connected") {
		state.me[id] = step[id];
		planHooks.changed();
	}
	// The person may have closed this dialog and opened the other plan in the meantime.
	if (current !== attempt) return;
	button.classList.remove("busy");
	button.disabled = $("plan-forget").disabled = false;
	codeField.readOnly = false;
	if (step.step === "connected") {
		showState(true);
		focusDone();
	} else {
		if (step.message) $("plan-error").textContent = step.message;
		else showError(step.reason);
		if (step.reason === "code") return void prepareSignIn();
		setOpenLink(null);
		link.hidden = true;
		$("plan-retry").hidden = false;
	}
});
function confirmDisconnect({ id, name }) {
	return confirmAction({
		title: `Disconnect ${name}?`,
		text: PROMPTS[id]?.disconnect ?? `You won’t be able to run ${name} sessions until you reconnect.`,
		ok: "Disconnect",
	});
}
async function forget(id) {
	await api("DELETE", `/${id}`);
	if (!state.me || state.me[id] === undefined) return;
	state.me[id] = null;
	planHooks.changed();
}
// From the plan's card in Settings.
async function disconnectHere(id, button) {
	if (!await confirmDisconnect(byId(id))) return;
	button.disabled = true;
	try {
		await forget(id);
	} catch (error) {
		toast(error.message, "alert");
	} finally {
		button.disabled = false;
	}
}
// From the plan's own dialog.
async function disconnect() {
	if (!await confirmDisconnect(byId(provider))) return;
	const current = ++attempt;
	$("disconnect-error").textContent = "";
	dialog.inert = true;
	try {
		await forget(provider);
		if (current === attempt) dialog.close();
	} catch (error) {
		if (current === attempt) $("disconnect-error").textContent = error.message;
	} finally {
		dialog.inert = false;
	}
}
$("plan-remove").addEventListener("click", disconnect);
$("plan-forget").addEventListener("click", disconnect);
$("codex-forget").addEventListener("click", disconnect);
