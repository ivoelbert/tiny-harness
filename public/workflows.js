// Workflows: the tab with what needs the person, the workflows they have and what those did lately, and one
// workflow's page with its map and runs. A workflow is a schedule with steps, so it is approved, switched on and off,
// shared and deleted through schedules.js. The agent writes the steps, and here the person only reads them.
import { api, loadWorkflows as fetchWorkflows } from "./api.js";
import { state, listed, isTeam, planFor, connected, modelText } from "./state.js";
import { $, el, icon, toast, anchorPopover } from "./ui.js";
import { asksAt, detailsButton, drawMap, lightMap, whoMark } from "./map.js";
import { clock, confirmDelete, dayKey, dayText, infoOf, personMark, proposalCard, putSchedule, scheduleHooks, setOn, setShared, statusOf, whenText, workflowsKnown } from "./schedules.js";
import { openPlan } from "./plans.js";
import { workflowStory } from "./story.js";

// What the rest of the page does for workflows; app.js sets it.
export const workflowHooks = { list: () => {}, open: () => {}, title: () => {}, openSession: () => {}, recent: () => null, begin: () => false, ask: async () => false };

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

// Their own workflows' questions and proposals, one that can't hear what it waits for, and a last run that failed until
// they looked at it.
function needs() {
	const rows = [];
	for (const workflow of state.workflows ?? []) {
		if (workflow.owner) continue;
		if (waitsForAnswer(workflow)) rows.push({ workflow, at: workflow.proposal.at, proposal: true });
		if (workflow.trouble && workflow.settings.on) rows.push({ workflow, at: Date.now(), trouble: workflow.trouble });
		workflow.runs.forEach((run, i) => {
			if (asksAt(settingsOf(workflow).steps, run)) rows.push({ workflow, run, at: run.at });
			else if (!i && run.state === "failed" && (run.session ? listed(run.session)?.unread : run.at > Date.now() - 86_400_000)) rows.push({ workflow, run, at: run.at });
		});
	}
	return rows.sort((a, b) => b.at - a.at);
}

function needRow({ workflow, run, proposal, trouble }) {
	const { name } = settingsOf(workflow);
	const [title, detail, label] = trouble ? [`${name} can’t hear what it waits for`, trouble, "Look at it"] : proposal
		? workflow.proposal.remove ? [`Delete “${name}”?`, "The agent asks to delete it", "Look at it"] : workflow.settings ? [`Change “${name}”?`, "The agent wrote new steps", "Look at them"] : [`Start “${name}”?`, "The agent wrote the steps", "Look at them"]
		: run.state === "failed" ? [`${name} stopped halfway`, run.reason ?? "A step failed", "See why"]
		: [run.waits, `${name} · asked ${whenText(run.at)}`, "Answer"];
	const row = el("div", "need"), text = el("div"), button = el("button", "btn btn-secondary", label);
	button.type = "button";
	button.addEventListener("click", () => (run?.session ? workflowHooks.openSession(run.session) : workflowHooks.open(workflow.id, run?.id)));
	text.append(el("strong", "", title), el("small", "", detail));
	row.append(el("span", trouble || run?.state === "failed" ? "run-mark failed" : "dot"), text, button);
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
	// Someone who has none sees what one is.
	$("workflows").classList.toggle("none", workflows?.length === 0);
	paintMaker();
	if (workflows?.length === 0) {
		// It plays on while something else on the page changes.
		if (!list.querySelector(".story")) list.replaceChildren(workflowStory(maker));
		return;
	}
	if (maker.parentElement !== $("workflow-maker")) {
		$("workflow-maker").append(maker);
		maker.hidden = true;
	}
	if (!workflows) return list.replaceChildren(el("p", "sessions-empty pending", "Loading workflows…"));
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

// ---- A new one ----

// The person says what should happen, and the agent draws it in a session of its own. Someone without a workflow has
// this under the example, and otherwise New workflow opens it over the list.
const maker = el("form", "flow-make");
const words = el("textarea"), into = el("button", "chip"), shut = el("button", "icon-btn"), go = el("button", "act");
const projects = el("div", "menu flow-projects"), choices = el("div");
// The project they chose here, or undefined while it is the one they were in last.
let chosen;
const target = () => (chosen === undefined || (chosen && !projectOf(chosen)) ? workflowHooks.recent() : chosen);
{
	words.rows = 2;
	words.maxLength = 4000;
	words.placeholder = "What should happen, and when?";
	words.setAttribute("aria-label", words.placeholder);
	into.type = shut.type = "button";
	into.setAttribute("aria-haspopup", "menu");
	projects.popover = "auto";
	choices.setAttribute("role", "radiogroup");
	choices.setAttribute("aria-label", "Project");
	projects.append(el("p", "menu-label", "Where it works"), choices);
	into.popoverTargetElement = projects;
	shut.append(icon("x"));
	shut.setAttribute("aria-label", "Close");
	go.append(icon("arrow-up"));
	go.setAttribute("aria-label", "Send");
	go.disabled = true;
	const row = el("div", "composer-row");
	row.append(into, el("span", "grow"), shut, go);
	maker.append(words, row, projects);
	maker.hidden = true;
}
$("workflow-maker").append(maker);
anchorPopover(projects, into);
projects.addEventListener("beforetoggle", (event) => {
	if (event.newState !== "open") return;
	const options = [...state.projects.filter((project) => !project.archived).map((project) => [project.id, project.name]), [null, "No project"]];
	choices.replaceChildren(...options.map(([id, name]) => {
		const item = el("button", "menu-item");
		item.type = "button";
		item.setAttribute("role", "radio");
		item.setAttribute("aria-checked", String(id === target()));
		item.append(el("span", "cut grow", name), el("span", "option-check"));
		item.addEventListener("click", () => {
			chosen = id;
			projects.hidePopover();
			paintMaker();
			words.focus();
		});
		return item;
	}));
});
function paintMaker() {
	const name = projectOf(target())?.name ?? "No project";
	into.replaceChildren(icon("folder"), el("span", "cut", name), icon("chevron-down", "icon-sm"));
	into.setAttribute("aria-label", `Project: ${name}`);
	into.hidden = !state.projects.some((project) => !project.archived);
	shut.hidden = state.workflows?.length === 0;
}
function shutMaker() {
	if (state.workflows?.length === 0) return;
	maker.hidden = true;
	$("new-workflow").focus();
}
$("new-workflow").addEventListener("click", () => {
	maker.hidden = false;
	paintMaker();
	words.focus();
});
shut.addEventListener("click", shutMaker);
words.addEventListener("input", () => { go.disabled = !words.value.trim(); });
words.addEventListener("keydown", (event) => {
	if (event.isComposing) return;
	if (event.key === "Escape") shutMaker();
	if (event.key !== "Enter" || event.shiftKey) return;
	event.preventDefault();
	maker.requestSubmit();
});
maker.addEventListener("submit", (event) => {
	event.preventDefault();
	const text = words.value.trim();
	if (!text || !workflowHooks.begin(target(), `Make a workflow: ${text}`)) return;
	words.value = "";
	go.disabled = true;
	maker.hidden = state.workflows?.length !== 0;
	chosen = undefined;
});

// ---- One workflow ----

// Its regions, each drawn again only when what it shows is different, so what the person has open or typed stays.
const page = { id: null, run: null, more: [], map: null, drawn: {}, side: null, item: null };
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
	Object.assign(page, { id, run, more: same ? page.more : [], drawn: {}, ...(!same && { side: null, item: null }) });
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
	const { arrived, trouble } = workflow;
	// Until they choose: before the first run, and when there is a problem, what arrived says more.
	const side = arrived && (page.side ?? (trouble || !runs.length ? "arrived" : "runs"));
	draw("runs", [runs, page.run, dayKey(new Date()), arrived, trouble, side, page.item], () => {
		const head = arrived ? sideHead(side, trouble) : el("p", "group-label", "Runs");
		if (side === "arrived") return [head, ...arrivedList(workflow)];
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
		return [head, ...(lines.length ? lines : [el("p", "sessions-empty", "No runs yet.")])];
	});
}

// A workflow that waits for a service shows its runs, or everything the service sent it and why some started none.
function sideHead(shown, trouble) {
	const head = el("div", "segmented flow-side");
	head.setAttribute("role", "radiogroup");
	head.setAttribute("aria-label", "Show");
	for (const [side, label] of [["runs", "Runs"], ["arrived", "Arrived"]]) {
		const button = el("button", "", label);
		button.type = "button";
		button.setAttribute("role", "radio");
		button.setAttribute("aria-checked", String(shown === side));
		if (side === "arrived" && trouble) button.append(el("span", "run-mark failed"));
		button.addEventListener("click", () => {
			page.side = side;
			renderPage();
			regions.runs.querySelector('[aria-checked="true"]')?.focus();
		});
		head.append(button);
	}
	return head;
}

function arrivedList(workflow) {
	const { arrived, trouble, settings } = workflow, { repeat } = settings, nodes = [];
	if (trouble) {
		const line = el("p", "flow-trouble");
		line.append(el("span", "run-mark failed"), el("span", "", trouble));
		nodes.push(line);
	}
	if (repeat.event === "webhook") {
		const box = el("div", "flow-address");
		box.append(el("p", "", `${repeat.from} sends events to an address of this workflow.`), copyChip(workflow, "Copy address", "url"), ...(repeat.secret ? [] : [copyChip(workflow, "Copy secret", "secret")]));
		nodes.push(box);
	}
	for (const { id, at, title, run, reason } of arrived) {
		const line = el("button", "run-line"), open = page.item?.id === id;
		line.type = "button";
		line.append(el("span", "cut run-line-title", title ?? whenText(at)), el("small", open ? "" : "cut", [title && whenText(at), run ? "Started a run" : reason ?? "Waits to start"].filter(Boolean).join(" · ")));
		line.setAttribute(run ? "aria-pressed" : "aria-expanded", String(run ? run === page.run : open));
		line.addEventListener("click", () => (run ? pick(run === page.run ? null : run) : showItem(workflow, open ? null : id)));
		nodes.push(line);
		if (open && page.item.payload) nodes.push(el("pre", "flow-payload", page.item.payload));
	}
	if (!arrived.length) nodes.push(el("p", "sessions-empty", "Nothing has arrived yet."));
	return nodes;
}

// What one of them said. A refused one has nothing to show but its reason.
async function showItem(workflow, id) {
	page.item = id && { id };
	renderPage();
	if (!id) return;
	const { payload } = await api("GET", `/schedules/${workflow.id}/arrived?item=${id}`).catch(() => ({}));
	if (page.item?.id !== id || !payload) return;
	page.item = { id, payload };
	renderPage();
}

function copyChip(workflow, label, field) {
	const chip = el("button", "chip");
	chip.type = "button";
	chip.append(icon("copy", "icon-sm"), label);
	chip.addEventListener("click", async () => {
		try {
			const webhook = await api("GET", `/schedules/${workflow.id}/webhook`);
			await navigator.clipboard.writeText(webhook[field]);
			toast(field === "url" ? "Address copied" : "Secret copied");
		} catch (error) {
			toast(error.message, "alert");
		}
	});
	return chip;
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
			if (await workflowHooks.ask(workflow.settings, `Change the workflow “${workflow.settings.name}”: ${text}`)) field.value = "";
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
