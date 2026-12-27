import { api } from "./api.js";
import { state, listed, hostOf, canManage, archivedBy, workOf, modelText, planFor } from "./state.js";
import { $, el, icon, plural, toast, titleText, fillModels, onPlainClick } from "./ui.js";
import { MARKS, enabledServers, openConnections, startOAuth, titleOf, toKey } from "./connections.js";
import { openChannels } from "./channels.js";
import { openSecrets } from "./secrets.js";
import { openPeople } from "./people.js";
import { openTools, toolNames, hooks as toolHooks } from "./tools.js";
import { muteMark, originMark, workMark, personMark, runDetail } from "./schedules.js";

export const projectHooks = {};
const unfiled = { id: null, name: "No project" };
export const projectOf = (id) => state.projects.find((project) => project.id === id) ?? null;

// The session whose agent started the open one, when the open one is a thread.
const above = () => listed(listed(state.current.id)?.parentId);

export function renderProjectHeader() {
	const { project, current } = state;
	// A thread is read under its session, and a session under its project.
	const session = above();
	$("parent").hidden = !project && !session;
	$("parent").textContent = session ? titleText(session.title) : project?.name ?? "";
	$("choose-project").hidden = !!current.id || current.sending;
	$("choose-project").replaceChildren(icon("folder"), project ? "Change project" : "Choose project", icon("chevron-down", "icon-sm"));
	$("poster").textContent = project?.name ?? "what should we work on?";
	$("welcome").classList.toggle("in-project", !!project);
	const start = $("starting-point");
	const { repo, branch } = current.setup ?? {};
	start.hidden = !repo;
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

// ---- The directory of projects, and one project with its sessions ----

// Both take the open session's place, as the calendar does. app.js goes there and keeps the address.
export const showProjects = (project = null) => projectHooks.show(project);
const browsing = () => projectOf(state.browsing);

function pageRow(href, go, ...content) {
	const row = el("a", "page-row");
	row.href = href;
	row.append(...content);
	onPlainClick(row, go);
	return row;
}

function projectRow(project) {
	const text = el("span", "page-row-text");
	text.append(el("span", "cut", project.name));
	if (project.owner) text.append(el("small", "cut", `${project.owner.name}’s`));
	if (project.repo) text.append(el("code", "cut", project.repo));
	return pageRow(`/projects/${project.id}`, () => showProjects(project), icon("folder"), text, el("small", "", plural(sessionsIn(project).length, "session")), icon("chevron-right", "icon-sm"));
}

function sessionRow(session) {
	const date = new Date(session.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" });
	const row = pageRow(`/s/${session.id}`, () => projectHooks.open(session.id), workMark(workOf(session)), el("span", "cut grow", titleText(session.title)),
		el("small", "", date), ...[muteMark(session), originMark(session), personMark(session)].filter(Boolean));
	row.classList.toggle("unread", workOf(session) === "unread");
	row.addEventListener("contextmenu", (event) => projectHooks.menu(event, row, session.id));
	return row;
}

const sessionsIn = (project) => state.sessions.filter((s) => s.projectId === project.id && !s.parentId && !s.deleteAt);

let drawn;
export function renderProjects() {
	if (state.view !== "projects") return drawn = null;
	const project = browsing();
	// Drawing again would take the focus from what the person is on, so the page is drawn only when it differs.
	const drawing = JSON.stringify([state.browsing, state.projects, state.sessions.map((s) => [s.id, s.projectId, s.parentId, s.deleteAt, s.title, s.running, s.updatedAt, s.unread, s.muted, s.shared, s.owner?.name])]);
	if (drawing === drawn) return;
	drawn = drawing;
	$("library").classList.toggle("directory", !project);
	$("place-title").textContent = project?.name ?? "Projects";
	$("library-title").textContent = project?.name ?? "projects";
	$("library-repo").hidden = !project?.repo;
	$("library-repo").replaceChildren(icon("github"), el("span", "cut", project?.repo), icon("branch"), el("span", "cut", project?.branch));
	$("edit-project").hidden = !project || project.archived;
	for (const id of ["people", "schedules", "services", "channels", "secrets"]) $(`project-${id}`).hidden = !project;
	const start = $("project-start");
	// Only its owner can bring back an archived project.
	start.hidden = !!(project?.archived && project.owner);
	start.replaceChildren(...(project?.archived ? ["Restore project"] : [icon("plus"), project ? "New session" : "New project"]));
	const group = (rows) => {
		const list = el("div", "page-rows");
		list.append(...rows);
		return list;
	};
	const list = $("library-list");
	if (project) {
		const sessions = sessionsIn(project);
		list.replaceChildren(el("p", "group-label", "Sessions"), sessions.length ? group(sessions.map(sessionRow)) : el("p", "sessions-empty", project.archived ? "No sessions." : "No sessions yet."));
		return;
	}
	const active = state.projects.filter((p) => !p.archived);
	const archived = state.projects.filter((p) => p.archived);
	list.replaceChildren(...(active.length ? [group(active.map(projectRow))] : []), ...(archived.length ? [el("p", "group-label", "Archived"), group(archived.map(projectRow))] : []));
	if (!state.projects.length) list.append(el("p", "sheet-lede", "Group related sessions and give them their own repository and connections."));
}
$("project-start").onclick = () => {
	const project = browsing();
	if (!project) edit(null);
	else if (project.archived) void saveProject(project, { ...project, archived: false });
	else projectHooks.fresh(project.id);
};
onPlainClick($("projects"), () => showProjects());
$("parent").onclick = () => (above() ? projectHooks.open(above().id) : showProjects(state.project));
$("project-services").onclick = () => openConnections(null, browsing());
$("project-secrets").onclick = () => openSecrets(browsing());
$("project-channels").onclick = () => openChannels(browsing());
$("project-people").onclick = () => openPeople(browsing());
$("project-schedules").onclick = () => projectHooks.schedules(browsing());
$("edit-project").onclick = () => edit(browsing());

// ---- Project settings ----

const form = $("project-form");
const fields = form.elements;
const defaultMachine = fields.machine.value;
const projectSettings = () => ({
	defaultModel: fields.defaultModel.value || null,
	machine: fields.machine.value,
	mac: state.me.mac ? fields.mac.ariaChecked === "true" : undefined,
	suggested: [...$("project-connections").children].filter((chip) => chip.ariaPressed === "true").map(({ dataset }) => ({ title: dataset.title, url: dataset.url })),
});
// The built-in services, this project's, and those of the person's other projects, each once.
function fillConnections(chosen = []) {
	const known = new Map(chosen.map((item) => [toKey(item.title), item]));
	for (const server of state.servers ?? []) if (server.builtin?.ready && server.name !== "github" && !known.has(server.name)) known.set(server.name, { title: server.builtin.title, url: server.url });
	for (const project of state.projects) for (const item of project.archived ? [] : project.suggested ?? []) if (!known.has(item.name)) known.set(item.name, item);
	$("project-uses").hidden = !known.size;
	$("project-connections").replaceChildren(...[...known].map(([name, { title, url }]) => {
		const chip = el("button", "chip choice");
		chip.type = "button";
		Object.assign(chip.dataset, { title, url });
		chip.ariaPressed = String(chosen.some((item) => item.title === title));
		chip.append(MARKS[name] ? icon(MARKS[name]) : icon("plug"), el("span", "cut", title));
		chip.onclick = () => { chip.ariaPressed = String(chip.ariaPressed !== "true"); };
		return chip;
	}));
}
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
	refreshProjectModels(settings?.defaultModel ?? "");
	fillConnections(settings?.suggested);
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
	$("project-submit").disabled = $("archive").disabled = $("project-start").disabled = true;
	try {
		// Leave an unchanged model in place even if its plan is no longer available.
		if (project && project.defaultModel === data.defaultModel) delete data.defaultModel;
		if (!state.me.mac) delete data.mac;
		const saved = await api(project ? "PUT" : "POST", project ? `/projects/${project.id}` : "/projects", data);
		const modelChanged = project?.defaultModel !== saved.defaultModel;
		if (project) Object.assign(project, { defaultModel: undefined, machine: undefined, mac: undefined, tools: undefined, suggested: undefined }, saved);
		else state.projects.push(saved);
		projectHooks.updated(project ?? saved, modelChanged);
		if (dialog.open && editing === project) {
			dialog.close();
			// A new project opens ready to work in, with what it still needs connected.
			if (!project) {
				return projectHooks.fresh(saved.id, changing && state.view === "session");
			}
		}
		if (saved.archived && state.browsing === saved.id && state.view === "projects") showProjects();
	} catch (error) {
		if (dialog.open) $("project-error").textContent = error.message;
		else toast(error.message, "alert");
	} finally {
		$("project-submit").disabled = $("archive").disabled = $("project-start").disabled = false;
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
	query.oninput = () => {
		const needle = query.value.trim().toLowerCase();
		const matches = (text) => text.toLowerCase().includes(needle);
		results.replaceChildren();
		const projects = state.projects.filter((p) => matches(p.name) && (mode === "all" || !p.archived) && p.id !== moving?.projectId);
		if (mode !== "all" && matches(unfiled.name) && moving?.projectId !== null) projects.push(unfiled);
		if (changing) projects.sort((a, b) => Number(b.id === state.current.projectId) - Number(a.id === state.current.projectId));
		if (projects.length) results.append(el("p", "group-label", changing ? "New session in" : "Projects"));
		for (const p of projects) {
			const detail = p.archived ? "Archived" : changing && projectHooks.hasDraft(p.id) ? "Draft" : p.repo;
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
		results.querySelector("button")?.classList.add("chosen");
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
	if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k" || $("app").hidden || document.querySelector("dialog[open]")) return;
	event.preventDefault();
	find();
});
