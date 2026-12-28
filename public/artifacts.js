// Artifacts: the pages an agent published. The place that shows them all as pictures, the one that is open with who can
// see it and its versions, and the card in the conversation that made it. A page itself is a stranger's to this one: it
// runs in a sandboxed frame, whose rules the Worker sends with it (src/page.ts).
import { api, loadArtifacts } from "./api.js";
import { state, isTeam } from "./state.js";
import { $, el, icon, toast, confirmAction, anchorPopover, titleText } from "./ui.js";
import { personMark, runTime } from "./schedules.js";

// What the rest of the page does for artifacts; app.js sets it.
export const artifactHooks = { open: () => {}, list: () => {}, openSession: () => {} };

export const artifactPath = (id, version) => `/a/${id}${version ? `?version=${version}` : ""}`;
export const artifactsPath = (project) => `/artifacts${project === undefined ? "" : `?project=${project ?? "none"}`}`;
const projectOf = (id) => state.projects.find((project) => project.id === id);
const picture = ({ id, version }) => `/api/artifacts/${id}/preview?version=${version}`;
const plainClick = (event) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

// Who can open an artifact, from the most people to the fewest.
const audience = (artifact) => (artifact.publicUrl ? "Public" : artifact.shared || artifact.withSession ? "Shared" : "Private");

// A request that never reached the Worker has only the browser's words for it.
const reason = (error, offline) => (error.status ? error.message : offline);

// The picture an artifact is known by. One that can't load leaves its frame, so nothing around it moves.
function preview(artifact) {
	const frame = el("span", "artifact-shot");
	const image = el("img");
	image.alt = "";
	image.loading = "lazy";
	image.addEventListener("error", () => image.replaceWith(icon("artifact")));
	image.src = picture(artifact);
	frame.append(image);
	return frame;
}

function openLink(artifact, className) {
	// A link, so it can open in another tab. A plain click opens it here.
	const link = el("a", className);
	link.href = artifactPath(artifact.id);
	link.addEventListener("click", (event) => {
		if (!plainClick(event)) return;
		event.preventDefault();
		artifactHooks.open(artifact.id);
	});
	return link;
}

// ---- The card in a conversation ----

// It shows the version that was published there, and opens the latest.
export function artifactCard({ artifact: id, version, title }) {
	const card = openLink({ id }, "artifact-card");
	const text = el("span", "artifact-text");
	text.append(el("span", "cut", title), el("small", "", version > 1 ? `Version ${version}` : "Artifact"));
	card.append(preview({ id, version }), text);
	return card;
}

// ---- The place ----

const place = { all: null, project: undefined, failed: "", request: 0 };
const inPlace = () => state.view === "artifacts";
const shows = (artifact) => place.project === undefined || (artifact.projectId ?? null) === place.project;

export function openArtifacts(project) {
	place.project = project;
	place.failed = "";
	$("artifacts").scrollTop = 0;
	renderPlace();
	void refreshPlace();
}

async function refreshPlace() {
	const request = ++place.request;
	try {
		const all = await loadArtifacts();
		if (request !== place.request) return;
		if (!all) throw Object.assign(new Error("Couldn’t load artifacts."), { status: 502 });
		place.failed = "";
		// Drawing the same pictures again would only make them flicker.
		const same = JSON.stringify(all) === JSON.stringify(place.all);
		place.all = all;
		if (inPlace() && !same) renderPlace();
	} catch (error) {
		if (request !== place.request) return;
		place.failed = reason(error, "Couldn’t load artifacts. Check your connection and try again.");
		if (inPlace() && !place.all) renderPlace();
	}
}

function tile(artifact, filed = false) {
	const link = openLink(artifact, "artifact-tile");
	const text = el("span", "artifact-text");
	const name = el("span", "artifact-name");
	name.append(el("span", "cut", artifact.title));
	const mark = personMark(artifact);
	if (mark) name.append(mark);
	const open = audience(artifact);
	const about = [!filed && projectOf(artifact.projectId)?.name, runTime(artifact.updatedAt), !artifact.owner && open !== "Private" && open].filter(Boolean).join(" · ");
	text.append(name, el("small", "cut", about));
	link.append(preview(artifact), text);
	return link;
}

function renderPlace() {
	const grid = $("artifact-grid"), note = $("artifacts-note");
	const shown = place.all?.filter(shows);
	note.hidden = !!shown?.length || (!shown && !place.failed);
	if (!shown) {
		grid.replaceChildren(...(place.failed ? [] : Array.from({ length: 6 }, () => {
			const blank = el("span", "artifact-tile blank");
			blank.append(el("span", "artifact-shot"), el("span", "bone short"));
			return blank;
		})));
		const retry = el("button", "btn btn-secondary", "Retry");
		retry.type = "button";
		retry.onclick = () => openArtifacts(place.project);
		note.replaceChildren(el("p", "sheet-lede", place.failed), retry);
	} else {
		grid.replaceChildren(...shown.map((artifact) => tile(artifact)));
		note.replaceChildren(el("p", "sheet-lede", place.project !== undefined && place.all.length
			? `Nothing here from ${place.project ? projectOf(place.project)?.name ?? "this project" : "sessions without a project"} yet.`
			: "Nothing here yet. Ask in any session, “Make me a page that compares our plans”, and it appears here."));
	}
	// The filter shows once there is a choice to make.
	const places = new Set(place.all?.map((artifact) => artifact.projectId ?? null));
	$("artifacts-filter").hidden = places.size < 2 && place.project === undefined;
	$("artifacts-filter-label").textContent = place.project === undefined ? "All projects" : place.project === null ? "No project" : projectOf(place.project)?.name ?? "Project";
}

// The latest of one project's artifacts, for its page. What the place loaded is shown at once, and read again.
export const projectArtifacts = {
	load: refreshPlace,
	key: (project) => place.all?.filter(({ projectId }) => projectId === project),
	of(project, room) {
		const all = this.key(project) ?? [];
		return { shown: all.slice(0, room).map((artifact) => tile(artifact, true)), more: all.length > room };
	},
};

anchorPopover($("artifacts-filter-menu"), $("artifacts-filter"), "end");
$("artifacts-filter-menu").addEventListener("beforetoggle", (event) => {
	if (event.newState !== "open") return;
	const used = new Set(place.all?.map((artifact) => artifact.projectId ?? null));
	const choices = [[undefined, "All projects"], ...state.projects.filter(({ id }) => used.has(id) || id === place.project).map(({ id, name }) => [id, name]), ...(used.has(null) ? [[null, "No project"]] : [])];
	$("artifacts-filter-options").replaceChildren(...choices.map(([value, name]) => radio(name, "", value === place.project, () => {
		$("artifacts-filter-menu").hidePopover();
		artifactHooks.list(value);
	})));
});

function radio(name, detail, checked, choose) {
	const option = el("button", "menu-item");
	option.type = "button";
	option.setAttribute("role", "radio");
	option.setAttribute("aria-checked", String(checked));
	const text = el("span", "option-text");
	text.append(el("span", "cut", name));
	if (detail) text.append(el("small", "", detail));
	option.append(text, el("span", "option-check"));
	option.addEventListener("click", choose);
	return option;
}

// ---- One artifact ----

// `version` is the one on show when the person chose an earlier one, and `loaded` is the one in the frame.
const open = { id: null, artifact: null, version: null, loaded: null, failed: false, request: 0 };
const inViewer = () => state.view === "artifact";
export const openTitle = () => open.artifact?.title ?? "Artifact";

export function openArtifact(id, version) {
	const known = place.all?.find((artifact) => artifact.id === id);
	Object.assign(open, { id, artifact: open.id === id ? open.artifact : known ? { ...known, versions: [] } : null, version, loaded: null, failed: false });
	$("artifact-page").replaceChildren();
	renderViewer();
	void refreshViewer();
}

export function closeArtifact() {
	open.request++;
	open.id = null;
	// A page that is not on show stops running.
	$("artifact-page").replaceChildren();
	closeMenus();
}
const closeMenus = () => ["artifact-share-menu", "artifact-versions-menu", "artifact-menu"].forEach((menu) => $(menu).hidePopover());
// A click inside the frame never reaches this page, which only loses its focus.
window.addEventListener("blur", () => inViewer() && closeMenus());

async function refreshViewer() {
	const request = ++open.request;
	try {
		const artifact = await api("GET", `/artifacts/${open.id}`);
		if (request !== open.request) return;
		if (!artifact.versions.some(({ version }) => version === open.version) || open.version === artifact.version) open.version = null;
		open.artifact = artifact;
		open.failed = false;
	} catch (error) {
		if (request !== open.request) return;
		// A lost connection leaves the page that is already open.
		if (error.status !== 404 && open.loaded) return;
		open.artifact = error.status === 404 ? null : open.artifact;
		open.failed = reason(error, "Couldn’t load this artifact. Check your connection and try again.");
	}
	renderViewer();
}

function renderViewer() {
	const { artifact, failed } = open;
	if (!inViewer()) return;
	$("place-title").textContent = openTitle();
	document.title = `${openTitle()} · tiny-harness`;
	const note = $("artifact-note");
	note.hidden = !failed;
	if (failed) {
		$("artifact-page").replaceChildren();
		open.loaded = null;
		const retry = el("button", "btn btn-secondary", "Retry");
		retry.type = "button";
		retry.onclick = () => openArtifact(open.id, open.version);
		note.replaceChildren(el("p", "sheet-lede", failed), ...(artifact ? [retry] : []));
	}
	const ready = !!artifact?.versions.length && !failed;
	$("artifact-share").hidden = $("artifact-more").hidden = !ready;
	const several = ready && artifact.versions.length > 1;
	$("artifact-version").hidden = !several;
	if (!ready) return $("artifact-newer").hidden = true;

	const wanted = open.version ?? open.loaded ?? artifact.version;
	if (open.loaded !== wanted) showPage(wanted);
	// A page someone is reading stays as it is until they ask for the new one.
	const newer = open.version === null && wanted < artifact.version;
	$("artifact-newer").hidden = !newer;
	$("artifact-newer").textContent = `Show version ${artifact.version}`;
	$("artifact-version-label").textContent = `Version ${wanted}`;

	const who = audience(artifact);
	const share = $("artifact-share");
	share.replaceChildren(icon(who === "Public" ? "globe" : who === "Shared" ? "people" : "lock"), el("span", "cut", artifact.owner?.name ?? who));
	share.title = artifact.owner ? `${artifact.owner.name}’s artifact` : { Public: "Anyone with its public link can open it", Shared: `Shared with ${projectOf(artifact.projectId)?.name ?? "its project"}`, Private: "Only you can open it" }[who];
	share.setAttribute("aria-label", share.title);
	renderShare();
	$("artifact-menu").querySelector('[data-action="session"]').hidden = !artifact.session;
	for (const action of ["rename", "delete"]) $("artifact-menu").querySelector(`[data-action="${action}"]`).hidden = !!artifact.owner;
	$("artifact-full").href = `/api/artifacts/${artifact.id}/page?version=${wanted}`;
}

function showPage(version) {
	open.loaded = version;
	const frame = el("iframe");
	frame.title = open.artifact.title;
	frame.setAttribute("sandbox", "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox");
	frame.src = `/api/artifacts/${open.id}/page?version=${version}`;
	$("artifact-page").replaceChildren(frame);
}

$("artifact-newer").onclick = () => {
	open.loaded = null;
	renderViewer();
};

// While one is open, a version published meanwhile is offered, and the place keeps up with its sessions.
setInterval(() => {
	if (document.hidden || !state.me) return;
	if (inViewer() && !open.failed) void refreshViewer();
	else if (inPlace()) void refreshPlace();
}, 15_000);

anchorPopover($("artifact-versions-menu"), $("artifact-version"), "end");
$("artifact-versions-menu").addEventListener("beforetoggle", (event) => {
	if (event.newState !== "open") return;
	const { versions, version: latest } = open.artifact;
	$("artifact-versions").replaceChildren(...versions.map(({ version, at }) => radio(`Version ${version}`, [version === latest && "Latest", runTime(at)].filter(Boolean).join(" · "), version === open.loaded, () => {
		$("artifact-versions-menu").hidePopover();
		open.version = version === latest ? null : version;
		open.loaded = null;
		history.replaceState(null, "", artifactPath(open.id, open.version));
		renderViewer();
	})));
});

// ---- Who can open it ----

function renderShare() {
	const { artifact } = open;
	const project = projectOf(artifact.projectId);
	const mine = !artifact.owner, team = mine && isTeam(project);
	$("artifact-project-switch").hidden = !team || artifact.withSession;
	$("artifact-project-switch").setAttribute("aria-checked", String(artifact.shared));
	$("artifact-project-label").textContent = `Share with ${project?.name}`;
	$("artifact-project-hint").hidden = mine && !team;
	$("artifact-project-hint").textContent = !mine ? `${artifact.owner.name} shared this with ${project?.name ?? "your project"}. This link opens for its members.`
		: artifact.withSession ? `Shared with ${project?.name}, because its session is.` : "Members can open the latest version, and not the session.";
	$("artifact-public-switch").hidden = $("artifact-public-hint").hidden = !mine;
	$("artifact-public-switch").setAttribute("aria-checked", String(!!artifact.publicUrl));
	$("artifact-copy-public").hidden = !artifact.publicUrl;
}
anchorPopover($("artifact-share-menu"), $("artifact-share"), "end");
anchorPopover($("artifact-menu"), $("artifact-more"), "end");

// A switch answers at once and is taken back if the Worker refuses. The public address only the Worker can make.
async function change(data, now = {}) {
	const { artifact } = open;
	if (artifact.changing) return false;
	const before = { ...artifact };
	Object.assign(artifact, now, { changing: true });
	renderViewer();
	open.request++;
	try {
		const saved = await api("PATCH", `/artifacts/${artifact.id}`, data);
		Object.assign(artifact, saved, { changing: false });
		return true;
	} catch (error) {
		Object.assign(artifact, before, { changing: false });
		toast(error.message, "alert");
		return false;
	} finally {
		const row = place.all?.find(({ id }) => id === artifact.id);
		if (row) Object.assign(row, { title: artifact.title, shared: artifact.shared, publicUrl: artifact.publicUrl });
		if (open.artifact === artifact) renderViewer();
	}
}
$("artifact-project-switch").onclick = () => change({ shared: !open.artifact.shared }, { shared: !open.artifact.shared });
$("artifact-public-switch").onclick = async () => {
	const on = !open.artifact.publicUrl;
	$("artifact-public-switch").setAttribute("aria-checked", String(on));
	await change({ public: on });
};

async function copy(url, done) {
	$("artifact-share-menu").hidePopover();
	try {
		await navigator.clipboard.writeText(url);
		toast(done);
	} catch {
		toast("Couldn’t copy the link.", "alert");
	}
}
$("artifact-copy").onclick = () => copy(open.artifact.url, "Link copied");
$("artifact-copy-public").onclick = () => copy(open.artifact.publicUrl, "Public link copied");

$("artifact-menu").addEventListener("click", async (event) => {
	const action = event.target.closest("[data-action]")?.dataset.action;
	if (!action) return;
	$("artifact-menu").hidePopover();
	const { artifact } = open;
	if (action === "session") return artifactHooks.openSession(artifact.session);
	if (action === "rename") {
		$("artifact-name").value = artifact.title;
		$("artifact-rename").showModal();
		return $("artifact-name").select();
	}
	if (action !== "delete") return;
	const versions = artifact.versions.length;
	const ok = await confirmAction({
		title: "Delete this artifact?",
		text: `“${titleText(artifact.title)}” ${versions > 1 ? `and its ${versions} versions are` : "is"} deleted${artifact.publicUrl ? ", and its public link stops working" : ""}. This cannot be undone.`,
		ok: "Delete artifact",
	});
	if (!ok) return;
	try {
		await api("DELETE", `/artifacts/${artifact.id}`);
	} catch (error) {
		return toast(error.message, "alert");
	}
	place.all = place.all?.filter(({ id }) => id !== artifact.id) ?? null;
	artifactHooks.list();
	toast("Artifact deleted");
});

$("artifact-rename-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	const title = $("artifact-name").value.trim().replace(/\s+/g, " ");
	$("artifact-rename").close();
	if (title && title !== open.artifact.title) await change({ title }, { title });
});
