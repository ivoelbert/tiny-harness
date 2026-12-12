// Connecting the person's Claude plan: the dialog with its two steps, and what it shows once the plan is connected.
// It runs Claude Code's own sign-in; the page only passes the claude.ai address along and the code back.
import { api } from "./api.js";
import { state } from "./state.js";
import { $, toast, confirmAction } from "./ui.js";

// Draws what depends on the Claude connection; app.js sets it.
export const claudeHooks = { changed: () => {} };

const dialog = $("claude");
const form = $("claude-form");
const codeField = $("claude-code");
const longDate = (time) => new Date(time).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
// What a refused connection means for the person. Claude Code's own wording is not shown: it speaks of a terminal.
const REFUSALS = {
	code: "That code didn't work. Each code works once, for a few minutes. Open claude.ai again for a new one.",
	policy: "Your Claude organization doesn't allow connecting Claude outside Anthropic's own apps. Ask its admin, or use a personal plan.",
	"on-hold": "Anthropic has put this Claude account on hold. claude.ai has the details.",
	failed: "Claude couldn't finish connecting. Open claude.ai again and try once more.",
};

// The dialog shows the two steps, or the connected plan. Both are in the dialog from the start, so it only swaps them.
function showState(connected) {
	form.hidden = connected;
	$("claude-done").hidden = !connected;
	if (!connected) return;
	$("claude-when").textContent = longDate(state.me.claude.connectedAt);
	$("claude-until").textContent = longDate(state.me.claude.expiresAt);
}

// The claude.ai address takes a few seconds to prepare, so the dialog asks for it as soon as it opens.
// Until it is there the button says so, at the same size.
function setOpenLink(url) {
	const link = $("claude-open");
	link.classList.toggle("busy", !url);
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
		else showError(step.reason);
	} catch {
		if (attempt === preparing) showError("failed");
	}
}
function showError(reason) {
	$("claude-error").textContent = REFUSALS[reason] ?? REFUSALS.failed;
	if (reason === "code") codeField.setAttribute("aria-invalid", "true");
}
function clearError() {
	$("claude-error").textContent = "";
	codeField.removeAttribute("aria-invalid");
}

export function openClaude() {
	const claude = state.me.claude;
	form.reset();
	clearError();
	const connected = claude?.state === "connected";
	$("claude-title").textContent = claude?.state === "ended" ? "reconnect claude" : "connect your claude plan";
	$("claude-lede").textContent =
		claude?.state === "ended"
			? "Your Claude connection ended, so sessions can't run. Sign in again; your sessions and their files are untouched."
			: "Sign in to Claude once. Every session then runs on your plan, the way Claude Code does on your own computer.";
	showState(connected);
	if (!connected) void prepareSignIn();
	dialog.showModal();
	if (connected) $("claude-done").querySelector(".btn-primary").focus();
}

// claude.ai opens in a new tab. Step one is done, and the field waits for the code when the person comes back.
$("claude-open").addEventListener("click", (event) => {
	if (!$("claude-open").href) return event.preventDefault();
	$("claude-step-open").classList.add("done");
	clearError();
	codeField.focus();
});
codeField.addEventListener("input", clearError);
// A pasted code is sent at once; there is nothing else to do with it.
codeField.addEventListener("paste", () => setTimeout(() => codeField.value.trim().length >= 8 && form.requestSubmit(), 0));
form.addEventListener("submit", async (event) => {
	event.preventDefault();
	const button = $("claude-submit");
	if (button.disabled) return;
	button.disabled = true;
	codeField.readOnly = true;
	// Claude Code takes a few seconds to finish; the button says so only if it takes that long.
	const slow = setTimeout(() => button.classList.add("busy"), 250);
	try {
		const step = await api("POST", "/claude/code", { code: codeField.value.trim() });
		if (step.step === "connected") {
			state.me.claude = step.claude;
			claudeHooks.changed();
			showState(true);
			$("claude-done").querySelector(".btn-primary").focus();
		} else {
			showError(step.reason);
			// A code works once, so a refused one comes with a fresh sign-in.
			if (step.again) {
				preparing++;
				setOpenLink(step.again);
				codeField.value = "";
			}
		}
	} catch {
		showError("failed");
	} finally {
		clearTimeout(slow);
		button.classList.remove("busy");
		button.disabled = false;
		codeField.readOnly = false;
	}
});
$("claude-remove").addEventListener("click", async () => {
	dialog.close();
	const ok = await confirmAction({
		title: "disconnect claude?",
		text: "Sessions stop running on your plan until you connect it again. Your sessions and their files stay. To revoke the connection at Anthropic too, open claude.ai, then Settings, then Claude Code.",
		ok: "Disconnect",
	});
	if (!ok) return;
	try {
		await api("DELETE", "/claude");
		state.me.claude = null;
		claudeHooks.changed();
		toast("Claude is disconnected");
	} catch (error) {
		toast(error.message, "alert");
	}
});
