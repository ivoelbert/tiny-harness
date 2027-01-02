// The page: sign in with Google or GitHub, connect a plan, list sessions, show one session's events as they arrive, and
// send messages. Everything shown comes from the session's event log, so a reload or a second device shows the same.
// The parts live in their own modules: ui.js (small shared pieces), api.js, state.js, plans.js, connections.js, and
// transcript.js (drawing one session). This one ties them together.
import { dictation } from "./dictation.js";
import { api, onSignedOut, startup, loadSessions } from "./api.js";
import { state, listed, hostOf, canShareWith, workOf, familyWork, sessionListing, familyRoot, archivedBy, nextTo, hasDraft, readyToSend, providers, planFor, connected, sessionModel, modelsFor, effortsFor, chosenEffort, usageKey, startingModel, avatarPath } from "./state.js";
import "./invitations.js";
import { agree, greet, invitationIn, joinHooks, openInvitation, renderInvitations } from "./join.js";
import { connectedReady, missingGithub, nudgeReady, renderReady } from "./ready.js";
import { TINY, listNames, mentionAt, mentionsIn, peopleIn, route, suggested } from "./mentions.js";
import { $, el, icon, toast, confirmAction, anchorPopover, titleText, plural, closeDialogs, onPlainClick } from "./ui.js";
import { offerPage, onSettingsPage, openSettings, settingsPages } from "./settings.js";
import { onApple, showShortcuts } from "./shortcuts.js";
import { openPlan, planHooks, renderPlan, renderPlans } from "./plans.js";
import { enabledServers, loadSessionServers, renderSessionMcp, openConnections } from "./connections.js";
import { openChannels } from "./channels.js";
import { refreshToolCards } from "./tools.js";
import { projectHooks, projectOf, usedProjects, showProjects, renderProjects, openPage, onPage, resumePicker, renderProjectHeader, refreshProjectModels, refreshMacRequests, showSetup, find } from "./projects.js";
import { peopleHooks } from "./people.js";
import { artifactHooks, artifactPath, artifactsPath, closeArtifact, openArtifact, openArtifacts, openTitle } from "./artifacts.js";
import { workflowHooks, workflowOf, workflowPath, workflowTitle, workflowsPath, loadWorkflows, openWorkflow, openWorkflows, sessionsChanged } from "./workflows.js";
import { scheduleHooks, setSchedules, openCalendar, calendarPath, muteMark, originMark, workMark, personMark, originText, runName, runTime, timezone, refreshScheduleModels } from "./schedules.js";
import { setPreview, leavePreview } from "./live.js";
import { runsMacApp } from "./mac-app.js";
import { hooks, blankSession, show, mount, readingPosition, loader, pictureButton, showUserMessage, setRunning, paintRunning, setLive, setStatus, updateAct, stopTimer } from "./transcript.js";

state.current = blankSession(null);
// Sessions opened in this tab, most recent last, so going back to one shows it at once and reads only newer events.
const opened = new Map();
const OPENED_LIMIT = 12;
// A new composer per project, and a lightweight bookmark for each visited session, even after its DOM is evicted.
const blanks = new Map();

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
			if (session.stream !== abort || state.current !== session) return;
			if (response.status === 401) return showSignIn(state.me ? "expired" : "");
			if (response.status === 404) {
				const host = hostOf(session);
				if (host) toast(`${host.name} stopped sharing this session`, "info");
				return forgetFamily(session.id);
			}
			if (!response.ok) throw new Error(String(response.status));
			delay = 500;
			const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
			let buffer = "";
			let caughtUp = false;
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				heard = Date.now();
				buffer += value;
				const frames = buffer.split("\n\n");
				buffer = frames.pop();
				for (const frame of frames) {
					if (state.current !== session || session.stream !== abort) return;
					const id = /^id: (\d+)$/m.exec(frame)?.[1];
					const data = /^data: (.*)$/m.exec(frame)?.[1];
					if (data === undefined) continue;
					if (id) session.lastSeq = Number(id);
					const event = JSON.parse(data);
					// Replay can describe an old Mac, even on reconnect. Only the snapshot and later events count.
					if (event.type === "harness.mac") {
						if (caughtUp) setMac(event.state);
						if (caughtUp && event.state === "stopped" && session.live?.kind !== "web") setPreview();
						continue;
					}
					if (event.type === "harness.caught_up") {
						caughtUp = true;
						setMac(event.mac);
					}
					if (event.type === "harness.preview_ended") {
						if (caughtUp && session.live?.preview === event.preview) setPreview();
						continue;
					}
					show(event, caughtUp);
					if (event.type === "harness.caught_up") setPreview(event.preview);
					else if (caughtUp && event.type === "harness.preview") setPreview(event);
				}
			}
		} catch {
			if (abort.signal.aborted && !silent) return;
		} finally {
			clearInterval(watchdog);
		}
		await new Promise((resolve) => setTimeout(resolve, delay));
		if (session.stream !== abort) return;
		delay = Math.min(delay * 2, 8000);
	}
}

// ---- Sign in ----

// What the sign-in page says after a sign-in did not finish. The provider's own words are never shown.
const SIGN_IN_ERRORS = {
	cancelled: "The sign-in was cancelled. Choose an account to continue.",
	expired: "Your sign-in has ended. Sign in again to continue.",
	"no-email": "That account has no verified email address. Verify one with the provider, or use the other provider.",
	"not-invited": "Sign in with the email address the owner invited, or ask for an invitation.",
	unavailable: "This sign-in option is unavailable. Try another one.",
	failed: "The sign-in did not finish. Please try again.",
};

function showSignIn(reason = "") {
	if (!$("signin").hidden) return;
	$("startup").hidden = true;
	voice.cancel();
	setMac();
	leavePreview();
	state.current.stream?.abort();
	state.current = blankSession(null);
	opened.clear();
	blanks.clear();
	closeDialogs();
	stopTimer();
	state.me = null;
	$("app").hidden = true;
	document.title = "Sign in · tiny-harness";
	const params = new URLSearchParams(location.search);
	// Where to come back to: the session that was open, or the one a link named.
	const next = /^\/(?:(?:[sp]|join)\/|projects(?:\/|$))/.test(location.pathname) ? location.pathname : /^\/(?:schedules|workflows(?:\/[^/]+)?|artifacts|a\/[^/]+)$/.test(location.pathname) ? location.pathname + location.search : params.get("next") ?? "/";
	const openApp = $("signin-open-app");
	openApp.hidden = !canOpenApp || !/^\/s\/[A-Za-z0-9_-]{1,128}$/.test(next);
	if (!openApp.hidden) openApp.href = appLink(next);
	if (location.pathname !== "/signin") history.replaceState(null, "", next === "/" ? "/signin" : `/signin?next=${encodeURIComponent(next)}`);
	$("signin-error").replaceChildren(...(SIGN_IN_ERRORS[reason] ? [icon("info"), el("span", "", SIGN_IN_ERRORS[reason])] : []));
	void loadSignIns(next);
	// The page appears once, with the invitation already on it.
	$("signin").hidden = !!invitationIn(next);
	if (invitationIn(next)) void greet(next).then((invitation) => {
		invited = invitation;
		if (invitation && reason === "not-invited") $("signin-error").lastChild.textContent = `That account can’t use this invitation. Sign in with ${invitation.email}.`;
		$("signin").hidden = !!state.me;
	});
}
let invited;

async function loadSignIns(next) {
	const signIns = await fetch("/auth/providers", { signal: AbortSignal.timeout(15_000) })
		.then(response => response.ok ? response.json() : null)
		.then(body => body?.providers, () => null);
	if (!Array.isArray(signIns)) {
		const retry = el("button", "btn btn-secondary", "Retry");
		retry.onclick = () => {
			retry.disabled = true;
			void loadSignIns(next);
		};
		$("providers").replaceChildren(el("p", "gate-note", "Couldn’t load sign-in options."), retry);
		return;
	}
	$("providers").replaceChildren(
		...signIns.map((provider) => {
			const link = el("a", "btn btn-secondary provider");
			link.href = `/auth/${provider.id}${next === "/" ? "" : `?next=${encodeURIComponent(next)}`}`;
			link.append(icon(provider.id), el("span", "", `Continue with ${provider.title}`));
			// Leaving for the provider can take a moment; the button says so instead of looking idle.
			link.addEventListener("click", () => {
				if (invited) agree(invited);
				for (const other of $("providers").children) other.classList.add("leaving");
				link.classList.replace("leaving", "chosen");
			});
			return link;
		}),
	);
	if (signIns.length === 0) $("signin-error").replaceChildren(icon("info"), el("span", "", "Sign-in is unavailable. Contact the owner for help."));
}
// Coming back with Back from a provider's page shows the buttons as they were.
window.addEventListener("pageshow", (event) => {
	if (event.persisted) for (const link of $("providers").children) link.classList.remove("leaving", "chosen");
});

async function signOut() {
	voice.cancel();
	const readings = providers().map(({ id }) => usageKey(id));
	await fetch("/auth/signout", { method: "POST" }).catch(() => {});
	for (const key of readings) localStorage.removeItem(key);
	location.replace("/signin");
}

function showMissingServices() {
	const notice = $("startup-notice");
	const missing = [];
	if (!state.servers) missing.push("account connections");
	if (!state.schedules) missing.push("schedules");
	notice.hidden = !missing.length;
	const message = missing.length ? `Couldn’t load ${missing.join(" or ")}.` : "";
	notice.querySelector("span").textContent = state.servers ? message : `${message} Enabled connections still apply.`;
}
scheduleHooks.loaded = showMissingServices;

// Retry just the unavailable services. Keep the session, its stream and any draft in place.
$("service-retry").onclick = async ({ currentTarget: button }) => {
	button.disabled = true;
	const data = await startup(state);
	button.disabled = false;
	if (!data || !state.me) return;
	if (!state.servers && data.servers) {
		state.servers = data.servers;
		renderSessionMcp();
		resumeConnections();
	}
	if (!state.schedules && data.schedules) setSchedules(data.schedules);
	showMissingServices();
};

$("startup-retry").onclick = start;
async function start() {
	const params = new URLSearchParams(location.search);
	if (location.pathname === "/signin" && params.has("error")) return showSignIn(params.get("error"));
	const retry = $("startup-retry");
	retry.disabled = true;
	let data;
	try {
		data = await startup();
	} catch (error) {
		$("startup-message").textContent = navigator.onLine ? error.message : "You’re offline. Check your connection and retry.";
		$("startup").classList.remove("pending");
		retry.disabled = false;
		return;
	}
	if (!data) return; // A 401 already opened sign-in.
	$("startup").hidden = true;
	const { schedules, ...account } = data;
	Object.assign(state, account);
	if (schedules) setSchedules(schedules);
	// The name above a run is its workflow’s.
	void loadWorkflows().then(renderProjectHeader).catch(() => {});
	showMissingServices();
	if (location.pathname === "/signin") history.replaceState(null, "", "/");
	$("signin").hidden = true;
	$("app").hidden = false;
	renderAccount();
	const invitation = invitationIn(location.pathname);
	openLocation();
	restoreDraft();
	if (invitation) void openInvitation(invitation);
	// Coming back from a provider's sign-in page: show the result where the sign-in started.
	if (params.has("slack")) {
		if (!state.project) return toast("Start again from Channels. This Slack link has expired.", "alert");
		showProjects(state.project);
		return openChannels(state.project, params.get("slack"), params.get("team"));
	}
	if (state.servers) resumeConnections();
}

// A first message that was being written when the browser left to connect something.
function restoreDraft() {
	const { projectId, text } = JSON.parse(sessionStorage.getItem("draftReturn") ?? "{}");
	sessionStorage.removeItem("draftReturn");
	if (!text || state.current.id || state.current.projectId !== projectId || input.value) return;
	input.value = text;
	input.dispatchEvent(new Event("input"));
	input.setSelectionRange(text.length, text.length);
}

function resumeConnections() {
	const error = sessionStorage.getItem("connectionError");
	if (error) {
		sessionStorage.removeItem("connectionError");
		toast(error, "alert");
	}
	const notice = sessionStorage.getItem("mcpNotice");
	if (notice) {
		sessionStorage.removeItem("mcpNotice");
		const project = projectOf(sessionStorage.getItem("mcpScope"));
		sessionStorage.removeItem("mcpScope");
		const ready = sessionStorage.getItem("mcpFrom") === "ready";
		sessionStorage.removeItem("mcpFrom");
		if (ready) return connectedReady();
		if (!project && resumePicker()) return;
		openConnections(notice, project);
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
	$("settings-name").textContent = profile.name;
	$("settings-email").textContent = profile.email;
	offerPage("spending", !!me.billing);
	offerPage("invitations", me.admin === true);
	$("avatar-letter").textContent = profile.name.slice(0, 1).toUpperCase();
	const img = $("avatar-img");
	if (profile.avatar && !img.dataset.loaded) {
		img.onload = () => {
			img.hidden = false;
			img.dataset.loaded = "1";
		};
		img.src = avatarPath(profile);
	}
	renderPlans();
	renderInvitations();
	renderReady();
}

// A turn can fail because the plan ended. Another device may also have changed it while this tab was away.
let meTimer;
let planRevision = 0;
planHooks.changed = () => {
	planRevision++;
	renderAccount();
	renderModelMenu();
	if ($("project-editor").open) refreshProjectModels();
	refreshScheduleModels();
};

function refreshPlans() {
	clearTimeout(meTimer);
	const revision = ++planRevision;
	meTimer = setTimeout(async () => {
		try {
			const me = await api("GET", "/me");
			if (!state.me || revision !== planRevision || $("plan").open) return;
			if (me.profile?.email !== state.me.profile?.email) return location.reload();
			state.me = me;
			planHooks.changed();
		} catch {}
	}, 500);
}
planHooks.refresh = refreshPlans;
hooks.turnFailed = refreshPlans;
document.addEventListener("visibilitychange", () => {
	if (document.hidden || !state.me || $("plan").open) return;
	refreshPlans();
});

anchorPopover($("account-menu"), $("account-button"));
$("account-menu").querySelector("kbd").textContent = onApple ? "⌘/" : "Ctrl+/";
$("account-menu").addEventListener("click", (event) => {
	const item = event.target.closest("[data-action]");
	if (!item) return;
	$("account-menu").hidePopover();
	$("app").classList.remove("menu-open");
	if (item.dataset.action === "settings") openSettings();
	else if (item.dataset.action === "shortcuts") showShortcuts();
	else if (item.dataset.action === "signout") void signOut();
});

function showBill(bill) {
	const body = $("billing");
	const money = new Intl.NumberFormat("en-US", { style: "currency", currency: bill.currency });
	const date = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
	const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
	const cycle = date.formatRange(new Date(bill.start), new Date(bill.end));
	const spend = bill.spending;
	const rows = el("dl", "bill-items");
	const row = (title, value) => rows.append(el("dt", "", title), el("dd", "", value));
	if (bill.total !== null && spend.limitCents !== null) row("Remaining", money.format(Math.max(0, spend.limitCents / 100 - bill.total)));
	if (bill.latest) row("Usage through", date.format(new Date(bill.latest)));
	row("Resets", stamp.format(spend.resetAt));
	body.replaceChildren(
		el("div", "bill-total", bill.total === null ? "Pending" : money.format(bill.total)),
		el("p", "sheet-lede", `Cloudflare charges · ${cycle}`), rows,
		el("p", "sheet-lede", "The limit covers the entire Cloudflare account and excludes cloud Macs. Delayed reports can put charges over the limit."),
	);
	if (spend.pause) body.append(el("p", "sheet-lede", spend.pause));
	if (bill.currency === "USD") {
		const form = el("form", "bill-limit");
		const label = el("label", "field");
		const input = el("input");
		input.inputMode = "decimal";
		input.placeholder = "No limit";
		input.required = true;
		input.pattern = "[0-9]{1,8}([.,][0-9]{1,2})?";
		input.title = "Enter a USD amount with up to two decimal places.";
		input.value = spend.limitCents === null ? "" : (spend.limitCents / 100).toFixed(2);
		label.append(el("span", "field-label", "Limit (USD)"), input);
		const save = el("button", "btn btn-primary", "Save limit");
		const remove = el("button", "btn btn-secondary", "Remove limit");
		remove.type = "button";
		remove.hidden = spend.limitCents === null;
		const error = el("p", "field-error");
		const cents = () => Math.round(Number(input.value.trim().replace(",", ".")) * 100);
		const update = () => { save.disabled = !input.value || cents() === spend.limitCents; };
		input.addEventListener("input", update);
		update();
		async function submit(limitCents) {
			input.disabled = save.disabled = remove.disabled = true;
			error.textContent = "";
			try {
				const result = await api("PUT", "/billing/cloudflare", { limitCents });
				if (form.isConnected && onSettingsPage("spending")) showBill(result);
			} catch (cause) {
				error.textContent = cause.message;
				input.disabled = remove.disabled = false;
				update();
			}
		}
		form.addEventListener("submit", event => {
			event.preventDefault();
			if (!save.disabled) void submit(cents());
		});
		remove.addEventListener("click", () => submit(null));
		const actions = el("div", "form-foot");
		actions.append(save, remove);
		form.append(label, el("p", "field-help", "Set the limit to zero to pause paid work for everyone."), actions, error);
		body.append(form);
	}
	const detail = el("details", "sub");
	const items = el("dl", "bill-items");
	for (const item of bill.items) items.append(el("dt", "", item.name), el("dd", "", money.format(item.cost)));
	const summary = el("summary");
	summary.append(icon("chevron-right"), "Cloudflare details");
	detail.append(summary, items, el("p", "sheet-lede", `Includes the Workers plan and reported usage across the Cloudflare account. Last checked ${stamp.format(spend.checkedAt)}.`));
	rows.after(detail);
	if (bill.namespaceUsage) {
		const section = el("section", "namespace-usage");
		const report = el("div");
		report.setAttribute("aria-live", "polite");
		const link = el("a", "sheet-lede", "Open Namespace billing");
		link.href = "https://cloud.namespace.so/workspace/settings/billing";
		link.target = "_blank";
		link.rel = "noopener noreferrer";
		section.append(el("h3", "", "Namespace"), report, link);
		body.append(section);
		void loadNamespaceUsage(report, date, stamp);
	}
}

async function loadNamespaceUsage(report, date, stamp) {
	report.replaceChildren(el("p", "sheet-lede", "Loading Mac usage…"));
	try {
		const usage = await api("GET", "/billing/namespace");
		if (!report.isConnected || !onSettingsPage("spending")) return;
		const period = date.formatRange(new Date(usage.start), new Date(usage.end));
		const hours = Math.floor(usage.wallMinutes / 60);
		const minutes = usage.wallMinutes % 60;
		const runtime = [hours && `${hours} h`, (minutes || !hours) && `${minutes} min`].filter(Boolean).join(" ");
		const rows = el("dl", "bill-items");
		const row = (title, value) => rows.append(el("dt", "", title), el("dd", "", value));
		row("Mac runtime", runtime);
		row("Compute unit minutes", usage.unitMinutes.toLocaleString());
		row("Last checked", stamp.format(usage.checkedAt));
		report.replaceChildren(el("p", "sheet-lede", `All Macs in the workspace · ${period} (UTC)`), rows);
	} catch {
		const retry = el("button", "btn btn-secondary", "Try again");
		retry.addEventListener("click", () => loadNamespaceUsage(report, date, stamp));
		report.replaceChildren(el("p", "field-error", "Couldn’t load Mac usage from Namespace."), retry);
	}
}

settingsPages.spending = async function openSpending() {
	const body = $("billing");
	const loading = el("p", "sheet-lede loading", "Loading spending…");
	body.replaceChildren(loading);
	const shown = () => loading.isConnected && onSettingsPage("spending");
	try {
		const bill = await api("GET", "/billing/cloudflare");
		if (shown()) showBill(bill);
	} catch (error) {
		if (!shown()) return;
		const retry = el("button", "btn btn-secondary", "Try again");
		retry.addEventListener("click", openSpending);
		body.replaceChildren(el("p", "problem", error.message), retry);
	}
};

// The Mac app downloads from the newest release, offered only on a Mac, which is "macOS" in Chromium and "MacIntel"
// elsewhere. An iPad says it is a Mac too, but has touch.
const onMac = /^mac/i.test(navigator.userAgentData?.platform ?? navigator.platform) && navigator.maxTouchPoints < 2;
const canOpenApp = onMac || navigator.platform === "iPhone";
const appLink = path => `tinyharness-session://${location.host}${path}`;
for (const link of document.querySelectorAll("[data-mac]")) link.hidden = !onMac;

// The sidebar suggests the app until it is downloaded or put away in this browser. The account menu always has it.
const macApp = $("mac-app");
if (onMac && !localStorage.getItem("macAppAnswered")) {
	const asked = navigator.userAgentData?.getHighEntropyValues?.(["architecture", "platformVersion"]);
	void Promise.resolve(asked).catch(() => {}).then((facts) => { macApp.hidden = !runsMacApp(facts); });
}
function answerMacApp(text, iconName) {
	localStorage.setItem("macAppAnswered", "1");
	macApp.hidden = true;
	toast(text, iconName);
}
macApp.querySelector("a").addEventListener("click", () => answerMacApp("Downloading. Open it and drag the app to Applications.", "arrow-down"));
macApp.querySelector("button").onclick = () => {
	answerMacApp("The Mac app is still in your account menu", "info");
	$("account-button").focus();
};

// ---- The open session’s cloud Mac ----

const desktop = $("mac-desktop");
const openMac = $("open-mac");
const stopMac = $("stop-mac");
let stoppingMac;

function setMac(status) {
	// Only the owner of a shared session can open its Mac.
	if (hostOf()) status = undefined;
	openMac.hidden = status !== "ready" && status !== "starting";
	if (openMac.hidden) {
		stoppingMac = null;
		stopMac.disabled = false;
		desktop.close();
	}
	const starting = status === "starting";
	openMac.classList.toggle("starting", starting);
	openMac.title = starting ? "Mac is starting" : "Open Mac desktop";
	$("mac-starting").hidden = !starting;
	renderDesktop();
}

// Leaving the desktop ends its connection and heartbeat, not the Mac. A stream reconnect keeps the same frame.
function renderDesktop() {
	const shown = desktop.querySelector("iframe");
	if (!desktop.open || !$("mac-starting").hidden) return shown?.remove();
	if (shown) return;
	const frame = el("iframe");
	frame.title = "Mac desktop";
	frame.src = `/mac.html#${state.current.id}`;
	desktop.append(frame);
}

openMac.onclick = () => {
	voice.cancel();
	$("mac-error").textContent = "";
	desktop.showModal();
	renderDesktop();
};
desktop.onclose = renderDesktop;
$("preview-desktop").onclick = () => openMac.click();
stopMac.onclick = async () => {
	const session = state.current;
	if (!await confirmAction({ title: "Stop this Mac?", text: "The Mac and any changes saved only on it will be lost.", ok: "Stop Mac" })) return;
	// It may have stopped by itself in the meantime.
	if (state.current !== session || openMac.hidden) return;
	stopMac.disabled = true;
	$("mac-error").textContent = "";
	const request = (stoppingMac = api("DELETE", `/sessions/${state.current.id}/mac`));
	try {
		const { stopped } = await request;
		if (!stopped) throw new Error("Could not stop the Mac. Try again.");
		if (stoppingMac === request) setMac();
	} catch (error) {
		if (stoppingMac !== request) return;
		stoppingMac = null;
		stopMac.disabled = false;
		if (desktop.open) $("mac-error").textContent = error.message;
		else toast(error.message, "alert");
	}
};

// ---- Sessions ----

// Existing /s/ links and old hash links still open the session, wherever it is filed now.
const pathOf = (id, projectId) => id ? `/s/${id}` : projectId ? `/projects/${projectId}` : "/";
function openLocation() {
	const params = new URLSearchParams(location.search);
	const filter = params.get("project") === "none" ? null : projectOf(params.get("project"))?.id;
	if (location.pathname === "/schedules") return showCalendar(filter, false);
	if (location.pathname === "/artifacts") return showArtifacts(filter, false);
	const workflow = /^\/workflows(?:\/([\da-f-]{36}))?$/.exec(location.pathname);
	if (workflow) return workflow[1] ? showWorkflow(workflow[1], null, false) : showWorkflows(false);
	const artifact = /^\/a\/([\da-f-]{36})$/.exec(location.pathname)?.[1];
	if (artifact) return showArtifact(artifact, Number(params.get("version")) || null, false);
	const place = /^\/projects(?:\/([^/]*))?$/.exec(location.pathname);
	if (place) {
		const project = projectOf(place[1]);
		// The project may be gone, or no longer shared.
		if (project) return openSession(null, { projectId: project.id });
		history.replaceState(null, "", "/projects");
		return projectHooks.show(false);
	}
	const id = /^\/s\/([^/]+)$/.exec(location.pathname)?.[1] ?? location.hash.slice(1);
	// Links to a new session in a project from before its page was one.
	const project = projectOf(/^\/p\/([^/]+)$/.exec(location.pathname)?.[1]);
	openSession(listed(id)?.id ?? null, { projectId: project?.id });
}
window.addEventListener("popstate", () => {
	closeDialogs();
	if (!$("app").hidden) openLocation();
});

// What takes the main column. Projects, schedules and artifacts take the open session's place. The session stays as it
// is underneath, and opening any session comes back. `parent` is the place this one is in, which its name leads back to.
let goToParent = null;
function showPlace(view, title, path, push, parent = null) {
	voice.cancel();
	closeDialogs();
	keepPlace();
	setView(view);
	$("app").classList.remove("menu-open");
	if (push && location.pathname + location.search !== path) history.pushState(null, "", path);
	$("place-title").textContent = title;
	goToParent = parent?.go;
	$("place-parent").hidden = !parent;
	$("place-parent").textContent = parent?.name;
	if (parent) $("place-parent").href = parent.path;
	document.title = `${title} · tiny-harness`;
	renderPlan();
	renderSessions();
}
function setView(view) {
	if (state.view === "artifact") closeArtifact();
	state.view = $("app").dataset.view = view;
}
// Where the person was in the open session, for when they come back to it.
function keepPlace() {
	const { draft, ready } = state.current;
	if (state.view !== "session" || !draft) return;
	Object.assign(draft, { start: input.selectionStart, end: input.selectionEnd, top: input.scrollTop });
	if (ready) draft.scrollTop = readingPosition();
}
// Puts another session underneath without leaving the place that is open.
function underneath(change) {
	const { view } = state;
	const path = location.pathname + location.search;
	change();
	if (view === "session") return;
	history.replaceState(null, "", path);
	openLocation();
}

function showCalendar(project, push = true) {
	showPlace("schedules", "Schedules", calendarPath(project), push);
	openCalendar(project);
}
function showWorkflows(push = true) {
	showPlace("workflows", "Workflows", workflowsPath, push);
	openWorkflows();
}
function showWorkflow(id, run, push = true) {
	showPlace("workflow", workflowOf(id) ? workflowTitle(id) : "Workflow", workflowPath(id), push, { name: "Workflows", path: workflowsPath, go: () => showWorkflows() });
	openWorkflow(id, run);
}
function showArtifacts(project, push = true) {
	showPlace("artifacts", "Artifacts", artifactsPath(project), push);
	openArtifacts(project);
}
function showArtifact(id, version, push = true) {
	showPlace("artifact", openTitle(), artifactPath(id, version), push, { name: "Artifacts", path: "/artifacts", go: () => showArtifacts() });
	openArtifact(id, version);
}
projectHooks.show = (push = true) => {
	showPlace("projects", "Projects", "/projects", push);
	$("library").scrollTop = 0;
};
onPlainClick($("place-parent"), () => goToParent());
onPlainClick($("open-schedules"), () => showCalendar());
onPlainClick($("open-workflows"), () => showWorkflows());
onPlainClick($("open-artifacts"), () => showArtifacts());
workflowHooks.list = () => showWorkflows();
workflowHooks.open = (id, run) => showWorkflow(id, run ?? null);
projectHooks.workflow = (workflow, session) => showWorkflow(workflow.id, workflow.runs.find((run) => run.session === session)?.id ?? null);
workflowHooks.title = (title) => {
	$("place-title").textContent = title;
	document.title = `${title} · tiny-harness`;
};
// Where a new workflow most likely belongs: the project the person was in last.
workflowHooks.recent = () => usedProjects()[0]?.id ?? null;
// Sends these words in a session of their own. What the person already wrote for a new session in that project stays.
// Answers whether they went out.
workflowHooks.begin = (projectId, text) => {
	const plan = planFor(startingModel(projectOf(projectId), localStorage.getItem("model")));
	if (!connected(plan)) {
		openPlan(plan?.id);
		return false;
	}
	const kept = blanks.get(projectId);
	blanks.delete(projectId);
	openSession(null, { history: "push", projectId });
	const { current } = state;
	current.draft.text = input.value = text;
	input.dispatchEvent(new Event("input"));
	$("composer").requestSubmit();
	if (hasDraft(kept)) blanks.set(projectId, kept);
	return !!current.sending;
};
workflowHooks.ask = async ({ projectId, model, effort }, text) => {
	const plan = planFor(model);
	if (!plan) throw new Error("Its model is no longer available. Ask in a new session instead.");
	if (!connected(plan)) {
		openPlan(plan.id);
		return false;
	}
	const session = await api("POST", "/sessions", { projectId, model, effort });
	const answer = await api("POST", `/sessions/${session.id}/messages`, { text, model, effort, timezone });
	if (!answer.accepted) throw new Error(answer.reason);
	state.sessions = state.sessions.filter((other) => other.id !== session.id);
	state.sessions.unshift({ ...session, model, running: true });
	openSession(session.id, { history: "push" });
	return true;
};
artifactHooks.list = (project) => showArtifacts(project);
artifactHooks.open = (id) => showArtifact(id, null);
projectHooks.artifacts = (project) => showArtifacts(project.id);
scheduleHooks.changed = renderProjects;
projectHooks.schedules = (project) => showCalendar(project.id);
// A run the calendar knows, or an artifact's session, may have started after the page last listed sessions.
workflowHooks.openSession = scheduleHooks.openSession = artifactHooks.openSession = async (id) => {
	try {
		if (!listed(id)) for (const row of await loadSessions()) if (!listed(row.id)) state.sessions.push(row);
		if (!listed(id)) return toast("That session is gone.", "alert");
		state.sessions.sort((a, b) => b.updatedAt - a.updatedAt);
		openSession(id, { history: "push" });
	} catch (error) {
		toast(error.message, "alert");
	}
};

// A session's name arrives a moment after its first message, and fades in where "New session" was.
let renamed = null;
let renaming = false;

// The sessions whose threads the person folded away, kept for this browser.
const folded = new Set(JSON.parse(localStorage.getItem("folded") ?? "[]"));

// A session's entry in the list. `work` is what its mark says, which for a folded session includes its threads.
function sessionLink(session, open, work = workOf(session), dated = false) {
	// A link, so it can open in another tab. A plain click switches here.
	const link = el("a", "session");
	link.href = pathOf(session.id);
	const name = titleText(session.title);
	link.title = [name, session.mention && `${session.mention.by} mentioned you`, session.owner && `${session.owner.name}’s session`, originText(session)].filter(Boolean).join("\n");
	if (session.id === open) link.setAttribute("aria-current", "page");
	const title = el("span", `session-title${session.id === renamed ? " renamed" : ""}`, name);
	link.append(workMark(work), title);
	link.classList.toggle("unread", work === "unread");
	const muted = muteMark(session);
	if (muted) link.append(muted);
	if (session.scheduleId) link.append(el("span", "run-time", runTime(session.createdAt)));
	else if (dated) link.append(el("span", "run-time", runTime(session.updatedAt)));
	const origin = originMark(session);
	if (origin) link.append(origin);
	// A thread's session already says who can see it. A private session keeps no place for the mark, so its last one ends the row.
	const person = !session.parentId && personMark(session);
	if (person) link.append(person);
	link.addEventListener("contextmenu", (event) => openContextMenu(event, link, session.id));
	onPlainClick(link, (event) => {
		if (!event.target.closest(".rename-field")) openSession(session.id, { history: "push" });
	});
	return link;
}

// A session with its threads under it, in the order the agent started them, so a thread keeps its place while
// others work. The button at the end of the session's row counts them and folds them away.
function family(session, threads, open, dated = false) {
	const node = el("div", "family");
	const head = el("div", "family-head");
	const inner = el("div");
	const list = el("div", "threads");
	list.append(inner);
	inner.append(...threads.map((thread) => sessionLink(thread, open, undefined, dated)));
	const fold = el("button", "fold");
	fold.type = "button";
	fold.append(el("span", "", String(threads.length)), icon("chevron-down", "icon-sm"));
	const link = sessionLink(session, open, undefined, dated);
	// The open thread always shows, whatever was folded. Unfolded, every row speaks for itself.
	const set = (shut) => {
		const work = shut ? familyWork([session, ...threads]) : workOf(session);
		link.querySelector(".work-mark").replaceWith(workMark(work));
		link.classList.toggle("unread", work === "unread");
		node.classList.toggle("folded", shut);
		inner.inert = shut;
		fold.setAttribute("aria-expanded", String(!shut));
		fold.setAttribute("aria-label", `${shut ? "Show" : "Hide"} ${plural(threads.length, "thread")}`);
	};
	set(folded.has(session.id) && !threads.some((thread) => thread.id === open));
	fold.addEventListener("click", () => {
		const shut = !node.classList.contains("folded");
		if (shut) folded.add(session.id);
		else folded.delete(session.id);
		localStorage.setItem("folded", JSON.stringify([...folded].filter(listed)));
		set(shut);
		// The sidebar and a project's page fold the same threads.
		for (const other of document.querySelectorAll(".family")) if (other !== node && other.session === session.id) other.fold(shut);
		pointToUnread();
	});
	node.session = session.id;
	node.fold = set;
	head.append(link, fold);
	node.append(head, list);
	return node;
}

// Rows folded into one, which opens on demand and stays open while it holds the open session.
function foldRows(id, name, rows, entry, holdsOpen = false) {
	const group = el("details", `session-group ${name.toLowerCase()}`);
	group.id = id;
	group.open = $(id)?.open || holdsOpen;
	const heading = el("summary", "group-label");
	heading.append(name, el("span", "count", String(rows.length)), icon("chevron-right", "icon-sm"));
	group.append(heading, ...rows.map(entry));
	return group;
}
// The same rows on the projects' pages, where there is room to say when each was last written in.
projectHooks.line = (session, threads = []) => sessionLink(session, null, familyWork([session, ...threads]), true);
projectHooks.entry = (session, threads) => threads ? family(session, threads, null, true) : sessionLink(session, null, undefined, true);
projectHooks.fold = foldRows;

// Rows that arrive or leave on their own wait until the pointer has left the list, so none slides from under it.
let held = false;
let shape = "";
$("sessions").addEventListener("pointerleave", () => {
	if (held) renderSessions();
});

function renderSessions(byItself = false) {
	// The list is drawn again when a session's name or state changes, which would end a rename in progress.
	if (renaming) return;
	const { current, view } = state;
	const open = view === "session" ? current.id : null;
	for (const [id, here] of [["new", view === "session" && !current.id && !onPage()], ["projects", view === "projects" || (view === "session" && onPage())], ["open-schedules", view === "schedules"], ["open-workflows", view.startsWith("workflow")], ["open-artifacts", view.startsWith("artifact")]]) {
		if (here) $(id).setAttribute("aria-current", "page");
		else $(id).removeAttribute("aria-current");
	}
	renderProjects();
	sessionsChanged();
	const selected = listed(open);
	const openEntry = selected?.deleteAt ? selected : familyRoot(selected);
	const listing = sessionListing(state.sessions, state.projects, open);
	const { groups, threads, archived } = listing;
	const next = JSON.stringify([listing, [...threads]], (key, value) => key === "project" ? value?.id : value?.createdAt ? value.id : value);
	held = byItself && next !== shape && matchMedia("(hover: hover)").matches && $("sessions").matches(":hover");
	if (held) return;
	shape = next;
	const entry = (session) => threads.has(session.id) ? family(session, threads.get(session.id), open) : sessionLink(session, open);
	const fold = (id, name, rows) => foldRows(id, name, rows, entry, rows.includes(openEntry));
	const sections = groups.map(({ project, rows, older }) => {
		const group = el("section");
		const heading = el("h2", "group-label");
		heading.id = `sessions-${project?.id ?? "unfiled"}`;
		heading.title = project?.name ?? "No project";
		const start = el("button", "icon-btn");
		start.type = "button";
		start.title = `New session in ${heading.title}`;
		start.setAttribute("aria-label", start.title);
		start.append(icon("plus"));
		start.addEventListener("click", () => projectHooks.fresh(project?.id ?? null));
		heading.append(el("span", "cut grow", heading.title), start);
		heading.addEventListener("contextmenu", (event) => {
			projectMenu.querySelector('[data-action="show"]').hidden = !project;
			projectFor = project;
			openMenu(event, projectMenu, heading);
		});
		group.setAttribute("aria-labelledby", heading.id);
		group.append(heading, ...rows.map(entry));
		if (older.length) group.append(fold(`older-${project?.id ?? "unfiled"}`, "Older", older));
		return group;
	});
	if (archived.length) {
		const group = fold("group-archived", "Archived", archived);
		if (group.querySelector(".tip")) group.querySelector("summary .count").before(el("span", "tip"));
		sections.push(group);
	}
	if (!sections.length) sections.push(el("p", "sessions-empty", "Your sessions appear here."));
	$("sessions").replaceChildren(jumps.up, ...sections, jumps.down);
	renamed = null;
	pointToUnread();
}

// Rows keep their places, so an unread one can be out of sight. The edge it lies beyond says how many there are, and
// goes to the nearest.
const jumps = Object.fromEntries(["up", "down"].map((way) => {
	const jump = el("div", `unread-jump ${way} off`);
	const button = el("button");
	button.type = "button";
	button.append(el("span", "dot"), el("span"), icon(`arrow-${way}`));
	jump.append(button);
	return [way, jump];
}));
function pointToUnread() {
	const list = $("sessions").getBoundingClientRect();
	const beyond = { up: [], down: [] };
	for (const row of $("sessions").querySelectorAll(".session.unread")) {
		if (row.closest(".folded .threads") || !row.checkVisibility()) continue;
		const { top, bottom } = row.getBoundingClientRect();
		const middle = (top + bottom) / 2;
		if (middle < list.top) beyond.up.unshift(row);
		else if (middle > list.bottom) beyond.down.push(row);
	}
	for (const [way, jump] of Object.entries(jumps)) {
		const [nearest] = beyond[way];
		jump.classList.toggle("off", !nearest);
		if (!nearest) continue;
		jump.querySelector("button > span:not(.dot)").textContent = `${beyond[way].length} unread`;
		jump.firstChild.onclick = () => nearest.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
	}
}
$("sessions").addEventListener("scroll", pointToUnread, { passive: true });
$("sessions").addEventListener("toggle", pointToUnread, true);
new ResizeObserver(pointToUnread).observe($("sessions"));

// ---- Read, unread and muted ----

// What someone is looking at is read. A dot they put back themselves stays until they open the session again.
const watching = (id) => state.current.id === id && state.view === "session" && !document.hidden;
function readOpen() {
	const row = listed(state.current.id);
	if (row?.unread && !row.keepUnread && watching(row.id)) void mark(row, { unread: false });
}

// The list shows the change at once, and one the Worker read before it must not undo it.
async function mark(row, change) {
	const before = state.sessions.map((session) => [session, session.unread, session.muted, session.mention]);
	const covered = change.muted !== undefined && row.run && !row.owner ? state.sessions.filter((session) => session.run && !session.owner && session.scheduleId === row.scheduleId) : [row];
	for (const session of covered) {
		if (session.unread) session.kept = true;
		session.unread = change.unread || undefined;
		session.mention = undefined;
		if (change.muted !== undefined) session.muted = change.muted || undefined;
		session.marking = (session.marking ?? 0) + 1;
	}
	renderSessions();
	try {
		await api("PUT", `/sessions/${row.id}/mark`, change);
	} catch (error) {
		// Reading is worth no alert. The next look at the session says it again.
		if (change.unread !== false) toast(error.message, "alert");
		for (const [session, unread, muted, mention] of before) if (covered.includes(session)) Object.assign(session, { unread, muted, mention });
		renderSessions();
	} finally {
		refreshes++;
		for (const session of covered) session.marking--;
	}
}
hooks.runningChanged = () => {
	const row = listed(state.current.id);
	if (!row || row.running === state.current.running) return;
	// A completed turn can archive itself or keep a Slack session. Both changes live in the index.
	if (row.running) {
		refreshSoon();
		// Seen as it ended, so it is not unread on another device either.
		if (watching(row.id)) void mark(row, { unread: false });
	}
	row.running = state.current.running;
	renderSessions();
};

hooks.title = (title) => {
	const { current } = state;
	const listed = state.sessions.find((session) => session.id === current.id);
	if (!listed || listed.title === title) return;
	listed.title = title;
	if (renaming) return;
	$("title").textContent = titleText(title);
	if (state.view === "session") document.title = `${$("title").textContent} · tiny-harness`;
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

function remember(session) {
	opened.delete(session.id);
	opened.set(session.id, session);
	if (opened.size <= OPENED_LIMIT) return;
	for (const [id, other] of opened) {
		if (other !== state.current && !other.sending) {
			opened.delete(id);
			break;
		}
	}
}

function startingPoint(project) {
	return { scope: project.id, repo: project.repo, branch: project.branch };
}

function restoreLabel(row, target) {
	if (target !== row) return "Restore parent session";
	return row.parentId ? "Restore thread" : "Restore session";
}

function renderWorkspace(byItself) {
	renderProjectHeader();
	renderModelMenu();
	renderSessionMcp();
	renderInvitations();
	renderSessions(byItself);
	const row = listed(state.current.id);
	const root = familyRoot(row);
	const archived = archivedBy(row);
	const expires = !archived && !!(root?.ephemeralUntil || root?.run);
	// Keeping applies to the family. Only the linked session can report back to Slack.
	const slack = row?.slackThread?.startsWith("https://") ? row.slackThread : null;
	$("session-notice").hidden = !archived && !expires && !slack;
	$("slack-thread").hidden = !slack;
	if (slack) $("slack-thread").href = slack;
	$("slack-help").hidden = !slack || !!archived;
	$("ephemeral-expiry").hidden = !expires;
	$("keep-session").hidden = !expires || !!row.owner;
	if (expires) {
		$("ephemeral-expiry").textContent = root.run ? `${runName(root)} · Deleted after 20 newer runs` : "Expires after 7 idle days";
		$("ephemeral-expiry").title = originText(root);
		$("keep-session").disabled = !!root.filing;
		$("keep-session").onclick = () => keepSession(root);
	}
	$("archive-expiry").hidden = $("restore-session").hidden = !archived;
	renderShare();
	if (archived) {
		$("archive-date").textContent = new Date(row.deleteAt ?? archived.deleteAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
		$("restore-session").textContent = restoreLabel(row, archived);
		$("restore-session").onclick = () => setArchived(archived, false);
		$("checkout-error").hidden = true;
	}
}

// ---- Sharing ----

// The button shows where sharing means something: on one's own session in a project with other people, and on a
// coworker's session, where it names them.
function renderShare() {
	const row = listed(state.current.id);
	const project = projectOf(row?.projectId);
	const button = $("share-button");
	state.current.log.classList.toggle("private", !!row && isPrivate(state.current));
	button.hidden = !row || (!row.owner && (!!row.parentId || !!row.deleteAt || !canShareWith(project)));
	if (button.hidden) return $("share-menu").hidePopover();
	const name = row.owner?.name;
	button.lastElementChild.textContent = name ?? (row.shared ? "Shared" : "Share");
	button.title = name ? `${name}’s session` : row.shared ? `Shared with ${project.name}` : "Only you can see this session";
	button.setAttribute("aria-label", button.title);
	const toggle = $("share-switch");
	toggle.hidden = !!name;
	toggle.setAttribute("aria-checked", String(!!row.shared));
	$("share-label").textContent = `Share with ${project?.name}`;
	$("share-hint").textContent = name
		? `Messages here run on ${name}’s plan and connections. Fork a reply to continue in your own session.`
		: "Members can read this whole conversation and its files, send messages, stop it and fork it. It runs on your plan and connections.";
}
anchorPopover($("share-menu"), $("share-button"), "end");
$("share-switch").onclick = () => toggleShared(listed(state.current.id));
async function toggleShared(row) {
	if (!row || row.sharing) return;
	const shared = !row.shared;
	const set = (value) => {
		row.shared = value || undefined;
		renderWorkspace();
	};
	row.sharing = true;
	set(shared);
	try {
		await api("PATCH", `/sessions/${row.id}`, { shared });
		refreshes++;
	} catch (error) {
		set(!shared);
		toast(error.message, "alert");
	} finally {
		row.sharing = false;
	}
}
$("share-link").onclick = () => {
	$("share-menu").hidePopover();
	void copyLink(state.current.id);
};
async function copyLink(id) {
	try {
		await navigator.clipboard.writeText(location.origin + pathOf(id));
		toast("Session link copied");
	} catch {
		toast("Couldn’t copy the session link.", "alert");
	}
}

function openSession(id, { history: how = "replace", projectId = null, carryDraft = false } = {}) {
	voice.cancel();
	setMac();
	leavePreview();
	keepPlace();
	setView("session");
	const previous = state.current;
	const row = listed(id);
	if (row) projectId = row.projectId;
	previous.stream?.abort();
	state.project = projectOf(projectId);
	let session = id ? opened.get(id) : blanks.get(projectId);
	if (!session) {
		session = blankSession(id);
		session.model = row?.model;
		session.effort = row?.effort ?? localStorage.getItem("effort");
		if (!id && state.project) session.setup = startingPoint(state.project);
		session.draft = row ? (row.draft ??= {}) : {};
	}
	// Only carry a draft into an empty composer. A project can supply its own default model.
	if (carryDraft && session !== previous && !previous.id && !previous.sending && !session.sending && !hasDraft(session) && (hasDraft(previous) || previous.draft?.model)) {
		session.model = sessionModel(previous, state.project, localStorage.getItem("model"), { projectChanged: true });
		session.draft = previous.draft;
		previous.draft = {};
		session.effort = previous.effort;
	}
	state.current = session;
	session.projectId = projectId;
	if (row) row.keepUnread = false;
	// Not before the caller is done, which may have put this session underneath another place.
	queueMicrotask(readOpen);
	session.scrollTop = session.draft.scrollTop;
	if (id) remember(session);
	else blanks.set(projectId, session);
	$("app").classList.remove("menu-open");
	const path = pathOf(id, projectId);
	if (how === "push" && location.pathname !== path) history.pushState(null, "", path);
	else history.replaceState(null, "", path);
	$("title").textContent = titleText(row?.title);
	document.title = id || state.project ? `${id ? $("title").textContent : state.project.name} · tiny-harness` : "tiny-harness";
	$("session-menu-button").hidden = !id;
	showWelcome(!session.sending && (!id || session.started === false));
	setLive(session.liveText ? "text" : "", session.liveText ?? "");
	input.value = session.draft.text ?? "";
	renderImages();
	resizeInput();
	paintRunning();
	renderWorkspace();
	mount(session.ready ? session.log : loader);
	openPage();
	loadSessionServers();
	if (matchMedia("(hover: hover)").matches) input.focus({ preventScroll: true });
	input.setSelectionRange(session.draft.start ?? input.value.length, session.draft.end ?? input.value.length);
	input.scrollTop = session.draft.top ?? 0;
	if (id) {
		void follow(session);
		void loadSetup(session);
	}
}

async function loadSetup(session) {
	if (session.saving) await session.saving;
	const choice = session.connections;
	try {
		const view = await api("GET", `/sessions/${session.id}`);
		if (state.current !== session || session.connections !== choice) return;
		session.loadingSetup = false;
		session.saved = session.connections = view.connections;
		session.setup ??= view.setup;
		loadSessionServers();
		session.started ||= view.started;
		if (!session.started && !session.sending) {
			renderProjectHeader();
			showWelcome(true);
		}
		renderSessionMcp();
	} catch (error) {
		if (state.current === session) toast(error.message, "alert");
	}
}

// Reads the list of sessions again: the ones that are new, such as a thread the agent just started, the names
// and states of the others, expired sessions and threads an agent deleted. Keep other sessions because a
// session the page just made can be missing from a list the Worker read a moment earlier. A list that a later
// request replaced is ignored, so a thread a newer list added does not leave again.
let refreshes = 0;
async function refreshSessions() {
	const asked = ++refreshes;
	const fresh = await loadSessions();
	if (asked !== refreshes) return;
	if (fresh.some((item) => item.projectId && !projectOf(item.projectId))) await refreshProjects();
	const ids = new Set(fresh.map((item) => item.id));
	const gone = new Set(state.sessions.filter((session) => (session.owner || session.parentId || session.run || session.deleteAt || session.ephemeralUntil) && !ids.has(session.id)).map((session) => session.id));
	if (gone.size) forget(gone);
	let changed = false;
	for (const item of fresh) {
		const row = listed(item.id);
		if (!row) {
			state.sessions.push(item);
			changed = true;
			continue;
		}
		if (row.run && !item.run) {
			row.run = false;
			row.updatedAt = item.updatedAt;
			changed = true;
		}
		for (const key of ["unread", "muted", "mention"]) {
			if (row.marking || (key === "mention" ? row.mention?.at === item.mention?.at : row[key] === item[key])) continue;
			row[key] = item[key];
			changed = true;
		}
		for (const key of ["deleteAt", "ephemeralUntil", "slackThread", "shared", "projectId", ...(item.owner ? ["model", "effort"] : [])]) {
			if (row[key] === item[key] || row.sharing || (row.filing && (key === "deleteAt" || key === "ephemeralUntil"))) continue;
			row[key] = item[key];
			row.updatedAt = item.updatedAt;
			changed = true;
			const open = opened.get(row.id);
			if (!open || !["projectId", "model", "effort"].includes(key)) continue;
			open[key] = item[key];
			if (open === state.current) state.project = projectOf(row.projectId);
		}
		if (item.id !== state.current.id && !opened.get(item.id)?.sending && (row.running !== item.running || row.title !== item.title)) {
			row.running = item.running;
			row.title = item.title;
			changed = true;
		}
	}
	if (!changed) return;
	state.sessions.sort((a, b) => b.updatedAt - a.updatedAt);
	readOpen();
	renderWorkspace(true);
}

// An open session has a live stream, but only the index tells us if its agent kept it.
setInterval(() => {
	if (!state.me || document.hidden || !state.sessions.some((s) => s.running && (s.id !== state.current.id || s.ephemeralUntil))) return;
	void refreshSessions().catch(() => {});
}, 4000);
// A coworker can mention someone while nothing runs.
setInterval(() => {
	if (state.projects.some(canShareWith)) refreshSoon();
}, 20_000);

// Catch work started in Slack, on another device, or by an agent. Coalesce events that arrive together.
let refreshTimer;
function refreshSoon() {
	clearTimeout(refreshTimer);
	if (state.me && !document.hidden) refreshTimer = setTimeout(() => void refreshSessions().catch(() => {}), 300);
}
document.addEventListener("visibilitychange", refreshSoon);

// Someone may have added this person to a project, or changed one they share. Known projects keep their
// identity, because open sheets and drafts point at them.
async function refreshProjects() {
	const fresh = await api("GET", "/projects");
	if ($("project-editor").open || JSON.stringify(fresh) === JSON.stringify(state.projects)) return;
	state.projects = fresh.map((item) => {
		const known = projectOf(item.id);
		return known ? replaceProject(known, item) : item;
	});
	if (state.project && !projectOf(state.project.id)) forgetProject(state.project);
	renderWorkspace();
}
function replaceProject(known, item) {
	for (const key of Object.keys(known)) delete known[key];
	return Object.assign(known, item);
}
function forgetProject(project) {
	state.projects = state.projects.filter((other) => other.id !== project.id);
	blanks.delete(project.id);
	if (state.project?.id !== project.id) return;
	state.project = null;
	if (state.current.id) return;
	// The page of a project that is gone, or no longer shared, becomes the directory.
	const { view } = state;
	underneath(() => openSession(null));
	if (view !== "session") return;
	history.replaceState(null, "", "/projects");
	projectHooks.show(false);
}
document.addEventListener("visibilitychange", () => {
	if (state.me && !document.hidden) void refreshProjects().catch(() => {});
});
peopleHooks.changed = (project, saved) => {
	replaceProject(project, saved);
	renderWorkspace();
};
peopleHooks.left = (project) => {
	closeDialogs();
	forgetProject(project);
	renderWorkspace();
	refreshSoon();
	toast(`You left ${project.name}`);
};
window.addEventListener("focus", refreshSoon);
hooks.threads = refreshSoon;
scheduleHooks.refreshSessions = refreshSoon;
hooks.fork = async (source, turn) => {
	if (!planFor(source.model)?.forks) return;
	try {
		// A copy of a coworker's session runs on this person's plan: the same model when they have it, or their own.
		const model = hostOf(source) && (connected(planFor(source.model)) ? source.model : startingModel(projectOf(source.projectId), localStorage.getItem("model")));
		const effort = model && chosenEffort(effortsFor(model), source.effort).value;
		const fork = await api("POST", `/sessions/${source.id}/fork`, { turn, ...(model && { model, effort }) });
		if (!listed(fork.id)) state.sessions.unshift(fork);
		if (state.current === source && state.view === "session") openSession(fork.id, { history: "push" });
		else renderWorkspace();
	} catch (error) {
		toast(error.message, "alert");
	}
};
hooks.openThread = async (id) => {
	try {
		if (!listed(id)) await refreshSessions();
		if (!listed(id)) return toast("That thread is gone.", "alert");
		openSession(id, { history: "push" });
	} catch (error) {
		toast(error.message, "alert");
	}
};

joinHooks.joined = async (projectId) => {
	await refreshProjects();
	openSession(null, { history: "push", projectId });
	// What is shared there, and who already wrote to them.
	refreshSoon();
};
joinHooks.declined = () => renderReady();
joinHooks.switchAccount = async (next) => {
	await fetch("/auth/signout", { method: "POST" }).catch(() => {});
	location.replace(`/signin?next=${encodeURIComponent(next)}`);
};
projectHooks.fresh = (projectId, carryDraft) => openSession(null, { history: "push", projectId, carryDraft });
projectHooks.open = (id) => openSession(id, { history: "push" });
projectHooks.hasDraft = (id) => hasDraft(blanks.get(id));
projectHooks.updated = (project, modelChanged) => {
	const blank = blanks.get(project.id);
	if (blank && !blank.sending) {
		blank.setup = startingPoint(project);
		if (modelChanged) blank.model = sessionModel(blank, project, localStorage.getItem("model"), { projectChanged: true });
	}
	renderWorkspace();
};
projectHooks.move = async (row, projectId) => {
	try {
		await api("PATCH", `/sessions/${row.id}`, { projectId });
		refreshes++;
		row.projectId = projectId;
		// Another project has other people, so the session starts there private.
		row.shared = undefined;
		// A session's threads are filed with it.
		for (const thread of state.sessions) if (thread.parentId === row.id) thread.projectId = projectId;
		if (state.current.id === row.id) {
			state.current.projectId = projectId;
			state.project = projectOf(projectId);
			renderWorkspace();
		} else renderSessions();
		toast(`Moved to ${projectOf(projectId)?.name ?? "No project"}`);
	} catch (error) {
		toast(error.message, "alert");
	}
};
onPlainClick(document.querySelector(".brand"), () => openSession(null, { history: "push" }));
// A new session starts in the project the person is in. It can still be changed there. A project's page is already a new
// session in it, so from there it starts without a project. The second click of a double click
// stays on the page the first one opened.
$("new").addEventListener("click", (event) => {
	const id = state.view === "session" && (!onPage() || event.detail > 1) ? state.current.projectId : null;
	projectHooks.fresh(projectOf(id)?.archived ? null : id);
});
$("menu").addEventListener("click", () => $("app").classList.toggle("menu-open"));
$("close-sidebar").addEventListener("click", () => $("app").classList.remove("menu-open"));
$("scrim").addEventListener("click", () => $("app").classList.remove("menu-open"));
document.addEventListener("keydown", (event) => {
	if (event.key === "Escape" && !document.querySelector("dialog[open]")) $("app").classList.remove("menu-open");
});

// ---- Session actions ----

// Archives the open session: ⌃⌘A on Apple's keyboards, as in Mail and the apps, and Ctrl+Alt+A elsewhere. AltGr counts
// as Ctrl+Alt on Windows, and types letters.
const archiveKeys = onApple ? "⌃⌘A" : "Ctrl+Alt+A";
document.addEventListener("keydown", (event) => {
	const held = event.ctrlKey && !event.shiftKey && (onApple ? event.metaKey && !event.altKey : event.altKey && !event.metaKey && !event.getModifierState("AltGraph"));
	if (!held || event.key.toLowerCase() !== "a" || event.repeat || event.defaultPrevented || $("app").hidden || document.querySelector("dialog[open]")) return;
	const row = state.view === "session" ? listed(state.current.id) : null;
	if (!row || row.owner || archivedBy(row)) return;
	event.preventDefault();
	for (const menu of document.querySelectorAll(".menu:popover-open")) menu.hidePopover();
	void setArchived(row, true);
});

// The session menu acts on the open session from the header's button, and on any session from a right-click on
// its entry in the list. Both show the same items.
// Some browsers keep even Universal Links on the web. Only request the app on an explicit click.
const contextMenu = $("session-menu").cloneNode(true);
contextMenu.id = "session-context";
document.body.append(contextMenu);
let contextFor = null;
anchorPopover($("session-menu"), $("session-menu-button"), "end");
for (const [menu, target, inList] of [[$("session-menu"), () => state.current.id, false], [contextMenu, () => contextFor, true]]) {
	const item = (action) => menu.querySelector(`[data-action="${action}"]`);
	menu.addEventListener("beforetoggle", (event) => {
		if (event.newState !== "open") return;
		const row = listed(target());
		const thread = !!row.parentId;
		// A coworker's session is theirs to rename, file and archive.
		const mine = !row.owner;
		const root = familyRoot(row);
		const restoreTarget = archivedBy(row);
		const active = mine && !restoreTarget;
		const open = state.view === "session" && row.id === state.current.id;
		const project = projectOf(row.projectId);
		const slack = root?.slackThread?.startsWith("https://") ? root.slackThread : null;
		// What a person read or muted is theirs, whoever's session it is.
		const offered = {
			unread: !restoreTarget && (!!row.mention || (!row.running && !row.muted)),
			mute: !restoreTarget,
			restore: mine && !!restoreTarget,
			keep: active && !!(root?.ephemeralUntil || root?.run),
			// A session of an archived project has no entry in the list to rename it in.
			rename: active && (!inList || !!entryTitle(row.id)),
			setup: active && open,
			share: active && !thread && canShareWith(project),
			mac: open && !openMac.hidden,
			move: active && !thread,
			parent: thread && !!root,
			project: !thread && !!project,
			slack: !!slack,
			"copy-link": true,
			"open-app": canOpenApp,
			archive: active,
			delete: mine && !!restoreTarget,
		};
		for (const [action, shown] of Object.entries(offered)) item(action).hidden = !shown;
		const [marks, ending] = menu.querySelectorAll(".menu-sep");
		marks.hidden = !offered.mute;
		ending.hidden = !offered.archive && !offered.delete;
		item("unread").querySelector("span").textContent = row.unread ? "Mark as read" : "Mark as unread";
		item("mute").querySelector("use").setAttribute("href", row.muted ? "#i-bell" : "#i-mute");
		item("mute").querySelector("span").textContent = `${row.muted ? "Unmute" : "Mute"} ${row.run && mine ? "schedule" : thread ? "thread" : "session"}`;
		if (restoreTarget) item("restore").querySelector("span").textContent = restoreLabel(row, restoreTarget);
		item("share").querySelector("span").textContent = `Share with ${project?.name}`;
		item("share").setAttribute("aria-checked", String(!!row.shared));
		item("parent").querySelector("span").textContent = `Open “${titleText(root?.title)}”`;
		if (slack) item("slack").href = slack;
		item("archive").querySelector(".option-text span").textContent = thread ? "Archive thread" : "Archive session";
		item("archive").querySelector("kbd").textContent = open ? archiveKeys : "";
		item("delete").querySelector("span").textContent = thread ? "Delete thread" : "Delete session";
	});
	menu.addEventListener("click", (event) => {
		const action = event.target.closest("[data-action]")?.dataset.action;
		if (!action) return;
		menu.hidePopover();
		const id = target();
		const row = listed(id);
		if (!row) return;
		if (action === "unread") {
			row.keepUnread = !row.unread;
			void mark(row, { unread: !row.unread });
		} else if (action === "mute") void mark(row, { muted: !row.muted });
		else if (action === "restore") void setArchived(archivedBy(row), false);
		else if (action === "keep") void keepSession(familyRoot(row));
		else if (action === "rename") renameSession(id, inList);
		else if (action === "setup") showSetup();
		else if (action === "share") void toggleShared(row);
		else if (action === "mac") openMac.click();
		else if (action === "move") find("projects", row);
		else if (action === "parent") openSession(row.parentId, { history: "push" });
		else if (action === "project") showProjects(projectOf(row.projectId));
		else if (action === "copy-link") void copyLink(id);
		else if (action === "open-app") location.href = appLink(pathOf(id));
		else if (action === "archive") void setArchived(row, true);
		else if (action === "delete") void deleteSession(id);
	});
}

// A right-click on a project's name over its sessions.
const projectMenu = $("project-context");
let projectFor = null;
projectMenu.addEventListener("click", (event) => {
	const action = event.target.closest("[data-action]")?.dataset.action;
	if (!action) return;
	projectMenu.hidePopover();
	if (action === "new") projectHooks.fresh(projectFor?.id ?? null);
	else showProjects(projectFor);
});

for (const menu of [contextMenu, projectMenu]) menu.addEventListener("toggle", (event) => {
	if (event.newState === "closed") document.querySelector(".menu-target")?.classList.remove("menu-target");
});

function openContextMenu(event, entry, id) {
	contextFor = id;
	openMenu(event, contextMenu, entry);
}
projectHooks.menu = openContextMenu;

function openMenu(event, menu, entry) {
	event.preventDefault();
	if (menu.matches(":popover-open")) menu.hidePopover();
	document.querySelector(".menu-target")?.classList.remove("menu-target");
	entry.classList.add("menu-target");
	// The menu key and Shift+F10 open it below the entry instead of at the pointer.
	const rect = entry.getBoundingClientRect();
	const x = event.clientX || rect.left + 10;
	const y = event.clientY || rect.bottom + 4;
	menu.showPopover();
	Object.assign(menu.style, {
		left: `${Math.max(8, Math.min(x, innerWidth - 12 - menu.offsetWidth))}px`,
		top: `${Math.max(8, Math.min(y, innerHeight - 12 - menu.offsetHeight))}px`,
	});
}

// Asks the Worker to keep, archive or restore a session, one change at a time in the order they were made. `row.filing`
// settles with what went wrong, if anything, and `row.saved` is what the Worker last said.
function file(row, change) {
	const earlier = row.filing;
	row.saved ??= { deleteAt: row.deleteAt, ephemeralUntil: row.ephemeralUntil, run: row.run };
	return row.filing = (async () => {
		await earlier;
		try {
			const { deleteAt } = await api("PATCH", `/sessions/${row.id}`, change);
			row.saved = { deleteAt: deleteAt ?? undefined, ephemeralUntil: undefined, run: false };
		} catch (error) {
			return error;
		}
	})();
}

// The last change is through. A list the Worker read before it must not undo it.
function filed(row) {
	refreshes++;
	Object.assign(row, row.saved);
	row.saved = row.filing = undefined;
	if (state.me) renderWorkspace();
}

async function keepSession(row) {
	if (!row || row.filing) return;
	const filing = file(row, { keep: true });
	renderWorkspace();
	const error = await filing;
	if (row.filing !== filing) return;
	filed(row);
	if (error) toast(error.message, "alert");
	else toast("Session kept");
}

const ARCHIVED_MS = 7 * 24 * 3_600_000;
// The list shows the change at once, and goes back if the Worker refuses. Archiving the open session goes on to the
// next one, and its toast can bring it back (`reopen`).
async function setArchived(row, archived, reopen = null) {
	if (!row || !!row.deleteAt === archived) return;
	// The Worker archives nothing that runs. What the page last heard may be old, so ask before anything moves.
	const busy = archived && state.sessions.some((each) => each.running && (each === row || each.parentId === row.id));
	if (busy && row.filing) return;
	const filing = file(row, { archived });
	const show = () => {
		const from = state.current.id;
		const affectsOpen = () => row.id === state.current.id || familyRoot(listed(state.current.id)) === row;
		const next = archived && state.view === "session" && affectsOpen() ? nextTo(row) : null;
		Object.assign(row, { deleteAt: archived ? Date.now() + ARCHIVED_MS : undefined, ephemeralUntil: undefined, run: false });
		if (next) {
			openSession(next.id, { projectId: next.projectId });
			const landed = state.current;
			toast("Archived for 7 days", "check", {
				label: "Undo",
				// A project's page has its name and the composer at the top.
				high: !!next.id || !next.projectId,
				run: () => void setArchived(listed(row.id), false, () => openSession(from, { history: state.view === "session" && state.current === landed ? "replace" : "push" })),
			});
		} else {
			reopen?.();
			if (!affectsOpen() || state.view !== "session") toast(archived ? "Archived for 7 days" : row.parentId ? "Thread restored" : "Session restored");
		}
		renderWorkspace();
	};
	if (!busy) show();
	const error = await filing;
	// A later change to the same session speaks for this one.
	if (row.filing !== filing || !state.me) return;
	if (busy && !error) show();
	filed(row);
	if (!error || !listed(row.id)) return;
	// By now the person may be somewhere else, so the toast names the session.
	toast(error.status === 409 ? error.message : archived ? `Couldn’t archive “${titleText(row.title)}”. It’s back in the list.` : `Couldn’t restore “${titleText(row.title)}”. It’s still archived.`, "alert");
	// The answer may have been lost after the Worker made the change.
	refreshSoon();
}

async function deleteSession(id) {
	const under = state.sessions.filter((session) => session.parentId === id);
	const thread = !!listed(id)?.parentId;
	const ok = await confirmAction({
		title: `Delete this ${thread ? "thread" : "session"}?`,
		text: `Its container, its files, and its conversation are deleted${under.length ? `, and so ${under.length === 1 ? "is its thread" : `are its ${under.length} threads`}` : ""}. This cannot be undone.`,
		ok: thread ? "Delete thread" : "Delete session",
	});
	if (!ok) return;
	try {
		await api("DELETE", `/sessions/${id}`);
		refreshes++;
	} catch (error) {
		return toast(error.message, "alert");
	}
	forgetFamily(id);
	toast(thread ? "Thread deleted" : "Session deleted");
}

function forgetFamily(id) {
	forget(new Set(state.sessions.filter((row) => row.id === id || row.parentId === id).map((row) => row.id)));
}

// Takes deleted sessions out of the list. When the open one is among them, an open thread goes back to its
// session, and anything else to a new session in the same project.
function forget(gone) {
	const shown = listed(state.current.id);
	state.sessions = state.sessions.filter((session) => !gone.has(session.id));
	for (const each of gone) opened.delete(each);
	if (gone.has(state.current.id)) underneath(() => openSession(listed(shown?.parentId) ? shown.parentId : null, { projectId: shown?.projectId }));
	else renderSessions();
}

// A session's name in the list.
const entryTitle = (id) => document.querySelector(`#sessions .session[href="${pathOf(id)}"] .session-title`);

// Turns a session's name into a text field where the menu was opened: its entry in the list, or the header.
// Enter or leaving the field saves, and Escape keeps the old name.
function renameSession(id, inList) {
	const listed = state.sessions.find((session) => session.id === id);
	if (!listed || renaming) return;
	const holder = inList ? entryTitle(id) : $("title");
	if (!holder) return;
	// The entry is in the sidebar, which a project's page on a narrow screen covers, and may be folded under Older.
	if (inList) {
		$("app").classList.add("menu-open");
		holder.closest("details")?.setAttribute("open", "");
	}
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
				if (state.view === "session") document.title = `${$("title").textContent} · tiny-harness`;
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
const voice = dictation(input, updateAct);

// Bound both the agent's input and the much smaller copy replayed in the transcript.
function jpeg(bitmap, edge, limit) {
	const canvas = document.createElement("canvas");
	const context = canvas.getContext("2d");
	let scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
	for (;;) {
		canvas.width = Math.max(1, Math.round(bitmap.width * scale));
		canvas.height = Math.max(1, Math.round(bitmap.height * scale));
		context.fillStyle = "white";
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		for (const quality of [0.9, 0.75]) {
			const data = canvas.toDataURL("image/jpeg", quality).split(",")[1];
			if (!data) throw new Error("Image encoding failed");
			if (data.length <= limit) return data;
		}
		scale *= 0.75;
	}
}

function renderImages() {
	const { draft } = state.current;
	$("attachments").replaceChildren(...(draft.images ?? []).map((image, i) => {
		const tile = el("div", "attachment");
		if (image.preview) tile.append(pictureButton(`Preview image ${i + 1}`, `data:image/jpeg;base64,${image.preview}`, `data:image/jpeg;base64,${image.data}`));
		const remove = el("button", "icon-btn floating");
		remove.type = "button";
		remove.setAttribute("aria-label", `Remove image ${i + 1}`);
		remove.append(icon("x", "icon-sm"));
		remove.onclick = () => {
			draft.images.splice(i, 1);
			imagesChanged(draft);
			input.focus({ preventScroll: true });
		};
		tile.append(remove);
		return tile;
	}));
}

function imagesChanged(draft) {
	if (!state.me) return;
	if (draft === state.current.draft) {
		renderImages();
		if (!state.current.id) renderModelMenu();
		updateAct();
	}
	renderSessions();
}

input.addEventListener("paste", async (event) => {
	const files = [...event.clipboardData.files].filter(file => file.type.startsWith("image/"));
	if (!files.length) return;
	event.preventDefault();
	if (!planFor(state.current.model)?.images) return toast("Choose a model that accepts images to paste a picture.", "alert");
	const { draft } = state.current;
	draft.images ??= [];
	if (draft.images.length + files.length + (state.current.sendingImages ?? 0) > 4) return toast("Send up to four images at a time.", "alert");
	// Reserve each place before decoding. A second paste or a switch of sessions must not reorder images.
	const slots = files.map(() => ({}));
	draft.images.push(...slots);
	imagesChanged(draft);
	for (const [i, file] of files.entries()) {
		const image = slots[i];
		if (!draft.images?.includes(image)) continue;
		let bitmap;
		try {
			bitmap = await createImageBitmap(file);
			if (!draft.images?.includes(image)) continue;
			image.preview = jpeg(bitmap, 200, 24_000);
			image.data = jpeg(bitmap, 2000, 1_000_000);
		} catch {
			if (!draft.images?.includes(image)) continue;
			draft.images = draft.images.filter(item => item !== image);
			toast("Couldn’t read that image. Try copying a screenshot instead.", "alert");
		} finally {
			bitmap?.close();
			imagesChanged(draft);
		}
	}
});

function resizeInput() {
	input.style.height = "auto";
	input.style.height = `${input.scrollHeight}px`;
	// The box scrolls only once it reaches its maximum height, so a short message shows no scrollbar.
	input.classList.toggle("full", input.scrollHeight > input.clientHeight);
	paintMentions();
}
window.addEventListener("resize", resizeInput);
input.addEventListener("input", () => {
	const { draft } = state.current;
	const changed = Boolean(draft.text) !== Boolean(input.value);
	draft.text = input.value;
	if (changed) {
		if (!state.current.id && !state.current.sending) renderModelMenu();
		renderSessions();
	}
	resizeInput();
	updateAct();
	suggestMentions();
});
input.addEventListener("keydown", (event) => {
	if (!event.isComposing && mentionKey(event)) return event.preventDefault();
	if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
		event.preventDefault();
		$("composer").requestSubmit();
	}
});

// ---- Who a message is for ----

const crowd = () => peopleIn(projectOf(state.current.projectId), state.me?.id);
// Shows the names the text holds while it is written, so a name that reaches someone is told from one that doesn't.
const inputWords = $("input-words");
function paintMentions() {
	const people = crowd();
	const found = people.length ? mentionsIn(input.value, people) : [];
	inputWords.hidden = !found.length;
	if (!found.length) return;
	let at = 0;
	const words = [];
	for (const { start, end } of found) {
		words.push(input.value.slice(at, start), el("span", "mention", input.value.slice(start, end)));
		at = end;
	}
	// A last line without a letter would have no height.
	inputWords.replaceChildren(...words, `${input.value.slice(at)}\u200b`);
	// A scroll bar takes its width from the words.
	inputWords.style.width = `${input.clientWidth}px`;
	inputWords.scrollTop = input.scrollTop;
}
input.addEventListener("scroll", () => { inputWords.scrollTop = input.scrollTop; });

// The names of the people a message is for when the agent doesn't get it.
hooks.audience = () => {
	const { to, tiny } = route(input.value, crowd());
	return tiny ? null : listNames(to.map((person) => person.handle));
};

// The people an @ could mean, in a menu over the composer. The keyboard stays in the text.
const mentions = $("mention-menu");
let mention = null;
// The @ the person closed the menu on.
let declined = null;
function suggestMentions() {
	const people = input.selectionStart === input.selectionEnd && document.activeElement === input ? crowd() : [];
	const typed = people.length ? mentionAt(input.value, input.selectionStart) : null;
	if (typed?.start !== declined) declined = null;
	const found = typed && declined === null ? suggested(typed.query, people) : [];
	if (!found.length) return closeMentions();
	const same = mention?.start === typed.start && mention.query === typed.query;
	mention = { ...typed, found, at: same ? mention.at : 0 };
	mentions.replaceChildren(...found.map((person, index) => {
		const option = el("button", "menu-item");
		option.type = "button";
		option.tabIndex = -1;
		option.id = `mention-${index}`;
		option.setAttribute("role", "option");
		option.append(person === TINY ? el("span", "tiny-mark") : el("span", "person-mark", person.name.slice(0, 1).toUpperCase()), el("span", "cut grow", person.name));
		if (person === TINY || person.invited) option.append(el("span", "menu-state", person === TINY ? "The agent" : "Invited"));
		option.classList.toggle("invited", !!person.invited);
		// Pressing it must not take the keyboard from the text.
		option.addEventListener("pointerdown", (event) => event.preventDefault());
		option.addEventListener("click", () => insertMention(person));
		option.addEventListener("pointermove", () => pointMention(index));
		return option;
	}));
	pointMention(mention.at);
	const box = $("composer").getBoundingClientRect();
	const above = box.top > 240;
	mentions.classList.toggle("above", above);
	Object.assign(mentions.style, { left: `${box.left + 8}px`, top: above ? "auto" : `${box.bottom + 8}px`, bottom: above ? `${innerHeight - box.top + 8}px` : "auto" });
	if (!mentions.matches(":popover-open")) mentions.showPopover();
	input.setAttribute("aria-controls", "mention-menu");
}
function pointMention(index) {
	mention.at = index;
	for (const [i, option] of [...mentions.children].entries()) option.setAttribute("aria-selected", String(i === index));
	mentions.children[index].scrollIntoView({ block: "nearest" });
	input.setAttribute("aria-activedescendant", `mention-${index}`);
}
function closeMentions() {
	mention = null;
	input.removeAttribute("aria-activedescendant");
	input.removeAttribute("aria-controls");
	if (mentions.matches(":popover-open")) mentions.hidePopover();
}
function insertMention(person) {
	const { start } = mention;
	const after = input.value[input.selectionEnd] === " " ? "" : " ";
	closeMentions();
	input.focus({ preventScroll: true });
	input.setSelectionRange(start, input.selectionEnd);
	// Typed like this, the browser's Undo takes it back.
	if (!document.execCommand("insertText", false, `@${person.handle}${after}`)) {
		input.setRangeText(`@${person.handle}${after}`, start, input.selectionEnd, "end");
		input.dispatchEvent(new Event("input"));
	}
}
// Whether the menu took the key.
function mentionKey(event) {
	if (!mention) return false;
	const { found, at, start } = mention;
	if (event.key === "ArrowDown" || event.key === "ArrowUp") pointMention((at + (event.key === "ArrowDown" ? 1 : found.length - 1)) % found.length);
	else if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") insertMention(found[at]);
	else if (event.key === "Escape") {
		declined = start;
		closeMentions();
	} else return false;
	return true;
}
input.addEventListener("blur", closeMentions);
document.addEventListener("selectionchange", () => {
	if (document.activeElement === input && (mention || input.value.includes("@"))) suggestMentions();
});
window.addEventListener("resize", closeMentions);

// Nobody can open a private session, so naming someone there asks to share it first. A thread is shared with its session.
const isPrivate = (session) => !hostOf(session) && !familyRoot(listed(session.id))?.shared;
function agreeToShare(session, people, ok = "Share and send") {
	return confirmAction({
		title: "Only you can see this session",
		text: `Share it with ${projectOf(session.projectId).name} so ${listNames(people.map((person) => person.handle))} can open it${people.every((person) => person.invited) ? " once they join" : ""}? Everyone in the project will be able to read all of it and direct the agent on your plan and connections.`,
		ok, safe: true,
	});
}
// Tiny named them in a private session. They are told as soon as it is shared.
hooks.shareWith = async (session, people, button) => {
	if (!await agreeToShare(session, people, "Share and notify") || !isPrivate(session)) return;
	button.disabled = true;
	try {
		await shareNow(session);
	} catch (error) {
		toast(error.message, "alert");
	} finally {
		button.disabled = false;
	}
};
async function shareNow(session) {
	const root = familyRoot(listed(session.id));
	await api("PATCH", `/sessions/${root.id}`, { shared: true });
	root.shared = true;
	refreshes++;
	renderWorkspace();
}

// The agent takes on something that went to people. It is the same message, so it keeps its place.
hooks.ask = async (session, { text, followupId }, button) => {
	const host = hostOf(session), plan = planFor(session.model);
	if (session.sending || session.stopping) return;
	if (!host && !connected(plan)) return plan ? openPlan(plan.id) : toast("This model is no longer available.", "alert");
	button.disabled = session.sending = true;
	const joins = session.running;
	if (!joins) setRunning(true, "Starting");
	try {
		const answer = await api("POST", `/sessions/${session.id}/messages`, { text, model: session.model, effort: session.effort, timezone, followupId });
		if (!answer.accepted) throw new Error(answer.reason);
	} catch (error) {
		if (!state.me) return;
		button.disabled = false;
		if (!joins && state.current === session) setRunning(false);
		else if (!joins) session.running = false;
		toast(error.message, "alert");
	} finally {
		session.sending = false;
		if (state.current === session) updateAct();
	}
};

function choose({ model: selected, effort }) {
	const { current } = state;
	if (current.sending && !current.id) return;
	const model = selected ?? current.model;
	if (!modelsFor(current).some((option) => option.value === model)) return;
	const choice = { model, effort: chosenEffort(effortsFor(model), effort ?? current.effort).value };
	Object.assign(current, choice);
	if (current.id) {
		Object.assign(listed(current.id), choice);
		current.preferences = (current.preferences ?? Promise.resolve())
			.then(() => api("PATCH", `/sessions/${current.id}`, choice))
			.catch((error) => toast(error.message, "alert"));
	} else {
		if (selected) {
			current.draft.model = selected;
			localStorage.setItem("model", selected);
		}
		localStorage.setItem("effort", choice.effort);
	}
	renderModelMenu();
}
function renderModelMenu() {
	const { current, project } = state;
	const model = sessionModel(current, project, localStorage.getItem("model"));
	if (model !== current.model && !current.id) current.effort = localStorage.getItem("effort");
	current.model = model;
	const models = modelsFor(current);
	const selected = models.find(option => option.value === model);
	const efforts = effortsFor(model);
	const effort = chosenEffort(efforts, current.effort);
	if (effort) current.effort = effort.value;
	renderPlan();
	current.log.classList.toggle("no-forks", !planFor(model)?.forks);
	const host = hostOf();
	const hidden = current.id ? (!selected && !host) || !!archivedBy(listed(current.id)) : !!project?.archived || (!models.length && !hasDraft(current));
	refreshMacRequests();
	refreshToolCards();
	voice.available(!hidden && providers().some(connected));
	if ($("composer").hidden !== hidden) {
		$("composer").hidden = hidden;
		if (!hidden) resizeInput();
	}
	if (hidden || host || !models.length) $("model-menu").hidePopover();
	$("model-button").disabled = !!host || !models.length || (current.sending && !current.id);
	$("model-button").classList.toggle("fixed", !!host);
	$("model-button").title = host ? `${host.name} chooses the model of this session` : "";
	$("model-button").classList.toggle("long-model", selected?.label.length > 8);
	$("model-label").textContent = selected?.label ?? (host ? model : "Unavailable");
	$("effort-label").textContent = effort?.value === "medium" ? effort.name : effort?.label ?? "";
	// A draft may need to switch even when just one model remains.
	$("model-choices").hidden = models.length === 1 && !!selected;
	$("model-options").replaceChildren(
		...models.map((option) => {
			const item = el("button", "menu-item");
			item.type = "button";
			item.setAttribute("role", "radio");
			item.setAttribute("aria-checked", String(option.value === model));
			const text = el("span", "option-text");
			text.append(el("span", "", option.label), el("small", "", option.hint));
			item.append(text, el("span", "option-check"));
			item.addEventListener("click", () => choose({ model: option.value }));
			return item;
		}),
	);
	const level = efforts.indexOf(effort);
	$("effort-choices").hidden = !effort;
	$("effort-options").replaceChildren(
		...efforts.map((option, index) => {
			const item = el("button", index < level ? "lit" : "");
			item.type = "button";
			item.setAttribute("role", "radio");
			item.setAttribute("aria-checked", String(option === effort));
			item.setAttribute("aria-label", option.name);
			const box = el("span", "step-box");
			const step = el("span", "step");
			step.style.setProperty("--level", String(index + 1));
			box.append(step);
			item.append(box, el("span", "", option.label));
			item.addEventListener("click", () => choose({ effort: option.value }));
			return item;
		}),
	);
	$("effort-hint").textContent = effort?.hint ?? "Choose an available model to continue.";
}
anchorPopover($("model-menu"), $("model-button"));
$("model-menu").addEventListener("toggle", (event) => {
	if (event.newState === "closed" && matchMedia("(hover: hover)").matches) input.focus();
});

$("retry").addEventListener("click", () => $("composer").requestSubmit());
$("composer").addEventListener("submit", async (event) => {
	event.preventDefault();
	const text = input.value;
	const { current } = state;
	if (!readyToSend(current.draft) || !current.ready || current.stopping || current.sending || $("composer").hidden) return;
	const { images } = current.draft;
	const plan = planFor(current.model);
	const host = hostOf();
	// What is for people alone needs no plan and starts nothing.
	const { to, tiny } = route(text, crowd());
	if (tiny && !plan && !host) return toast("This model is no longer available. Choose another model to send this draft.", "alert");
	if (tiny && images?.length && !plan?.images) return toast("Choose a model that accepts images or remove the pictures.", "alert");
	if (tiny && !host && !connected(plan)) return openPlan(plan.id);
	if (tiny && !host && missingGithub()) {
		toast(`Connect GitHub so the agent gets ${state.project.repo}`, "alert");
		return nudgeReady();
	}
	const sharing = to.length > 0 && isPrivate(current);
	if (sharing && (!await agreeToShare(current, to) || state.current !== current || current.sending)) return;
	const followupId = current.running || !tiny ? crypto.randomUUID() : undefined;
	const { projectId, model, effort, connections } = current;
	const branch = !current.started && current.setup?.repo ? current.setup.branch : undefined;
	current.sending = true;
	current.sendingImages = images?.length;
	current.checkoutError = null;
	renderProjectHeader();
	renderSessionMcp();
	renderModelMenu();
	if (!followupId) setRunning(true, branch ? "Preparing workspace" : "Starting");
	// A follow-up leaves the running turn, its status and its clock alone, even if the request fails.
	delete current.draft.images;
	renderImages();
	input.value = "";
	input.dispatchEvent(new Event("input"));
	const sent = { type: tiny ? "harness.user" : "harness.chat", followupId, joins: tiny && !!followupId, text, model, effort, to, previews: images?.map(image => image.preview), ...(host && { by: { id: state.me.id } }) };
	sent.node = showUserMessage(sent);
	if (followupId) {
		current.followups.set(followupId, sent);
		input.focus({ preventScroll: true });
	} else current.sent = sent;
	try {
		if (current.saving && !(await current.saving)) {
			current.saving = null;
			throw new Error("Check the session’s connections before sending again.");
		}
		if (!current.id) {
			const choice = projectId ? { connections: connections.off.length ? enabledServers(connections).map((s) => s.name) : undefined } : connections;
			const session = await api("POST", "/sessions", { projectId, model, effort, branch, ...choice });
			session.model ??= model;
			session.draft = current.draft;
			session.running = tiny;
			state.sessions = state.sessions.filter((other) => other.id !== session.id);
			state.sessions.unshift(session);
			if (blanks.get(projectId) === current) blanks.delete(projectId);
			current.id = session.id;
			current.setup = session.setup;
			current.saved = current.connections = session.setup ? { on: session.setup.connections } : connections;
			remember(current);
			// A slow creation must not navigate away from a project opened in the meantime.
			if (state.current === current) {
				history.replaceState(null, "", pathOf(session.id));
				$("session-menu-button").hidden = false;
				renderProjectHeader();
				void follow(current);
			}
			renderSessions();
		}
		if (sharing) await shareNow(current);
		// A restore on its way must reach the Worker first.
		const row = listed(current.id);
		await Promise.all([row?.filing, familyRoot(row)?.filing]);
		const answer = await api("POST", `/sessions/${current.id}/messages`, {
			text, images, followupId, ...(to.length && { mentions: to.map((person) => person.id) }),
			...(tiny ? { model, effort, branch, timezone } : { chat: true }),
		});
		if (!answer.accepted) throw Object.assign(new Error(answer.reason), { code: answer.code });
		current.started = true;
		const session = listed(current.id);
		// Newer runs no longer push out a run the person writes in.
		if (session) Object.assign(session, { updatedAt: Date.now(), run: false });
		state.sessions.sort((a, b) => b.updatedAt - a.updatedAt);
		renderWorkspace();
	} catch (error) {
		if (!state.me) return;
		// The stream may already have confirmed this message even if its HTTP response was lost.
		if (sent.confirmed) return;
		if (followupId) {
			current.followups.delete(followupId);
			sent.node.remove();
		} else if (current.sent === sent) {
			sent.node.remove();
			current.sent = null;
			if (state.current === current) setRunning(false);
			else {
				current.running = false;
				current.startedAt = 0;
				const row = listed(current.id);
				if (row) row.running = false;
			}
		}
		if (images?.length) current.draft.images = [...images, ...(current.draft.images ?? [])];
		if (text) current.draft.text = current.draft.text ? `${text}\n${current.draft.text}` : text;
		current.draft.start = current.draft.end = text.length;
		if (error.code === "checkout") current.checkoutError = error.message;
		if (state.current === current) {
			renderImages();
			input.value = current.draft.text;
			input.dispatchEvent(new Event("input"));
			if (!current.started) {
				current.started = false;
				showWelcome(true);
			}
		}
		renderSessions();
		const provider = plan?.id;
		if (error.code === `${provider}-missing` && state.current === current && state.me[provider] !== undefined) {
			state.me[provider] = state.me[provider] && { ...state.me[provider], state: "ended" };
			planHooks.changed();
			openPlan(provider);
		} else if (!current.checkoutError || state.current !== current) toast(error.message, "alert");
	} finally {
		current.sending = false;
		current.sendingImages = 0;
		if (state.current === current) {
			renderWorkspace();
			updateAct();
		}
	}
});

$("stop").addEventListener("click", async () => {
	const { current } = state;
	if (!current.running) return;
	current.stopping = true;
	updateAct();
	setStatus("Stopping");
	try {
		if ((await api("POST", `/sessions/${current.id}/stop`)).stopping) return;
	} catch (error) {
		toast(error.message, "alert");
	}
	current.stopping = false;
	if (state.current === current) paintRunning();
});

void start();
