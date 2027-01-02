import { api } from "./api.js";
import { state, listed, hostOf, canManage, archivedBy, workOf, familyWork, sessionListing, modelText, planFor } from "./state.js";
import { $, el, icon, toast, titleText, fillModels, onPlainClick, anchorPopover } from "./ui.js";
import { emblemOf, drawEmblem, moreEmblems } from "./emblem.js";
import { drawIcon, drawProject, iconUrl, makeIcon } from "./icon.js";
import { projectArtifacts } from "./artifacts.js";
import { enabledServers, openConnections, startOAuth, titleOf } from "./connections.js";
import { openChannels } from "./channels.js";
import { openSecrets } from "./secrets.js";
import { openPeople } from "./people.js";
import { openTools, toolNames, hooks as toolHooks } from "./tools.js";
import { runDetail, nextRun } from "./schedules.js";

export const projectHooks = {};
const onMac = /^mac/i.test(navigator.platform);
const unfiled = { id: null, name: "No project" };
export const projectOf = (id) => state.projects.find((project) => project.id === id) ?? null;

// The projects the person worked in, the last one first. What a schedule or a coworker started says nothing of that.
export const usedProjects = () => [...new Set([state.current.projectId, ...state.sessions.filter((session) => !session.owner && !session.run).map((session) => session.projectId)])]
	.map(projectOf).filter((project) => project && !project.archived);

// The session whose agent started the open one, when the open one is a thread.
const above = () => listed(listed(state.current.id)?.parentId);
// The workflow whose run is open.
const flow = () => state.workflows?.find(({ id }) => id === listed(state.current.id)?.scheduleId);

// A run on a schedule has its workflow's name, which needn't stand there twice.
function runParent(workflow) {
	const { name } = workflow.settings ?? workflow.proposal.settings;
	return name === listed(state.current.id)?.title ? "Workflow" : name;
}

export function renderProjectHeader() {
	const { project, current } = state;
	// A thread is read under its session, a run under its workflow, and a session under its project.
	const session = above(), page = onPage(), workflow = flow();
	$("parent").hidden = !project && !session && !workflow;
	$("parent").textContent = session ? titleText(session.title) : workflow ? runParent(workflow) : page ? "Projects" : project?.name ?? "";
	if (!current.id) $("title").textContent = page ? project.name : titleText();
	$("choose-project").hidden = !!current.id || current.sending || !!project?.archived;
	$("choose-project").title = `The project this session starts in (${onMac ? "⌘P" : "Ctrl+P"})`;
	$("choose-project").replaceChildren(icon("folder"), project ? "Change project" : "Choose project", icon("chevron-down", "icon-sm"));
	$("poster").textContent = project?.name ?? "what should we work on?";
	$("welcome").classList.toggle("project-page", !!project && !current.id);
	const start = $("starting-point");
	const { repo, branch } = current.setup ?? {};
	start.hidden = !repo;
	start.disabled = !!project?.archived;
	if (repo) {
		start.title = `Starting point: ${repo} · ${branch}`;
		start.replaceChildren(icon("github"), el("span", "cut", repo), icon("branch"), el("span", "cut branch", branch), icon("chevron-down", "icon-sm"));
	}
	$("checkout-error").hidden = !current.checkoutError;
	$("checkout-error").firstElementChild.textContent = current.checkoutError ?? "";
	$("change-branch").hidden = !repo;
}

function row(label, detail, action, mark) {
	const button = el("button", "menu-item");
	if (mark) button.append(icon(mark));
	button.append(el("span", "cut grow", label));
	if (detail) button.append(el("small", "cut", detail));
	button.title = label;
	button.addEventListener("click", action);
	return button;
}

// ---- The directory of projects ----

// The directory takes the open session's place, as the calendar does. A project's page is a new session in it, so what
// someone writes there is already in the right place.
export const showProjects = (project = null) => project ? projectHooks.fresh(project.id) : projectHooks.show();
export const onPage = () => !!state.project && !state.current.id && !state.current.sending;

// Whose sessions a project lists, as the sidebar does. An archived project still shows its own.
function sessionsOf(project) {
	const { groups: [group], threads } = sessionListing(state.sessions.filter((s) => s.projectId === project.id && !archivedBy(s)), [{ ...project, archived: false }], null);
	return { rows: group?.rows ?? [], older: group?.older ?? [], threads };
}

function projectLink(project, size) {
	const link = el("a", "project-link");
	link.href = `/projects/${project.id}`;
	const text = el("span", "project-names");
	text.append(el("strong", "cut", project.name));
	const about = [project.owner && `${project.owner.name}’s`, project.repo].filter(Boolean).join(" · ");
	if (about) text.append(el("small", "cut", about));
	link.append(drawProject(project, size), text);
	onPlainClick(link, () => showProjects(project));
	return link;
}

// Who is in a project, the person reading first. A project of one says nothing.
function peopleMarks({ owner, members = [] }, room = 4) {
	const others = [owner, ...members].filter((person) => person && person.id !== state.me.id);
	const marks = el("span", "people-marks");
	const mark = (text, name, mine) => {
		const node = el("span", `person-mark${mine ? " mine" : ""}`, text);
		node.title = name;
		marks.append(node);
	};
	const initial = (name) => name.slice(0, 1).toUpperCase();
	mark(initial(state.me.profile?.name ?? "Owner"), "You", true);
	const shown = others.length > room - 1 ? others.slice(0, room - 2) : others;
	for (const { name } of shown) mark(initial(name), name);
	if (shown.length < others.length) mark(`+${others.length - shown.length}`, others.slice(shown.length).map(({ name }) => name).join(", "));
	return marks;
}

const CARD_ROWS = 3;
// A project with sessions is a card with the few most worth a look: what works or waits to be read, then the newest.
// They stand in the order they started, as everywhere, so none trades places with another.
function projectCard(project, { rows, older, threads }) {
	const all = [...rows, ...older];
	const work = (row) => familyWork([row, ...threads.get(row.id) ?? []]);
	const picked = new Set([...all.filter(work), ...all.filter((row) => !work(row))].slice(0, CARD_ROWS));
	const card = el("section", "project-card");
	const link = projectLink(project, "medium");
	if (project.owner || project.members?.length) link.append(peopleMarks(project));
	const list = el("div", "session-rows");
	list.append(...all.filter((row) => picked.has(row)).map((row) => projectHooks.line(row, threads.get(row.id))));
	card.setAttribute("aria-label", project.name);
	card.append(link, startIn(project), list);
	return card;
}
function projectRow(project) {
	const row = el("div", "project-row");
	row.append(projectLink(project, "small"));
	if (!project.archived) row.append(startIn(project));
	return row;
}
function startIn(project) {
	const button = el("button", "icon-btn");
	button.type = "button";
	button.append(icon("compose"));
	button.setAttribute("aria-label", button.title = `New session in ${project.name}`);
	button.onclick = () => projectHooks.fresh(project.id);
	return button;
}

function renderDirectory() {
	const listed = new Map(state.projects.map((project) => [project, sessionsOf(project)]));
	const used = ({ rows, older }) => rows.length + older.length > 0;
	const active = state.projects.filter((project) => !project.archived);
	const group = (className, nodes) => {
		const list = el("div", className);
		list.append(...nodes);
		return list;
	};
	const cards = active.filter((project) => used(listed.get(project)));
	const quiet = active.filter((project) => !used(listed.get(project)));
	const archived = state.projects.filter((project) => project.archived);
	const nodes = [];
	if (cards.length) nodes.push(group("project-cards", cards.map((project) => projectCard(project, listed.get(project)))));
	if (quiet.length) {
		if (cards.length) nodes.push(el("p", "group-label", "No sessions yet"));
		nodes.push(group("project-rows", quiet.map(projectRow)));
	}
	if (archived.length) nodes.push(el("p", "group-label", "Archived"), group("project-rows", archived.map(projectRow)));
	if (!nodes.length) nodes.push(el("p", "sheet-lede", "Group related sessions and give them their own repository and connections."));
	$("library-list").replaceChildren(...nodes);
}

// ---- One project's page ----

// What only the Worker knows of a project's setup. It is kept, so coming back shows it at once.
const known = new Map();
async function loadFacts(project) {
	if (!known.has(project.id)) known.set(project.id, {});
	const facts = known.get(project.id);
	const read = async (path, take) => {
		try {
			take(await api("GET", path));
			renderProjects();
		} catch {} // Its sheet says what went wrong.
	};
	const id = encodeURIComponent(project.id);
	await Promise.all([
		read(`/projects/${id}/secrets`, ({ secrets }) => { facts.secrets = secrets.length; }),
		read(`/slack?project=${id}`, ({ workspaces }) => { facts.channels = workspaces.flatMap(({ channels }) => channels.map(({ name }) => `#${name}`)); }),
		projectArtifacts.load().then(renderProjects),
	]);
}
export function openPage() {
	$("conversation").scrollTop = 0;
	if (onPage()) void loadFacts(state.project);
}
for (const id of ["secrets", "channels"]) $(id).addEventListener("close", () => { if (state.view === "session" && onPage()) void loadFacts(state.project); });

const MACHINE = { "standard-1": "½ vCPU · 4 GiB", "standard-2": "1 vCPU · 6 GiB", "standard-3": "2 vCPU · 8 GiB", "standard-4": "4 vCPU · 12 GiB" };
function fact(id, value, none = "") {
	const node = $(id).querySelector(".fact-value");
	node.textContent = value || none;
	node.classList.toggle("none", !value);
	$(id).title = value || "";
}
function renderPage(project) {
	const manage = canManage(project) && !project.archived;
	const emblem = $("project-emblem");
	emblem.hidden = false;
	emblem.replaceChildren(drawProject(project, "large"));
	emblem.disabled = !manage;
	emblem.title = manage ? "Change the icon" : "";
	emblem.setAttribute("aria-label", manage ? "Change the icon" : `${project.name}’s icon`);
	$("project-archived").hidden = !project.archived;
	// Only its owner can bring back an archived project.
	$("restore-project").hidden = !!project.owner;

	const { rows, older, threads } = sessionsOf(project);
	const list = el("div", "session-rows");
	list.classList.toggle("with-threads", threads.size > 0);
	// Older sessions fold away only behind newer ones.
	list.append(...(rows.length ? rows : older).map((row) => projectHooks.entry(row, threads.get(row.id))));
	if (rows.length && older.length) list.append(projectHooks.fold(`page-older-${project.id}`, "Older", older, (row) => projectHooks.entry(row, threads.get(row.id))));
	$("project-sessions").replaceChildren(...(rows.length + older.length ? [el("p", "group-label", "Sessions"), list] : []));

	const { shown, more } = projectArtifacts.of(project.id, 3);
	$("project-artifacts").hidden = !shown.length;
	if (shown.length) {
		const head = el("p", "group-label", "Artifacts");
		if (more) {
			const all = el("button", "link-btn", "Show all");
			all.type = "button";
			all.onclick = () => projectHooks.artifacts(project);
			head.append(el("span", "grow"), all);
		}
		const grid = el("div", "project-artifacts");
		grid.append(...shown);
		$("project-artifacts").replaceChildren(head, grid);
	}

	const { members = [], owner, invites = [] } = project;
	const { secrets, channels } = known.get(project.id) ?? {};
	$("project-people").querySelector(".people-marks")?.remove();
	const alone = !owner && !members.length;
	if (!alone) $("project-people").append(peopleMarks(project));
	fact("project-people", alone ? "" : ["You", ...[owner, ...members].filter((person) => person && person.id !== state.me.id).map(({ name }) => name.split(" ")[0])].join(", ") + (invites.length ? ` · ${invites.length} invited` : ""), invites.length ? `Only you · ${invites.length} invited` : "Only you");
	fact("project-schedules", nextRun(project.id), state.schedules ? "Nothing scheduled" : "");
	fact("project-services", serviceNames(project), "None yet");
	fact("project-channels", channels?.join(", "), channels ? "No Slack channels" : "");
	fact("project-secrets", secrets ? `${secrets} saved` : "", secrets === undefined ? "" : "None saved");
	const model = planFor(project.defaultModel)?.models.find(({ value }) => value === project.defaultModel)?.label;
	fact("edit-project", [model ?? "Last used model", MACHINE[project.machine ?? defaultMachine]].join(" · "));
	$("edit-project").hidden = project.archived;
}

// What a project uses: GitHub for its repository, and the services it names.
const serviceNames = (project) => [project.repo && "GitHub", ...(project.suggested ?? []).filter(({ name }) => name !== "github").map(({ title }) => title)].filter(Boolean).join(", ");

let drawn;
export function renderProjects() {
	const project = state.view === "session" && onPage() ? state.project : null;
	if (state.view !== "projects" && !project) return drawn = null;
	// Drawing again would take the focus from what the person is on, so the page is drawn only when it differs.
	const drawing = JSON.stringify([project?.id, state.projects, state.sessions.map((s) => [s.id, s.projectId, s.parentId, s.deleteAt, s.title, s.running, s.updatedAt, s.unread, s.kept, s.muted, s.shared, s.owner?.name]),
		project && [known.get(project.id), projectArtifacts.key(project.id), nextRun(project.id), !!state.schedules, state.me.providers?.length]]);
	if (drawing === drawn) return;
	drawn = drawing;
	if (project) renderPage(project);
	else renderDirectory();
}
$("new-project").onclick = () => edit(null);
$("restore-project").onclick = () => saveProject(state.project, { ...state.project, archived: false });
onPlainClick($("projects"), () => showProjects());
$("parent").onclick = () => (above() ? projectHooks.open(above().id) : flow() ? projectHooks.workflow(flow(), state.current.id) : showProjects(onPage() ? null : state.project));
$("project-services").onclick = () => openConnections(null, state.project);
$("project-secrets").onclick = () => openSecrets(state.project);
$("project-channels").onclick = () => openChannels(state.project);
$("project-people").onclick = () => openPeople(state.project);
$("project-schedules").onclick = () => projectHooks.schedules(state.project);
$("edit-project").onclick = $("project-emblem").onclick = () => edit(state.project);

// ---- Project settings ----

const form = $("project-form");
const fields = form.elements;
const defaultMachine = fields.machine.value;
const projectSettings = () => ({
	instructions: fields.instructions.value,
	defaultModel: fields.defaultModel.value || null,
	machine: fields.machine.value,
	mac: state.me.mac ? fields.mac.ariaChecked === "true" : undefined,
	emblem: editing && emblem === emblemOf(editing) ? editing.emblem : emblem,
	image,
});
// The emblem on the form, and the ones to choose from, which stay put until the person asks for others. `image` is what
// the form does to the project's own icon: a new one, null to go back to the emblem, or nothing.
let emblem, emblems, image, reading;
function chooseEmblem(value) {
	emblem = value;
	const own = image ? `data:image/png;base64,${image}` : image === undefined && editing && iconUrl(editing);
	$("choose-emblem").replaceChildren(own ? drawIcon(own, "medium") : drawEmblem(value, "medium"));
	$("remove-icon").hidden = !own;
	for (const option of $("emblem-options").children) option.ariaChecked = String(!own && option.dataset.emblem === value);
}
function dropIcon(value) {
	reading = undefined;
	image = editing?.icon ? null : undefined;
	chooseEmblem(value);
	$("emblem-menu").hidePopover();
}
async function readIcon(file) {
	const mine = reading = {};
	$("emblem-menu").hidePopover();
	$("project-error").textContent = "";
	$("project-submit").disabled = true;
	try {
		const made = await makeIcon(file);
		if (reading !== mine) return;
		image = made;
		chooseEmblem(emblem);
	} catch {
		if (reading === mine) $("project-error").textContent = "Couldn’t read that image. Try a PNG, JPEG or SVG.";
	} finally {
		$("project-submit").disabled = false;
	}
}
function offerEmblems() {
	emblems = [emblem, ...moreEmblems(11, [emblem])];
	$("emblem-options").replaceChildren(...emblems.map((value, index) => {
		const option = el("button");
		option.type = "button";
		option.dataset.emblem = value;
		option.setAttribute("role", "radio");
		option.setAttribute("aria-label", `Emblem ${index + 1}`);
		option.append(drawEmblem(value, "medium"));
		option.onclick = () => dropIcon(value);
		return option;
	}));
	chooseEmblem(emblem);
}
anchorPopover($("emblem-menu"), $("choose-emblem"));
$("more-emblems").onclick = offerEmblems;
$("upload-icon").onclick = () => $("icon-file").click();
$("remove-icon").onclick = () => dropIcon(emblem);
$("icon-file").onchange = ({ target }) => {
	const [file] = target.files;
	// Picking the same file again counts too.
	target.value = "";
	if (file) void readIcon(file);
};
fields.mac.onclick = () => { fields.mac.ariaChecked = String(fields.mac.ariaChecked !== "true"); };
let editing, repository;
export function refreshProjectModels(model = fields.defaultModel.value) {
	fillModels(fields.defaultModel, model, new Option("Last used", ""));
	fields.mac.hidden = !state.me.mac;
}
function edit(project, name = project?.name ?? "", settings = project) {
	editing = project;
	$("project-heading").textContent = project ? "Project settings" : "New project";
	$("project-submit").textContent = project ? "Save changes" : "Create project";
	$("project-error").textContent = "";
	$("archive").hidden = !project || !!project.owner;
	// A developer changes only what is their own.
	form.classList.toggle("personal", !canManage(project));
	fields.name.value = name;
	emblem = settings?.emblem ?? (project ? emblemOf(project) : moreEmblems(1)[0]);
	image = settings?.image;
	reading = undefined;
	offerEmblems();
	refreshProjectModels(settings?.defaultModel ?? "");
	$("project-uses").hidden = !project;
	showServices();
	fields.instructions.value = settings?.instructions ?? "";
	fields.machine.value = settings?.machine ?? defaultMachine;
	fields.mac.ariaChecked = String(!!settings?.mac);
	$("project-tools").hidden = !project;
	toolHooks.changed();
	selectRepo(project ?? {});
	form.scrollTop = 0;
	$("project-editor").showModal();
}

toolHooks.changed = () => { $("open-tools").querySelector("span").textContent = toolNames(editing); };
$("open-tools").onclick = () => openTools(editing);
// Connections has its own dialog, which saves as it goes, so the form only says what it holds.
const showServices = () => { if (editing) $("open-connections").querySelector("span").textContent = serviceNames(editing) || "None yet"; };
$("open-connections").onclick = () => openConnections(null, editing);
$("mcp").addEventListener("close", showServices);

function selectRepo({ repo = "", branch = "main", accountCheckout = false }) {
	repository = { repo, accountCheckout };
	$("choose-repo").querySelector("span").textContent = repo || "Choose from GitHub";
	$("remove-repo").hidden = !repo;
	fields.branch.parentElement.hidden = fields.branch.disabled = !repo || !editing;
	fields.branch.value = branch;
	$("repo-help").hidden = !repo && !editing;
	$("repo-help").textContent = editing ? "Changes apply only to new sessions and their threads." : `New sessions start on ${branch}${accountCheckout ? " using your GitHub account" : ""}.`;
}
$("remove-repo").onclick = () => selectRepo({});
form.onsubmit = (event) => {
	event.preventDefault();
	if (!canManage(editing)) return void saveModel(editing, fields.defaultModel.value || null);
	void saveProject(editing, { name: fields.name.value, ...repository, branch: fields.branch.value.trim(), ...projectSettings() });
};
$("archive").onclick = () => saveProject(editing, { ...editing, archived: true });

async function saveModel(project, defaultModel) {
	const dialog = $("project-editor");
	if (defaultModel === (project.defaultModel ?? null)) return dialog.close();
	$("project-submit").disabled = true;
	try {
		Object.assign(project, await api("PATCH", `/projects/${project.id}`, { defaultModel }));
		projectHooks.updated(project, true);
		if (dialog.open && editing === project) dialog.close();
	} catch (error) {
		if (dialog.open && editing === project) $("project-error").textContent = error.message;
		else toast(error.message, "alert");
	} finally {
		$("project-submit").disabled = false;
	}
}

async function saveProject(project, data) {
	const dialog = $("project-editor");
	$("project-submit").disabled = $("archive").disabled = $("restore-project").disabled = true;
	try {
		// Leave an unchanged model in place even if its plan is no longer available.
		if (project && project.defaultModel === data.defaultModel) delete data.defaultModel;
		if (!state.me.mac) delete data.mac;
		const saved = await api(project ? "PUT" : "POST", project ? `/projects/${project.id}` : "/projects", data);
		const modelChanged = project?.defaultModel !== saved.defaultModel;
		if (project) Object.assign(project, { defaultModel: undefined, machine: undefined, mac: undefined, instructions: undefined, emblem: undefined, icon: undefined, tools: undefined, suggested: undefined }, saved);
		else state.projects.push(saved);
		projectHooks.updated(project ?? saved, modelChanged);
		if (dialog.open && editing === project) {
			dialog.close();
			// A new project opens ready to work in, with what it still needs connected.
			if (!project) {
				return projectHooks.fresh(saved.id, changing && state.view === "session");
			}
		}
		if (saved.archived && state.view === "session" && onPage() && state.project === project) showProjects();
	} catch (error) {
		if (dialog.open) $("project-error").textContent = error.message;
		else toast(error.message, "alert");
	} finally {
		$("project-submit").disabled = $("archive").disabled = $("restore-project").disabled = false;
	}
}

// ---- Mac access in a conversation ----

export function macRequestCard(session, { request, projectId, projectName }) {
	if (![request, projectId, projectName].every(value => typeof value === "string" && value)) return;
	const requests = session.macRequests ??= new Map();
	if (requests.has(request)) return;
	// Only one request can be pending. A rename can replace it without an answer.
	for (const previous of requests.values()) {
		if (previous.action || previous.replaced) continue;
		previous.replaced = true;
		paintMacRequest(previous);
	}
	const card = el("div", "proposal mac-request");
	const foot = el("div", "proposal-foot");
	foot.setAttribute("aria-live", "polite");
	const error = el("p", "field-error");
	error.setAttribute("role", "alert");
	card.append(
		el("p", "proposal-kind", "Mac access requested"),
		el("p", "proposal-name", projectName),
		el("p", "proposal-prompt", "The agent can copy project files to a temporary Mac. Namespace bills by the minute while it runs."),
		foot, error,
	);
	const info = { session, request, projectId, projectName, foot, error };
	requests.set(request, info);
	paintMacRequest(info);
	return card;
}

// A cached transcript can outlive a move, an archive or a change in project settings.
export function refreshMacRequests() {
	state.current.macRequests?.forEach(paintMacRequest);
}

function macRequestStatus({ session, projectId, projectName, action, replaced, stale }) {
	if (action === "dismiss") return "Dismissed";
	if (replaced) return "No longer waiting";
	const host = hostOf(session);
	if (host) return action === "enable" ? "Mac access was enabled" : `${host.name} can answer this`;
	const project = projectOf(projectId);
	const row = listed(session.id);
	if (!state.me?.mac || !project || project.archived || project.name !== projectName || row?.projectId !== projectId
		|| row.parentId || row.scheduleId || row.slackThread || row.deleteAt || !planFor(session.model)) return "Mac access unavailable";
	if (project.mac) return "enabled";
	if (action === "enable") return "Mac access was enabled";
	if (!canManage(project)) return "A project admin can allow a Mac";
	return stale || "waiting";
}

function paintMacRequest(info) {
	const { foot } = info;
	const status = macRequestStatus(info);
	if (info.status === status) return;
	info.status = status;
	info.error.textContent = "";
	if (status === "waiting") {
		const enable = el("button", "btn btn-primary", "Enable and continue");
		const dismiss = el("button", "btn btn-ghost", "Dismiss");
		enable.onclick = () => answerMacRequest(info, "enable");
		dismiss.onclick = () => answerMacRequest(info, "dismiss");
		foot.replaceChildren(enable, dismiss);
	} else if (status === "enabled") {
		foot.replaceChildren(el("span", "badge badge-ok", "Mac access enabled"));
	} else foot.textContent = status;
}

async function answerMacRequest(info, action) {
	const { session, request, foot } = info;
	paintMacRequest(info);
	if (info.status !== "waiting" || foot.ariaBusy === "true") return;
	foot.ariaBusy = "true";
	info.error.textContent = "";
	for (const button of foot.children) button.disabled = true;
	try {
		const answer = await api("POST", `/sessions/${session.id}/mac/access`, { request, action, resume: action === "enable" });
		if (answer.request !== request || answer.action !== action || answer.projectId !== info.projectId) {
			throw new Error("Couldn’t confirm the answer. Check the project’s Mac access.");
		}
		settleMacRequest(session, answer, true);
	} catch (error) {
		if (info.action || info.status !== "waiting") return;
		if ([403, 404, 409].includes(error.status)) {
			info.stale = error.message;
			paintMacRequest(info);
		} else info.error.textContent = error.message;
	} finally {
		foot.ariaBusy = "false";
		for (const button of foot.querySelectorAll("button")) button.disabled = false;
	}
}

// The POST and stream may race. Replay settles the card, but even a cached session can be
// catching up on an answer from before the person switched Mac access off again.
export function settleMacRequest(session, { request, projectId, action }, live) {
	const info = session.macRequests?.get(request);
	if (!info || info.action || info.replaced || info.projectId !== projectId || !["enable", "dismiss"].includes(action)) return;
	info.action = action;
	info.foot.ariaBusy = "false";
	const project = projectOf(projectId);
	if (live && action === "enable" && project) {
		project.mac = true;
		if (editing === project && $("project-editor").open) fields.mac.ariaChecked = "true";
		if (state.current !== session) refreshMacRequests();
	}
	paintMacRequest(info);
}

const repoQuery = $("repo-query");
const repos = $("repo-results");
export function resumePicker() {
	const saved = sessionStorage.getItem("repoReturn");
	if (!saved) return false;
	sessionStorage.removeItem("repoReturn");
	const { id, name, settings } = JSON.parse(saved);
	const project = projectOf(id);
	edit(project, name, { ...project, ...settings });
	pickRepo();
	return true;
}

function pickRepo() {
	const github = state.servers?.find((s) => s.name === "github");
	if (!github) {
		$("project-error").textContent = "Couldn’t load the GitHub connection. Retry loading account connections first.";
		return;
	}
	const connected = github.oauth.signedIn;
	const mine = [];
	let next = connected ? 1 : null;
	let request = 0;
	repoQuery.value = "";
	function render(items = mine, search = "", more = next) {
		const needle = repoQuery.value.trim().toLowerCase();
		repos.replaceChildren();
		if (connected || search) {
			repos.append(el("p", "group-label", search ? "Public repositories" : "Your repositories"));
			for (const item of items) {
				if (!search && !item.repo.toLowerCase().includes(needle)) continue;
				repos.append(row(item.repo, item.branch, () => {
					selectRepo({ ...item, accountCheckout: !search });
					if (!fields.name.value.trim()) fields.name.value = item.repo.split("/")[1].slice(0, 64);
					$("repo-picker").close();
				}, item.private ? "lock" : "github"));
			}
			if (!repos.querySelector("button")) repos.append(el("p", "sessions-empty", more ? "No matches on these pages." : "No repositories found."));
			if (more) repos.append(row("Load more", "", () => load(more, search), "plus"));
		} else {
			repos.append(el("p", "sessions-empty", github.builtin.ready ? "Search public repositories by name, or connect GitHub to browse yours. Sessions without a project can also use this connection." : "Search public repositories by name. Private repositories are unavailable."));
			if (github.builtin.ready) repos.append(row("Connect GitHub", "", async ({ currentTarget: button }) => {
				button.disabled = true;
				try {
					await startOAuth(button, "github", null, { id: editing?.id, name: fields.name.value, settings: projectSettings() });
				} catch (error) {
					button.disabled = false;
					repos.replaceChildren(el("p", "field-error", error.message), button);
				}
			}, "github"));
		}
		if (needle && !search) {
			const lookup = row("Search public repositories", "", () => load(1, needle), "search");
			if (connected) repos.append(lookup);
			else repos.prepend(lookup);
		}
		repos.querySelector("button")?.classList.add("chosen");
	}
	async function load(page, search = "") {
		const id = ++request;
		const top = repos.scrollTop;
		if (page === 1) repos.replaceChildren(el("p", "sessions-empty pending", "Loading repositories…"));
		else repos.querySelectorAll("button").forEach((button) => { button.disabled = true; });
		try {
			const data = await api("GET", `/repositories?page=${page}&q=${encodeURIComponent(search)}`);
			if (id !== request || repoQuery.oninput !== filter) return;
			const more = data.more ? page + 1 : null;
			if (search) render(data.repos, search, more);
			else {
				mine.push(...data.repos);
				next = more;
				render();
				if (page > 1) repos.scrollTop = top;
			}
		} catch (error) {
			if (id !== request || repoQuery.oninput !== filter) return;
			if (next === 1) next = null;
			repos.replaceChildren(el("p", "sessions-empty", error.message), row("Try again", "", () => load(page, search)), row("Account connections", "", () => openConnections(), "plug"));
		}
	}
	function filter() {
		if (next === 1 && !mine.length) return;
		request++;
		render();
		repos.scrollTop = 0;
	}
	repoQuery.oninput = filter;
	if (connected) void load(1);
	else render();
	$("repo-picker").showModal();
}
$("choose-repo").onclick = pickRepo;

// ---- The actual session setup, independent of where the session is filed ----

export function showSetup() {
	const { current } = state;
	if (current.loadingSetup) return toast("Session settings are still loading.");
	const setup = current.setup;
	const choose = !!setup?.repo && !current.started && !current.sending;
	$("setup-title").textContent = choose ? "Starting point" : "Session settings";
	const details = $("setup-details");
	details.replaceChildren();
	const line = (name, value) => details.append(el("p", "field-label", name), el("p", "sheet-lede", value));
	line(choose ? "Repository" : "Started from", setup?.repo ? setup.repo + (choose ? "" : ` · ${setup.branch}`) : "Empty workspace");
	if (setup?.instructions) line("Instructions", setup.instructions);
	line("Model and effort", modelText(current) || "Unavailable");
	const connections = !setup?.scope && !state.servers ? "Unavailable" : enabledServers(current.connections).map(titleOf).join(", ") || "None";
	line(`Connections · ${projectOf(setup?.scope)?.name ?? "Account"}`, connections);
	$("branch").parentNode.hidden = $("branch").disabled = !choose;
	$("branch").value = setup?.branch ?? "";
	$("branch-error").textContent = "";
	$("reset-branch").hidden = !choose || !state.project || state.project.repo !== setup.repo;
	$("setup-submit").textContent = choose ? "Apply" : "Done";
	$("setup-submit").previousElementSibling.hidden = !choose;
	$("setup").showModal();
	if (choose) $("branch").select();
}
$("starting-point").addEventListener("click", showSetup);
$("change-branch").addEventListener("click", showSetup);
$("reset-branch").addEventListener("click", () => { $("branch").value = state.project.branch; });
$("setup-form").addEventListener("submit", (event) => {
	event.preventDefault();
	if (!$("branch").disabled) {
		const branch = $("branch").value.trim();
		if (!branch || /\s|^[-/]|\.\.|\/$/.test(branch)) {
			$("branch-error").textContent = "Enter a valid branch name.";
			return;
		}
		state.current.setup.branch = branch;
		state.current.checkoutError = null;
		renderProjectHeader();
	}
	$("setup").close();
	if (matchMedia("(hover: hover)").matches) $("input").focus();
});

// ---- Find work, or choose a project for a new session or an old one ----

const query = $("query");
const results = $("results");
let changing = false;
export function find(mode = "all", moving = null) {
	const { selectionStart, selectionEnd } = $("input");
	changing = mode === "change";
	query.value = "";
	query.placeholder = moving ? "Move to project…" : changing ? "Choose a project" : "Find projects and sessions";
	$("finder").setAttribute("aria-label", query.placeholder);
	$("move-help").hidden = !moving;
	$("move-help").textContent = `The session keeps its files and original connections.${moving?.shared ? " It stops being shared." : ""}`;
	$("create-project").hidden = !changing;
	function choose(action) {
		$("finder").close();
		$("input").setSelectionRange(selectionStart, selectionEnd);
		action();
	}
	const here = (p) => p.id === (state.current.projectId ?? null);
	// The last used first, as they were when it opened.
	const used = usedProjects(), all = changing ? [...used, ...state.projects.filter((p) => !used.includes(p))] : state.projects;
	query.oninput = () => {
		const needle = query.value.trim().toLowerCase();
		const matches = (text) => text.toLowerCase().includes(needle);
		results.replaceChildren();
		const projects = all.filter((p) => matches(p.name) && (mode === "all" || !p.archived) && p.id !== moving?.projectId);
		if (mode !== "all" && matches(unfiled.name) && moving?.projectId !== null) projects.push(unfiled);
		if (projects.length) results.append(el("p", "group-label", changing ? "New session in" : "Projects"));
		for (const p of projects) {
			const detail = p.archived ? "Archived" : changing && here(p) ? "Current" : changing && projectHooks.hasDraft(p.id) ? "Draft" : p.repo;
			results.append(row(p.name, detail, () => choose(() => {
				if (moving) return projectHooks.move(moving, p.id);
				if (changing) return projectHooks.fresh(p.id, true);
				showProjects(p);
			}), p.id ? "folder" : "terminal"));
		}
		if (mode === "all") {
			let first = true;
			for (const session of state.sessions) {
				const name = [projectOf(session.projectId)?.name, session.owner?.name].filter(Boolean).join(" · ");
				const title = titleText(session.title);
				if (archivedBy(session) || !matches(`${name} ${title}`)) continue;
				if (first) results.append(el("p", "group-label", "Sessions"));
				first = false;
				results.append(row(title, session.scheduleId ? runDetail(session) : name, () => choose(() => projectHooks.open(session.id))));
			}
		}
		if (!results.children.length) results.append(el("p", "sessions-empty", "No matches. Try another name."));
		results.scrollTop = 0;
		// Return goes back to the last project used besides the current one.
		const other = changing && !needle ? projects.findIndex((p) => !here(p)) : 0;
		results.querySelectorAll("button")[Math.max(other, 0)]?.classList.add("chosen");
	};
	query.oninput();
	$("finder").showModal();
}
for (const [input, list] of [[query, results], [repoQuery, repos]]) {
	input.addEventListener("keydown", (event) => {
		if (event.isComposing) return;
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			return input.closest("dialog").close();
		}
		const selected = list.querySelector(".chosen");
		if (event.key === "Enter") {
			event.preventDefault();
			return selected?.click();
		}
		if (!selected || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
		event.preventDefault();
		const items = [...list.querySelectorAll("button")];
		const index = items.indexOf(selected) + (event.key === "ArrowDown" ? 1 : -1);
		selected.classList.remove("chosen");
		const next = items[(index + items.length) % items.length];
		next.classList.add("chosen");
		next.scrollIntoView({ block: "nearest" });
	});
}
$("create-project").onclick = () => {
	$("finder").close();
	edit(null, query.value.trim().slice(0, 64));
};
$("choose-project").onclick = () => find("change");
$("find").addEventListener("click", () => find());
document.addEventListener("keydown", (event) => {
	const key = event.key.toLowerCase();
	if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || !["k", "p"].includes(key) || $("app").hidden || document.querySelector("dialog[open]")) return;
	// Only a new session has a project to choose. Elsewhere the browser prints, and on a Mac ⌃P moves up a line.
	if (key === "p" && ((onMac && !event.metaKey) || !$("choose-project").checkVisibility())) return;
	event.preventDefault();
	find(key === "p" ? "change" : "all");
});
