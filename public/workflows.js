// Workflows: the tab with what needs the person, the workflows they have and what those did lately, and one
// workflow's page with its map and runs. A workflow is a schedule with steps, so it is approved, switched on and off,
// shared and deleted through schedules.js. The agent writes the steps, and here the person only reads them.
import { api, loadWorkflows as fetchWorkflows } from "./api.js";
import { state, listed, isTeam, planFor, connected, modelText } from "./state.js";
import { $, el, icon, toast, anchorPopover } from "./ui.js";
import { asksAt, detailsButton, drawMap, lightMap, whoMark } from "./map.js";
import { clock, confirmDelete, dayKey, dayText, infoOf, personMark, proposalCard, putSchedule, scheduleHooks, setOn, setShared, statusOf, whenText, workflowsKnown } from "./schedules.js";
import { openPlan } from "./plans.js";

// What the rest of the page does for workflows; app.js sets it.
export const workflowHooks = { list: () => {}, open: () => {}, title: () => {}, openSession: () => {}, fresh: () => {}, ask: async () => {} };

export const workflowsPath = "/workflows";
export const workflowPath = (id) => `/workflows/${id}`;
export const workflowOf = (id) => state.workflows?.find((workflow) => workflow.id === id);
const settingsOf = (workflow) => workflow.settings ?? workflow.proposal.settings;
const projectOf = (id) => state.projects.find((project) => project.id === id);
const visible = () => state.view === "workflows" || state.view === "workflow";
const waitsForAnswer = (workflow) => workflow.proposal && statusOf(infoOf(workflow)) === "waiting";

// ---- The account's workflows ----

let loading;
export async function loadWorkflows() {
	const request = (loading = fetchWorkflows());
	const workflows = await request;
	if (loading !== request || !Array.isArray(workflows)) return;
	state.workflows = workflows;
	workflowsKnown();
	changed();
}
const refresh = () => loadWorkflows().catch(() => {});
scheduleHooks.loadWorkflows = refresh;
scheduleHooks.workflowsChanged = changed;
scheduleHooks.workflowSaved = (id, saved) => {
	const index = state.workflows?.findIndex((workflow) => workflow.id === id) ?? -1;
	if (index >= 0 && saved) Object.assign(state.workflows[index], saved);
	else if (index >= 0) state.workflows.splice(index, 1);
	changed();
	void refresh();
};
scheduleHooks.openWorkflow = (id) => workflowHooks.open(id);

function changed() {
	const count = needs().length;
	$("workflows-count").hidden = !count;
	$("workflows-count").textContent = String(count);
	$("workflows-count").title = count === 1 ? "1 needs you" : `${count} need you`;
	if (state.view === "workflows") renderList();
	if (state.view === "workflow") renderPage();
}

// What a run's session says about it changes with every step, so the list of sessions tells when to look again.
let seen = "";
export function sessionsChanged() {
	const now = JSON.stringify(state.sessions.filter((session) => session.scheduleId).map(({ id, running, unread }) => [id, running, !!unread]));
	if (now === seen) return;
	if (seen) void refresh();
	else changed();
	seen = now;
}
let ticks = 0;
setInterval(() => {
	if (document.hidden || !state.me || !visible()) return;
	const going = state.workflows?.some(({ runs }) => runs.some((run) => run.state === "running" && !run.waits));
	if (going || ++ticks % 8 === 0) void refresh();
}, 4000);

// ---- What a run says in a list ----

const outOf = (workflow, run) => run.waits ? (asksAt(settingsOf(workflow).steps, run) ? "Waits for an answer" : "Waiting")
	: run.state === "running" ? "Running"
	: run.state === "failed" ? run.reason ?? "Failed"
	: run.state === "stopped" ? run.reason ?? "Stopped"
	: run.state === "skipped" ? run.reason ?? "Skipped"
	: run.out ?? "Done";
function markOf(workflow, run) {
	if (run.waits) return asksAt(settingsOf(workflow).steps, run) ? [el("span", "dot")] : [];
	if (run.state === "running") return [el("span", "morph small")];
	return run.state === "failed" || run.state === "stopped" ? [el("span", "run-mark failed")] : [];
}

// Their own workflows' questions and proposals, and a last run that failed until they looked at it.
function needs() {
	const rows = [];
	for (const workflow of state.workflows ?? []) {
		if (workflow.owner) continue;
		if (waitsForAnswer(workflow)) rows.push({ workflow, at: workflow.proposal.at, proposal: true });
		workflow.runs.forEach((run, i) => {
			if (asksAt(settingsOf(workflow).steps, run)) rows.push({ workflow, run, at: run.at });
			else if (!i && run.state === "failed" && (run.session ? listed(run.session)?.unread : run.at > Date.now() - 86_400_000)) rows.push({ workflow, run, at: run.at });
		});
	}
	return rows.sort((a, b) => b.at - a.at);
}

function needRow({ workflow, run, proposal }) {
	const { name } = settingsOf(workflow);
	const [title, detail, label] = proposal
		? workflow.proposal.remove ? [`Delete “${name}”?`, "The agent asks to delete it", "Look at it"] : workflow.settings ? [`Change “${name}”?`, "The agent wrote new steps", "Look at them"] : [`Start “${name}”?`, "The agent wrote the steps", "Look at them"]
		: run.state === "failed" ? [`${name} stopped halfway`, run.reason ?? "A step failed", "See why"]
		: [run.waits, `${name} · asked ${whenText(run.at)}`, "Answer"];
	const row = el("div", "need"), text = el("div"), button = el("button", "btn btn-secondary", label);
	button.type = "button";
	button.addEventListener("click", () => (run?.session ? workflowHooks.openSession(run.session) : workflowHooks.open(workflow.id, run?.id)));
	text.append(el("strong", "", title), el("small", "", detail));
	row.append(el("span", run?.state === "failed" ? "run-mark failed" : "dot"), text, button);
	return row;
}

function onSwitch(workflow) {
	const { settings } = workflow, toggle = el("button", "sched-switch");
	toggle.type = "button";
	toggle.setAttribute("role", "switch");
	toggle.setAttribute("aria-checked", String(settings.on));
	toggle.setAttribute("aria-label", `Let ${settings.name} start by itself`);
	toggle.append(el("span", "switch"));
	toggle.addEventListener("click", () => setOn(workflow, !workflow.settings.on));
	return toggle;
}
// One that only a person starts has nothing to switch off.
const startsItself = (workflow) => !workflow.settings?.repeat.manual && !workflow.elapsed;

function workflowRow(workflow) {
	const { settings, owner } = workflow, row = el("div", "sched-row"), open = el("button", "sched-open"), text = el("span", "sched-text"), [last] = workflow.runs;
	open.type = "button";
	text.append(el("span", "cut", settings.name), el("small", "cut", [settings.starts.text, projectOf(settings.projectId)?.name, owner?.name ?? (settings.shared && "Shared")].filter(Boolean).join(" · ")));
	open.append(whoMark(settings.starts.who), text, el("small", "cut", !settings.on ? "Off" : last ? outOf(workflow, last) : ""));
	open.addEventListener("click", () => workflowHooks.open(workflow.id));
	const end = owner ? el("span", "sched-switch") : startsItself(workflow) ? onSwitch(workflow) : el("span", "sched-switch");
	if (owner) end.append(personMark(workflow));
	row.append(open, end);
	return row;
}

function lateRow({ workflow, run }) {
	const row = el("button", "late"), text = el("span", "late-text"), out = outOf(workflow, run);
	row.type = "button";
	text.append(el("span", "cut", out), el("small", "cut", run.title ?? ""));
	row.append(el("span", "cal-time", clock(run.at)), ...markOf(workflow, run), text, el("span", "late-flow cut", settingsOf(workflow).name));
	row.addEventListener("click", () => (run.session ? workflowHooks.openSession(run.session) : workflowHooks.open(workflow.id, run.id)));
	return row;
}

// ---- The tab ----

const EXAMPLES = [
	"When someone opens an issue, work out what it is. Fix it if it’s a bug, keep it if it’s an idea, and close it if we already have it.",
	"Every Tuesday at 16:00, write a short changelog of the week, ask me if it’s good, then post it in Slack.",
	"When a release fails on main, find out why and open a pull request with the fix.",
];

let drawn = "";
export function openWorkflows() {
	drawn = "";
	$("workflows").scrollTop = 0;
	renderList();
	void loadWorkflows().catch((error) => toast(error.message, "alert"));
}

function renderList() {
	const { workflows } = state;
	const next = JSON.stringify([workflows, state.projects.map(({ name }) => name), needs().length, dayKey(new Date())]);
	if (next === drawn) return;
	drawn = next;
	const list = $("workflow-list");
	if (!workflows) return list.replaceChildren(el("p", "sessions-empty pending", "Loading workflows…"));
	if (!workflows.length) return list.replaceChildren(...welcome());
	const wait = needs(), ready = workflows.filter(({ settings }) => settings);
	const lately = workflows.flatMap((workflow) => workflow.runs.filter((run) => run.state !== "skipped").map((run) => ({ workflow, run }))).sort((a, b) => b.run.at - a.run.at).slice(0, 12);
	const days = new Map();
	for (const entry of lately) {
		const key = dayKey(new Date(entry.run.at));
		if (!days.has(key)) days.set(key, []);
		days.get(key).push(entry);
	}
	const today = dayKey(new Date());
	list.replaceChildren(
		...(wait.length ? [el("p", "group-label", "Needs you"), ...wait.map(needRow)] : []),
		...(ready.length ? [el("p", "group-label", "Your workflows"), ...ready.map(workflowRow)] : []),
		...(lately.length ? [el("p", "group-label", "Lately")] : []),
		...[...days].flatMap(([key, rows]) => [el("p", "late-day", key === today ? "Today" : dayText(rows[0].run.at)), ...rows.map(lateRow)]),
	);
}

function welcome() {
	const box = el("div", "examples");
	for (const text of EXAMPLES) {
		const button = el("button", "", text);
		button.type = "button";
		button.addEventListener("click", () => workflowHooks.fresh(text));
		box.append(button);
	}
	return [el("p", "sheet-lede", "Work that always goes the same way. Say what should happen and when, and the agent draws it for you to approve. For example:"), box];
}
$("new-workflow").addEventListener("click", () => workflowHooks.fresh("Make a workflow: "));

// ---- One workflow ----

// Its regions, each drawn again only when what it shows is different, so what the person has open or typed stays.
const page = { id: null, run: null, more: [], map: null, drawn: {} };
const regions = { head: el("header", "flow-head"), change: el("div"), pick: el("div", "map-head"), map: el("div"), ask: el("form", "flow-ask"), runs: el("aside", "flow-runs") };
const middle = el("div", "flow-map");
middle.append(regions.change, regions.pick, regions.map, regions.ask);
$("workflow-page").append(regions.head, middle, regions.runs);
const draw = (region, data, build) => {
	const next = JSON.stringify(data);
	if (page.drawn[region] === next) return;
	page.drawn[region] = next;
	regions[region].replaceChildren(...build());
};

export function openWorkflow(id, run = null) {
	const same = page.id === id;
	Object.assign(page, { id, run, more: same ? page.more : [], drawn: {} });
	if (!same) regions.ask.querySelector("textarea")?.replaceWith(askField());
	// One that is under way shows where it is.
	const [last] = workflowOf(id)?.runs ?? [];
	if (!run && last?.state === "running") page.run = last.id;
	$("workflow").scrollTop = 0;
	renderPage();
	void loadWorkflows().then(() => {
		if (page.id !== id || state.view !== "workflow" || workflowOf(id)) return;
		toast("That workflow is gone.", "alert");
		workflowHooks.list();
	}, (error) => toast(error.message, "alert"));
}
export const workflowTitle = (id) => settingsOf(workflowOf(id)).name;

function renderPage() {
	const workflow = workflowOf(page.id);
	$("workflow-page").hidden = !workflow;
	$("workflow-more").hidden = !workflow?.settings || !!workflow.owner;
	if (!workflow) return;
	const { settings, proposal, owner, counts, total } = workflow, shown = settings ?? proposal.settings, project = projectOf(shown.projectId);
	workflowHooks.title(shown.name);
	const runs = [...workflow.runs, ...page.more.filter(({ id }) => !workflow.runs.some((run) => run.id === id))];
	const run = runs.find(({ id }) => id === page.run);
	const waits = waitsForAnswer(workflow);

	draw("head", [shown.name, settings?.on, shown.model, shown.effort, project?.name, settings?.shared, owner, !!settings, workflow.elapsed, runs.some(({ state }) => state === "running")], () => {
		const text = el("div"), nodes = [text];
		text.append(el("h2", "", shown.name), el("p", "", [`Runs as ${owner?.name ?? "you"} with ${modelText(shown)}`, project?.name, settings?.shared && !owner && "Shared"].filter(Boolean).join(" · ")));
		if (!settings || owner) return nodes;
		if (startsItself(workflow)) {
			const on = el("div", "flow-on");
			on.append(settings.on ? "On" : "Off", onSwitch(workflow));
			nodes.push(on);
		}
		const start = el("button", "btn btn-secondary", settings.repeat.event ? "Try it" : "Run now");
		start.type = "button";
		if (settings.repeat.event) start.title = "Runs it on the last one";
		start.addEventListener("click", () => runNow(workflow, start));
		nodes.push(start);
		return nodes;
	});

	// A change waits above the map it would replace, and a new workflow is the card itself.
	draw("change", waits ? proposal : null, () => (waits ? [proposalCard(infoOf(workflow))] : []));
	regions.pick.hidden = regions.map.hidden = !settings;
	regions.ask.hidden = !settings || !!owner;
	regions.runs.hidden = !settings;
	if (!settings) return;

	draw("map", [settings.steps, settings.starts, counts], () => {
		const open = new Set([...regions.map.querySelectorAll(".node.open")].map((box) => box.parentElement.dataset.n));
		page.map = drawMap(settings, { counts });
		for (const cell of page.map.querySelectorAll("[data-n]")) if (open.has(cell.dataset.n)) cell.querySelector(".node")?.click();
		return [page.map];
	});
	draw("pick", [run, workflow.since, total, settings.steps, counts], () => pickHead(workflow, run));
	lightMap(page.map, run && fits(workflow, run) ? run : undefined);
	draw("runs", [runs, page.run, dayKey(new Date())], () => {
		const lines = runs.map((other) => {
			const line = el("button", "run-line"), title = el("span", "run-line-title");
			line.type = "button";
			line.setAttribute("aria-pressed", String(other.id === page.run));
			title.append(...markOf(workflow, other), el("span", "cut", other.title ?? whenText(other.at)));
			line.append(title, el("small", "cut", other.title ? `${whenText(other.at)} · ${outOf(workflow, other)}` : outOf(workflow, other)));
			line.addEventListener("click", () => pick(other.id === page.run ? null : other.id));
			return line;
		});
		if (runs.length >= 20 && (page.more.length || workflow.runs.length === 20) && !page.end) {
			const more = el("button", "run-row more");
			more.type = "button";
			more.append(icon("plus", "icon-sm"), el("span", "", "Earlier runs"));
			more.addEventListener("click", () => earlier(workflow, runs.at(-1).at));
			lines.push(more);
		}
		return [el("p", "group-label", "Runs"), ...(lines.length ? lines : [el("p", "sessions-empty", "No runs yet.")])];
	});
}

// A run from before the steps changed went another way than this map shows.
const fits = (workflow, run) => (run.startedAt ?? run.at) >= workflow.since;

function pick(run) {
	page.run = run;
	renderPage();
}

function pickHead(workflow, run) {
	const text = el("p");
	if (!run) {
		const { total, counts } = workflow;
		text.append(!total ? "It hasn’t run in the last 30 days." : `${total === 1 ? "1 run" : `${total} runs`} in the last 30 days.${Object.keys(counts).length ? " The numbers say how many went each way." : ""}`);
		return [text, detailsButton(page.map)];
	}
	text.append(el("strong", "", run.title ?? whenText(run.at)), el("span", "", run.waits && asksAt(workflow.settings.steps, run) ? run.waits : outOf(workflow, run)), ...(fits(workflow, run) ? [] : [el("span", "", "The steps were different then.")]));
	const close = el("button", "icon-btn"), open = el("button", "btn btn-ghost", run.waits && asksAt(workflow.settings.steps, run) ? "Answer" : "Open run");
	close.type = open.type = "button";
	close.setAttribute("aria-label", "Show all runs");
	close.append(icon("x", "icon-sm"));
	close.addEventListener("click", () => pick(null));
	open.addEventListener("click", () => workflowHooks.openSession(run.session));
	return [text, ...(run.session ? [open] : []), close];
}

async function earlier(workflow, before) {
	try {
		const runs = await api("GET", `/schedules/${workflow.id}/runs?${new URLSearchParams({ before, ...(workflow.owner && { shared: 1 }) })}`);
		if (page.id !== workflow.id) return;
		page.more.push(...runs);
		page.end = runs.length < 30;
		renderPage();
	} catch (error) {
		toast(error.message, "alert");
	}
}

async function runNow(workflow, button) {
	const plan = planFor(workflow.settings.model);
	if (!plan) return toast("Its model is no longer available. Ask the agent to change it.", "alert");
	if (!connected(plan)) return openPlan(plan.id);
	button.disabled = true;
	try {
		await api("POST", `/schedules/${workflow.id}/run`);
		await loadWorkflows();
		scheduleHooks.refreshSessions();
		if (page.id === workflow.id) pick(workflowOf(workflow.id)?.runs[0]?.id ?? null);
	} catch (error) {
		toast(error.message, "alert");
	}
	button.disabled = false;
}

// Changing a workflow is telling the agent, in a session of its own.
function askField() {
	const field = el("textarea");
	field.rows = 1;
	field.maxLength = 4000;
	field.placeholder = "Tell the agent what to change";
	field.setAttribute("aria-label", "Tell the agent what to change");
	field.addEventListener("keydown", (event) => {
		if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
		event.preventDefault();
		regions.ask.requestSubmit();
	});
	return field;
}
{
	const send = el("button");
	send.setAttribute("aria-label", "Send");
	send.append(icon("arrow-up"));
	regions.ask.append(askField(), send);
	regions.ask.addEventListener("submit", async (event) => {
		event.preventDefault();
		const field = regions.ask.querySelector("textarea"), text = field.value.trim(), workflow = workflowOf(page.id);
		if (!text || !workflow?.settings || send.disabled) return;
		send.disabled = true;
		try {
			await workflowHooks.ask(workflow.settings, `Change the workflow “${workflow.settings.name}”: ${text}`);
			field.value = "";
		} catch (error) {
			toast(error.message, "alert");
		}
		send.disabled = false;
	});
}

anchorPopover($("workflow-menu"), $("workflow-more"), "end");
$("workflow-menu").addEventListener("beforetoggle", (event) => {
	if (event.newState === "open") paintShare();
});
function paintShare() {
	const { settings } = workflowOf(page.id), project = projectOf(settings.projectId), share = $("workflow-share");
	share.hidden = !isTeam(project);
	share.querySelector(".cut").textContent = `Share with ${project?.name}`;
	share.setAttribute("aria-checked", String(!!settings.shared));
}
$("workflow-share").addEventListener("click", async () => {
	const workflow = workflowOf(page.id);
	void setShared(workflow);
	paintShare();
});
$("workflow-delete").addEventListener("click", async () => {
	const workflow = workflowOf(page.id);
	$("workflow-menu").hidePopover();
	if (!workflow || !await confirmDelete(true)) return;
	try {
		await api("DELETE", `/schedules/${workflow.id}`);
	} catch (error) {
		return toast(error.message, "alert");
	}
	workflowHooks.list();
	putSchedule(workflow.id, null);
	scheduleHooks.refreshSessions();
	toast("Workflow deleted");
});
