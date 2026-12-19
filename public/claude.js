// Claude Code and Antigravity both provide their own sign-in. The page only passes the address along and the code back.
import { api } from "./api.js";
import { state } from "./state.js";
import { $, el, icon, confirmAction } from "./ui.js";

export const planHooks = { changed: () => {} };
export const planNames = { claude: "Claude", gemini: "Gemini", codex: "ChatGPT" };

// Keep each button in place so closing a plan returns focus to the same row, even after sign-in.
const rows = Object.entries(planNames).map(([name, title]) => {
	const row = el("button", "plan-row");
	row.setAttribute("aria-haspopup", "dialog");
	const mark = el("span", `plan-mark ${name}`);
	const label = el("span", "server-text");
	const status = el("span");
	label.append(el("span", "server-name", title), status);
	const action = el("span", "plan-action");
	row.append(mark, label, action, icon("chevron-right"));
	row.addEventListener("click", () => openPlan(name));
	$("plan-list").append(row);
	return { name, row, status, action };
});

export function renderPlans() {
	for (const { name, row, status, action } of rows) {
		const plan = state.me[name];
		row.hidden = plan === undefined;
		const connected = plan?.state === "connected";
		const ended = plan?.state === "ended";
		status.className = connected ? "badge badge-ok" : ended ? "badge badge-ended" : "badge";
		status.textContent = connected ? "Connected" : ended ? "Connection ended" : "Not connected";
		action.textContent = connected ? "Manage" : ended ? "Reconnect" : "Connect";
	}
}

const dialog = $("claude");
const form = $("claude-form");
const codeField = $("claude-code");
const link = $("claude-open");
const button = $("claude-submit");
let provider;
let attempt = 0;
const longDate = (time) => new Date(time).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
// What a refused connection means for the person. Claude Code's own wording is not shown: it speaks of a terminal.
const REFUSALS = {
	code: "That code didn't work. Each code works once, for a few minutes. Open claude.ai again for a new one.",
	policy: "Your Claude organization doesn't allow connecting Claude outside Anthropic's own apps. Ask its admin, or use a personal plan.",
	"on-hold": "Anthropic has put this Claude account on hold. claude.ai has the details.",
	failed: "Claude couldn't finish connecting. Open claude.ai again and try once more.",
};
const GEMINI_REFUSALS = {
	code: "That code didn't work. Sign in again for a new code.",
	failed: "Gemini couldn't connect. Try again with a Google AI Pro or Ultra account.",
};

// The dialog shows the two steps, or the connected plan. Both are in the dialog from the start, so it only swaps them.
function showState(connected) {
	const codex = provider === "codex";
	form.hidden = connected || codex;
	$("codex-setup").hidden = connected || !codex;
	$("claude-done").hidden = !connected;
	dialog.setAttribute("aria-labelledby", connected ? "plan-connected" : codex ? "codex-title" : "claude-title");
	if (!connected) return;
	const gemini = provider === "gemini";
	$("plan-connected").textContent = `${planNames[provider]} is connected`;
	$("plan-summary").textContent = codex ? "Choose a GPT model for a new session or a schedule. Sessions and their threads share your ChatGPT allowance."
		: gemini
		? "Choose Gemini 4 Neon for a new session or a schedule. Antigravity uses your plan’s allowance and won’t spend extra credits."
		: "Claude sessions count toward your plan's limits, as Claude Code on your computer would.";
	$("plan-name").textContent = codex ? "Your ChatGPT plan" : gemini ? "Google AI Pro or Ultra" : "Your Claude plan";
	$("claude-when").textContent = longDate(state.me[provider].connectedAt);
	$("plan-usage").hidden = $("plan-expiry").hidden = $("claude-until").hidden = provider !== "claude";
	if (provider === "claude") $("claude-until").textContent = longDate(state.me.claude.expiresAt);
	codeField.value = "";
	link.removeAttribute("href");
}

// The claude.ai address takes a few seconds to prepare, so the dialog asks for it as soon as it opens.
// Until it is there the button says so, at the same size.
function setOpenLink(url) {
	link.hidden = false;
	$("plan-retry").hidden = true;
	button.disabled = codeField.disabled = !url;
	link.classList.toggle("busy", !url);
	$("claude-step-open").classList.remove("done");
	if (url) {
		link.href = url;
		link.removeAttribute("aria-disabled");
	} else {
		link.removeAttribute("href");
		link.setAttribute("aria-disabled", "true");
	}
	$("claude-open-label").textContent = !url ? "Preparing sign-in" : provider === "gemini" ? "Open Google" : "Open claude.ai";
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
			return openPlan(provider);
		}
		if (step.step === "open" && (provider !== "gemini" || new URL(step.url).origin === "https://accounts.google.com")) {
			if (reset) {
				state.me.gemini = null;
				planHooks.changed();
				$("plan-forget").hidden = true;
			}
			return setOpenLink(step.url);
		}
		showError(step.reason);
	} catch {
		if (current !== attempt) return;
		showError("failed");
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
	const refusals = provider === "gemini" ? GEMINI_REFUSALS : REFUSALS;
	$("claude-error").textContent = refusals[reason] ?? refusals.failed;
	if (reason === "code") codeField.setAttribute("aria-invalid", "true");
}
function clearError() {
	$("claude-error").textContent = "";
	codeField.removeAttribute("aria-invalid");
}

const command = $("codex-command");
const copy = $("codex-copy");
const check = $("codex-check");
async function prepareCodex(verify) {
	const current = ++attempt;
	check.disabled = $("codex-forget").disabled = true;
	copy.disabled = !command.value;
	$("codex-error").textContent = "";
	const step = await api("POST", verify ? "/codex/check" : "/codex").catch(() => null);
	if (current !== attempt || !state.me) return;
	check.disabled = $("codex-forget").disabled = false;
	if (step?.step === "connected") {
		state.me.codex = step.codex;
		planHooks.changed();
		showState(true);
		$("claude-done").querySelector(".btn-primary").focus();
	} else if (step?.step === "terminal" && /^[a-f0-9]{64}$/.test(step.instance)) {
		command.value = `npx wrangler@4.172.0 containers ssh ${step.instance} -- sh /opt/codex-login.sh`;
		copy.disabled = false;
		check.textContent = "Check connection";
		if (verify) $("codex-error").textContent = "Codex hasn’t confirmed your sign-in yet. Finish in Terminal and check again.";
	} else {
		check.textContent = "Try again";
		$("codex-error").textContent = "Couldn’t reach your Codex machine. Try again in a moment.";
	}
}
check.addEventListener("click", () => prepareCodex(!!command.value));
command.addEventListener("click", () => command.select());
copy.addEventListener("click", async () => {
	try {
		await navigator.clipboard.writeText(command.value);
		copy.textContent = "Copied";
	} catch {
		command.select();
		$("codex-error").textContent = "Copy the selected command in the field above.";
	}
});

export function openPlan(name) {
	const gemini = name === "gemini";
	if (state.me[name] === undefined) return;
	provider = name;
	attempt++;
	$("plan-mark").className = `plan-mark ${name}`;
	$("disconnect-error").textContent = "";
	form.reset();
	clearError();
	button.classList.remove("busy");
	codeField.readOnly = false;
	const connected = state.me[name]?.state === "connected";
	const ended = state.me[name]?.state === "ended";
	showState(connected);
	if (connected || name === "codex") {
		dialog.showModal();
		if (connected) return $("claude-done").querySelector(".btn-primary").focus();
		$("codex-title").textContent = ended ? "reconnect ChatGPT" : "connect ChatGPT";
		$("codex-forget").hidden = !ended;
		command.value = "";
		copy.textContent = "Copy command";
		check.textContent = "Check connection";
		return prepareCodex(false);
	}
	$("claude-title").textContent = `${ended ? "reconnect" : "connect"} ${planNames[name]}`;
	if (gemini) {
		$("claude-lede").textContent = ended
			? "Your connection ended. Starting a new sign-in clears Gemini’s conversation memory. Your messages and project files stay."
			: "Gemini 4 Neon runs through Antigravity on your Google AI Pro or Ultra plan. It won’t spend extra credits.";
	} else {
		$("claude-lede").textContent = ended
			? "Your Claude connection ended. Sign in again; your sessions and their files are untouched."
			: "Sign in once to run Claude sessions on your plan, the way Claude Code does on your own computer.";
	}
	$("plan-signin").textContent = gemini ? "Sign in with Google" : "Sign in on claude.ai";
	$("plan-paste").textContent = gemini ? "Paste the code from Google" : "Paste the code Claude shows you";
	codeField.placeholder = gemini ? "Code from Google" : "Code from claude.ai";
	$("plan-assurance").textContent = gemini
		? "You sign in on Google’s own page. Your password stays with Google, and your credentials never enter a session."
		: "This is Claude Code's own sign-in. tiny-harness never sees your password, and the connection is encrypted and never placed in a session's machine.";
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
	attempt++;
	codeField.value = "";
	link.removeAttribute("href");
});

// Sign-in opens in a new tab. The field waits for the code when the person comes back.
link.addEventListener("click", (event) => {
	if (!link.href) return event.preventDefault();
	$("claude-step-open").classList.add("done");
	clearError();
	codeField.focus();
});
codeField.addEventListener("input", clearError);
// A pasted code is sent at once; there is nothing else to do with it.
codeField.addEventListener("paste", () => setTimeout(() => codeField.value.trim().length >= 8 && form.requestSubmit(), 0));
form.addEventListener("submit", async (event) => {
	event.preventDefault();
	if (button.disabled || !dialog.open) return;
	const current = attempt;
	const name = provider;
	button.disabled = $("plan-forget").disabled = true;
	codeField.readOnly = true;
	const slow = setTimeout(() => current === attempt && button.classList.add("busy"), 250);
	const step = await api("POST", `/${name}/code`, { code: codeField.value.trim() }).catch(() => ({ step: "refused", reason: "failed" }));
	clearTimeout(slow);
	if (!state.me || state.me[name] === undefined) return;
	if (step.step === "connected") {
		state.me[name] = step[name];
		planHooks.changed();
	}
	// The person may have closed this dialog and opened the other plan in the meantime.
	if (current !== attempt) return;
	button.classList.remove("busy");
	button.disabled = $("plan-forget").disabled = false;
	codeField.readOnly = false;
	if (step.step === "connected") {
		showState(true);
		$("claude-done").querySelector(".btn-primary").focus();
	} else {
		showError(step.reason);
		codeField.value = "";
		// A code works once. Claude can supply the next link; Google needs a new request.
		if (name === "gemini") void prepareSignIn();
		else if (step.again) setOpenLink(step.again);
	}
});
async function disconnect() {
	const name = provider;
	const gemini = name === "gemini";
	const ok = await confirmAction({
		title: `disconnect ${planNames[name]}?`,
		text: name === "codex" ? "This stops your Codex turns and removes the private machine and its conversation memory. Your messages and project files stay."
			: gemini
			? "This removes the Gemini runtime and erases its conversation memory. Your messages stay visible and your project files stay intact."
			: "Claude sessions stop running on your plan until you connect it again. Your sessions and their files stay. To revoke the connection at Anthropic too, open claude.ai, then Settings, then Claude Code.",
		ok: "Disconnect",
	});
	if (!ok) return;
	const current = ++attempt;
	$("disconnect-error").textContent = "";
	dialog.inert = true;
	try {
		await api("DELETE", `/${name}`);
		if (!state.me || state.me[name] === undefined) return;
		state.me[name] = null;
		planHooks.changed();
		if (current === attempt) dialog.close();
	} catch (error) {
		if (current === attempt) $("disconnect-error").textContent = error.message;
	} finally {
		dialog.inert = false;
	}
}
$("claude-remove").addEventListener("click", disconnect);
$("plan-forget").addEventListener("click", disconnect);
$("codex-forget").addEventListener("click", disconnect);
