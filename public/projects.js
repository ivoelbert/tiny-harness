// The project index stays in place while the list below it follows the selected project.
import { api } from "./api.js";
import { state, MODELS, EFFORTS } from "./state.js";
import { $, el, icon, toast, titleText } from "./ui.js";
import { usableServers, enabledServers, titleOf } from "./connections.js";

export const projectHooks = {};
const unfiled = { id: null, name: "No project" };
export const projectOf = (id) => state.projects.find((project) => project.id === id) ?? null;
let recent;

function projectRow({ id, name, archived }) {
	const selected = id === state.current.projectId;
	const row = el("div", `project${selected ? " chosen" : ""}${id ? "" : " unfiled"}`);
	const pick = el("button", "pick");
	pick.title = name;
	pick.setAttribute("aria-pressed", String(selected));
	pick.append(el("span", "cut", name));
	if (state.sessions.some((s) => s.projectId === id && s.running) || projectHooks.starting(id)) {
		const working = el("span", "morph small");
		working.setAttribute("aria-label", "Working");
		pick.append(working);
	}
	if (projectHooks.hasDraft(id)) pick.append(el("span", "draft", "draft"));
	pick.addEventListener("click", () => projectHooks.resume(id));
	row.append(pick);
	if (!archived) {
		const add = el("button", "icon-btn");
		add.title = id ? `New session in ${name}` : "New session without a project";
		add.setAttribute("aria-label", add.title);
		add.append(icon("plus"));
		add.addEventListener("click", () => projectHooks.fresh(id));
		row.append(add);
	}
	return row;
}

export function renderProjects() {
	const { project, projects } = state;
	const visible = projects.filter((p) => p.favorite);
	if (project && !project.favorite) recent = project;
	else if (!recent || recent.archived || recent.favorite) recent = projects.find((p) => !p.favorite && !p.archived);
	if (recent) visible.push(recent);
	const rows = visible.map(projectRow);
	if (visible.length < projects.length || project?.archived) {
		const all = el("button", "chip all-projects", "All projects");
		all.append(icon("chevron-down", "icon-sm"));
		all.addEventListener("click", () => find("projects"));
		rows.push(all);
	}
	rows.push(projectRow(unfiled));
	$("projects").replaceChildren(...rows);
	const label = project?.archived ? "Restore project" : project ? `new session in ${project.name}` : "new session";
	$("new").title = $("new").lastElementChild.textContent = label;
}

export function renderProjectHeader() {
	const { project, current } = state;
	$("parent").hidden = !current.id || !project;
	$("parent").textContent = project?.name ?? "";
	$("edit-project").hidden = !project || project.archived;
	$("poster").textContent = project?.name ?? "what should the agent work on?";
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
}

// ---- Project defaults ----

const form = $("project-form");
const fields = form.elements;
for (const model of MODELS) fields.model.add(new Option(model.label, model.value));
for (const level of EFFORTS) fields.effort.add(new Option(level.name, level.value));
let editing;

function edit(project) {
	editing = project;
	$("project-heading").textContent = project ? "Project settings" : "New project";
	$("project-help").textContent = project ? "Defaults apply to new sessions. Existing sessions keep their setup." : "Only a name is required. You can set defaults later.";
	$("project-submit").textContent = project ? "Save changes" : "Create project";
	$("project-error").textContent = "";
	$("archive").hidden = !project;
	const full = state.projects.filter((p) => p.favorite && p !== project).length >= 3;
	fields.favorite.disabled = full;
	fields.favorite.checked = project?.favorite ?? !full;
	fields.favorite.parentNode.lastChild.textContent = full ? "Unpin a project to pin this one" : "Pin to sidebar";
	const defaults = project ?? { branch: "main", model: "opus", effort: "high", connections: [] };
	for (const key of ["name", "repo", "branch", "instructions", "model", "effort"]) fields[key].value = defaults[key] ?? "";
	const servers = usableServers();
	$("project-connections").replaceChildren(...servers.map((server) => {
		const toggle = el("button", "menu-item");
		toggle.type = "button";
		toggle.dataset.name = server.name;
		toggle.setAttribute("role", "switch");
		toggle.setAttribute("aria-checked", String(defaults.connections.includes(server.name)));
		toggle.append(el("span", "grow cut", titleOf(server)), el("span", "switch"));
		toggle.addEventListener("click", () => toggle.setAttribute("aria-checked", String(toggle.getAttribute("aria-checked") !== "true")));
		return toggle;
	}));
	if (!servers.length) $("project-connections").append(el("p", "sheet-lede", "Add services in Connections to make them available here."));
	form.scrollTop = 0;
	$("project-editor").showModal();
}

$("create-project").addEventListener("click", () => edit(null));
$("edit-project").addEventListener("click", () => edit(state.project));
form.addEventListener("submit", async (event) => {
	event.preventDefault();
	const data = Object.fromEntries(new FormData(form));
	data.favorite = fields.favorite.checked;
	data.repo = data.repo.trim().replace(/^https:\/\/github\.com\//i, "").replace(/\/$/, "").replace(/\.git$/, "");
	data.branch = data.branch.trim() || "main";
	data.connections = [...$("project-connections").querySelectorAll('[aria-checked="true"]')].map((button) => button.dataset.name);
	await saveProject(editing, data);
});
$("archive").addEventListener("click", () => saveProject(editing, { ...editing, archived: true }));
$("new").addEventListener("click", () => {
	if (state.project?.archived) void saveProject(state.project, { ...state.project, archived: false });
	else projectHooks.fresh(state.current.projectId);
});

async function saveProject(project, data) {
	const dialog = $("project-editor");
	$("project-submit").disabled = $("archive").disabled = true;
	try {
		const saved = await api(project ? "PUT" : "POST", project ? `/projects/${project.id}` : "/projects", data);
		if (dialog.open) dialog.close();
		if (!project) {
			state.projects.push(saved);
			return projectHooks.fresh(saved.id);
		}
		Object.assign(project, saved);
		projectHooks.updated(project);
		if (saved.archived) {
			projectHooks.resume(null);
			toast("Archived. Restore it from All projects.");
		}
	} catch (error) {
		if (dialog.open) $("project-error").textContent = error.message;
		else toast(error.message, "alert");
	} finally {
		$("project-submit").disabled = $("archive").disabled = false;
	}
}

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
	line("Instructions", setup?.instructions || "None");
	line("Model and effort", `${$("model-label").textContent} · ${$("effort-label").textContent}`);
	line("Connections", enabledServers(current.connections).map(titleOf).join(", ") || "None");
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

// ---- One keyboard-driven list for finding work and choosing a move destination ----

const query = $("query");
const results = $("results");
export function find(mode = "all", moving = null) {
	const { selectionStart, selectionEnd } = $("input");
	query.value = "";
	query.placeholder = moving ? "Move to project…" : mode === "projects" ? "Find a project" : "Find projects and sessions";
	$("move-help").hidden = !moving;
	query.oninput = () => {
		const needle = query.value.trim().toLowerCase();
		const matches = (text) => text.toLowerCase().includes(needle);
		results.replaceChildren();
		function row(label, detail, action) {
			const button = el("button", "menu-item");
			button.append(el("span", "cut grow", label));
			if (detail) button.append(el("small", "cut", detail));
			button.addEventListener("click", () => {
				$("finder").close();
				// Chrome can reset the caret while returning focus from a dialog opened by keyboard.
				$("input").setSelectionRange(selectionStart, selectionEnd);
				action();
			});
			results.append(button);
		}
		const projects = [...state.projects, unfiled].filter((p) => matches(p.name) && (!moving || (!p.archived && p.id !== moving.projectId)));
		if (projects.length) results.append(el("p", "group-label", "Projects"));
		for (const p of projects) row(p.name, p.archived ? "Archived" : "", () => moving ? projectHooks.move(moving, p.id) : projectHooks.resume(p.id));
		if (mode === "all") {
			let first = true;
			for (const session of state.sessions) {
				const name = (projectOf(session.projectId) ?? unfiled).name;
				const title = titleText(session.title);
				if (!matches(`${name} ${title}`)) continue;
				if (first) results.append(el("p", "group-label", "Sessions"));
				first = false;
				row(title, name, () => projectHooks.open(session.id));
			}
		}
		if (!results.children.length) results.append(el("p", "sessions-empty", "No matches. Try another name."));
		results.scrollTop = 0;
		results.querySelector("button")?.classList.add("chosen");
	};
	query.oninput();
	$("finder").showModal();
}
query.addEventListener("keydown", (event) => {
	if (event.isComposing) return;
	if (event.key === "Escape") {
		event.preventDefault();
		event.stopPropagation();
		return $("finder").close();
	}
	const selected = results.querySelector(".chosen");
	if (event.key === "Enter") {
		event.preventDefault();
		return selected?.click();
	}
	if (!selected || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
	event.preventDefault();
	const items = [...results.querySelectorAll("button")];
	const index = items.indexOf(selected) + (event.key === "ArrowDown" ? 1 : -1);
	selected.classList.remove("chosen");
	const next = items[(index + items.length) % items.length];
	next.classList.add("chosen");
	next.scrollIntoView({ block: "nearest" });
});
$("find").addEventListener("click", () => find());
document.addEventListener("keydown", (event) => {
	if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k" || $("app").hidden || document.querySelector("dialog[open]")) return;
	event.preventDefault();
	find();
});
