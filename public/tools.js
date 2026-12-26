// What every machine of a project has installed. The agent proposes a tool in the conversation, where the person reads
// its script and adds it. The project's settings list what was added, how it went, and the way to take it out again.
import { api } from "./api.js";
import { state, canManage, hostOf, listed } from "./state.js";
import { $, el, icon, confirmAction } from "./ui.js";
import { colorCode } from "./code.js";

const projectOf = (id) => state.projects.find((project) => project.id === id);
const labelOf = ({ name, version }) => `${name} ${version}`;
export const toolNames = (project) => project?.tools?.map(labelOf).join(", ") || "None yet";

function scriptBlock({ script, check, name }) {
	const block = el("pre", "tool-script");
	block.tabIndex = 0;
	block.setAttribute("role", "group");
	block.setAttribute("aria-label", `Install script for ${name}`);
	colorCode(block, script, "sh");
	const proof = el("p", "tool-check", "Checked with ");
	proof.append(el("code", "", check));
	return [block, proof];
}

// ---- The project's list ----

const dialog = $("tools");
const list = $("tools-list");
const POLL_MS = 5000;
const STATES = { ready: "Ready", preparing: "Preparing", failed: "Couldn’t install" };
let project, loading, timer;

export function openTools(from) {
	project = from;
	$("tools-title").textContent = `${project.name} · tools`;
	$("tools-error").textContent = "";
	list.replaceChildren(el("p", "sheet-lede pending", "Loading tools…"));
	dialog.showModal();
	list.parentElement.scrollTop = 0;
	void load();
}
dialog.addEventListener("close", () => clearTimeout(timer));

async function load() {
	clearTimeout(timer);
	const { id } = project;
	const request = (loading = api("GET", `/projects/${encodeURIComponent(id)}/tools`));
	try {
		const { tools } = await request;
		if (dialog.open && loading === request) show(tools);
	} catch (error) {
		if (!dialog.open || loading !== request) return;
		// A check that fails while the list is up tries again without taking the list away.
		if (list.querySelector(".tool-row")) return wait();
		const retry = el("button", "btn btn-secondary", "Try again");
		retry.onclick = () => openTools(project);
		$("tools-error").textContent = error.message;
		list.replaceChildren(retry);
	}
}

const wait = () => { timer = setTimeout(load, POLL_MS); };

function show(tools) {
	project.tools = tools.map(({ name, version }) => ({ name, version }));
	hooks.changed();
	if (tools.some((tool) => tool.state === "preparing")) wait();
	// A machine that gets ready changes one word, never a script someone is reading.
	const rows = [...list.querySelectorAll(".tool-row")];
	if (rows.length && rows.map((row) => row.dataset.tool).join() === tools.map((tool) => tool.id).join()) {
		return rows.forEach((row, i) => paintState(row, tools[i]));
	}
	const fixed = project.archived || !canManage(project);
	list.replaceChildren(...tools.map((tool) => {
		const row = el("div", "tool-row");
		row.dataset.tool = tool.id;
		const more = el("details");
		const summary = el("summary");
		summary.append(icon("chevron-right", "icon-sm"), el("span", "tool-name", labelOf(tool)), el("span", "tool-state"));
		more.append(summary, el("p", "tool-problem"), ...scriptBlock(tool));
		row.append(more);
		if (!fixed) {
			const remove = el("button", "icon-btn");
			remove.append(icon("trash"));
			remove.title = "Remove tool";
			remove.setAttribute("aria-label", `Remove ${labelOf(tool)}`);
			remove.onclick = () => confirmRemove(tool, remove);
			row.append(remove);
		}
		paintState(row, tool);
		return row;
	}));
	if (!tools.length) list.append(el("p", "sheet-lede", "No tools yet."));
	const how = project.archived ? "Restore this project to change its tools." : fixed ? "An admin can add and remove tools." : "To add one, ask the agent in a session, such as “This project needs Bun”. You approve it there.";
	list.append(el("p", "sheet-lede tools-how", how));
}

function paintState(row, { state: now, error }) {
	const word = row.querySelector(".tool-state");
	if (word.textContent !== STATES[now]) word.textContent = STATES[now] ?? "";
	row.classList.toggle("failed", now === "failed");
	row.querySelector(".tool-problem").textContent = now === "failed" ? `New sessions start without it. Ask the agent to fix it.\n${error ?? ""}`.trim() : "";
}

async function confirmRemove(tool, button) {
	const from = project;
	const ok = await confirmAction({
		title: `Remove ${tool.name}?`,
		text: `New sessions in ${from.name} will start without ${labelOf(tool)}. Existing sessions keep it.`,
		ok: "Remove tool",
	});
	if (!ok || !button.isConnected) return;
	button.disabled = true;
	clearTimeout(timer);
	$("tools-error").textContent = "";
	try {
		// A list still on its way was read before the removal.
		const request = (loading = api("DELETE", `/projects/${encodeURIComponent(from.id)}/tools/${encodeURIComponent(tool.id)}`));
		const { tools } = await request;
		if (dialog.open && project === from) show(tools);
	} catch (error) {
		if (!button.isConnected) return;
		$("tools-error").textContent = error.message;
		button.disabled = false;
	}
}

// ---- The card in a conversation ----

export const hooks = { changed() {} };

export function toolCard(session, event) {
	const cards = (session.toolCards ??= new Map());
	if (typeof event.request !== "string" || typeof event.script !== "string" || cards.has(event.request)) return;
	const card = el("div", "proposal tool-request");
	const foot = el("div", "proposal-foot");
	foot.setAttribute("aria-live", "polite");
	const error = el("p", "field-error");
	error.setAttribute("role", "alert");
	card.append(
		el("p", "proposal-kind", event.replaces ? "Tool update proposed" : "Tool proposed"),
		el("p", "proposal-name", labelOf(event)),
		el("p", "proposal-when", `${event.replaces ? `Replaces ${event.replaces} in` : "Installed in"} every new session in ${event.projectName}. It worked on a clean machine.`),
		...scriptBlock(event),
		foot, error,
	);
	const info = { ...event, session, foot, error };
	cards.set(event.request, info);
	paint(info);
	return card;
}

// Who may answer changes with roles, moves and archiving, also while the card is on screen.
export function refreshToolCards() {
	state.current.toolCards?.forEach(paint);
}

function statusOf({ session, projectId, projectName, action, stale }) {
	if (action === "add") return "added";
	if (action === "dismiss") return "Dismissed";
	if (action === "replaced") return "Replaced by a newer proposal";
	const host = hostOf(session);
	if (host) return `${host.name} can answer this`;
	const target = projectOf(projectId), row = listed(session.id);
	if (stale || !target || target.archived || target.name !== projectName || row?.projectId !== projectId || row.deleteAt) return stale || "No longer available";
	return canManage(target) ? "waiting" : "A project admin can add this";
}

function paint(info) {
	const status = statusOf(info), { foot } = info;
	if (info.status === status) return;
	info.status = status;
	info.error.textContent = "";
	if (status === "waiting") {
		const add = el("button", "btn btn-primary", info.replaces ? "Update project" : "Add to project");
		const dismiss = el("button", "btn btn-ghost", "Dismiss");
		add.onclick = () => answer(info, "add");
		dismiss.onclick = () => answer(info, "dismiss");
		foot.replaceChildren(add, dismiss);
	} else if (status === "added") foot.replaceChildren(el("span", "badge badge-ok", `${info.replaces ? "Updated in" : "Added to"} ${info.projectName}`));
	else foot.textContent = status;
}

async function answer(info, action) {
	const { session, request, foot } = info;
	if (foot.ariaBusy === "true") return;
	foot.ariaBusy = "true";
	info.error.textContent = "";
	for (const button of foot.children) button.disabled = true;
	try {
		settleTool(session, await api("POST", `/sessions/${session.id}/tool`, { request, action }), true);
	} catch (error) {
		if (info.action) return;
		if (error.status === 409) {
			info.stale = error.message;
			paint(info);
		} else info.error.textContent = error.message;
	} finally {
		foot.ariaBusy = "false";
		for (const button of foot.querySelectorAll("button")) button.disabled = false;
	}
}

// The answer and the stream may race, and replaying an old answer must not bring a removed tool back to the list.
export function settleTool(session, { request, action }, live) {
	const info = session.toolCards?.get(request);
	if (!info || info.action || !["add", "dismiss", "replaced"].includes(action)) return;
	info.action = action;
	const target = projectOf(info.projectId);
	if (live && action === "add" && target) {
		const { name, version } = info;
		const tools = target.tools ?? [], at = tools.findIndex((tool) => tool.name.toLowerCase() === name.toLowerCase());
		target.tools = at < 0 ? [...tools, { name, version }] : tools.with(at, { name, version });
		hooks.changed();
	}
	paint(info);
}
