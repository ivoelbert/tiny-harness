// Both the project sheet and a request in a conversation use the same editor. Only names and
// versions belong in the list or the transcript. The password field lives outside both.
import { api } from "./api.js";
import { canManage } from "./state.js";
import { $, el, icon, confirmAction, toast } from "./ui.js";

const dialog = $("secrets");
const list = $("secrets-list");
const add = $("add-secret");
const editor = $("secret-editor");
const form = $("secret-form");
const key = $("secret-name");
const input = $("secret-value");
const save = $("save-secret");
const temporary = $("secret-temporary");
const error = $("secret-error");
const path = (id) => `/projects/${encodeURIComponent(id)}/secrets`;
let managing, loading, editing;

export function openSecrets(project) {
	managing = project;
	$("secrets-title").textContent = `${project.name} · secrets`;
	$("secrets-error").textContent = "";
	list.replaceChildren(el("p", "sheet-lede pending", "Loading secrets…"));
	add.hidden = true;
	dialog.showModal();
	list.parentElement.scrollTop = 0;
	void load();
}

async function load() {
	const { id: projectId, name: projectName, archived } = managing;
	const fixed = archived || !canManage(managing);
	const request = (loading = api("GET", path(projectId)));
	list.inert = true;
	try {
		const { secrets } = await request;
		if (!dialog.open || loading !== request) return;
		const rows = secrets.map(({ name, version }) => {
			const info = { projectId, projectName, name, version };
			const row = el("div", "secret-row");
			row.append(el("code", "grow", name));
			if (fixed) return row;
			const replace = el("button", "chip", "Replace");
			replace.setAttribute("aria-label", `Replace ${name}`);
			replace.onclick = () => edit(info);
			const remove = el("button", "icon-btn");
			remove.append(icon("trash"));
			remove.title = "Delete secret";
			remove.setAttribute("aria-label", `Delete ${name}`);
			remove.onclick = () => confirmDelete(info, row);
			row.append(replace, remove);
			return row;
		});
		if (!rows.length) rows.push(el("p", "sheet-lede", "No secrets yet."));
		if (fixed) rows.push(el("p", "sheet-lede", archived ? "Restore this project to change secrets." : "An admin can add and change secrets."));
		list.replaceChildren(...rows);
		add.hidden = fixed;
		add.onclick = () => edit({ projectId, projectName, version: null });
	} catch (err) {
		if (!dialog.open || loading !== request) return;
		const retry = el("button", "btn btn-secondary", "Try again");
		retry.onclick = () => openSecrets(managing);
		add.hidden = true;
		$("secrets-error").textContent = err.message;
		list.replaceChildren(retry);
	} finally {
		if (loading === request) list.inert = false;
	}
}

function edit(info) {
	editing = { ...info };
	form.reset();
	error.textContent = "";
	$("secrets-error").textContent = "";
	temporary.hidden = !info.card || !!info.ephemeral;
	setTemporary(!!info.ephemeral);
	$("secret-key").hidden = !info.name;
	$("secret-key").textContent = info.name ?? "";
	key.disabled = key.parentElement.hidden = !!info.name;
	temporary.disabled = save.disabled = input.disabled = false;
	editor.showModal();
	form.scrollTop = 0;
}

function setTemporary(enabled) {
	temporary.setAttribute("aria-checked", String(enabled));
	const adding = editing.version === null;
	$("secret-title").textContent = enabled ? "share temporary secret" : `${editing.projectName} · ${adding ? "add" : "replace"} secret`;
	$("secret-help").textContent = enabled
		? "From your next turn, commands in this chat can read the value until the machine sleeps. Project secrets stay unchanged. Code can keep copies."
		: $("secrets-help").textContent;
	const verb = enabled ? "Share" : adding ? "Save" : "Replace";
	save.textContent = verb + (editing.card ? " and continue" : " secret");
}
temporary.onclick = () => setTemporary(temporary.getAttribute("aria-checked") !== "true");

// Clear immediately, and on close for browsers without beforetoggle on dialogs.
editor.onbeforetoggle = () => { input.value = ""; };
editor.onclose = () => {
	if (editor.open) return;
	input.value = "";
	editing = null;
};
window.addEventListener("pagehide", () => { input.value = ""; });

// A password input silently joins lines on paste. Don't save a different value than the one copied.
input.onpaste = (event) => {
	if (/[\r\n]/.test(event.clipboardData.getData("text"))) {
		event.preventDefault();
		error.textContent = "Use a single line for the value.";
	}
};
form.oninput = () => { error.textContent = ""; };
form.onsubmit = async (event) => {
	event.preventDefault();
	const info = editing;
	const name = info.name ?? key.value;
	if (!/^[A-Z_][A-Z0-9_]{0,63}$/.test(name)) {
		error.textContent = "Use up to 64 uppercase letters, digits or underscores. Don’t start with a digit.";
		return key.focus();
	}
	if (!input.value.trim() || /[\0\r\n\p{Cs}]/u.test(input.value) || new TextEncoder().encode(input.value).length > 4096) {
		error.textContent = "Enter a single line of up to 4,096 bytes.";
		return input.focus();
	}
	key.disabled = input.disabled = save.disabled = temporary.disabled = true;
	try {
		await write({ ...info, name }, temporary.getAttribute("aria-checked") === "true" ? "ephemeral" : "save");
		if (!info.card && editing === info) editor.close();
	} catch (err) {
		if (editing !== info) return;
		error.textContent = err.message;
		key.disabled = !!info.name;
		input.disabled = save.disabled = temporary.disabled = false;
		input.focus();
	}
};

async function confirmDelete(info, row) {
	const ok = await confirmAction({
		title: "Delete this secret?",
		text: `Remove ${info.name} from ${info.projectName} next turn. Running processes may keep the old value.`,
		ok: "Delete secret",
	});
	if (ok && row.isConnected && row.querySelector("button")) await act(info, row, "delete");
}

async function act(info, row, action) {
	const buttons = row.querySelectorAll("button");
	for (const button of buttons) button.disabled = true;
	$("secrets-error").textContent = "";
	try {
		await write(info, action);
	} catch (err) {
		if (!buttons[0].isConnected) return;
		if (info.request) toast(err.message, "alert");
		else $("secrets-error").textContent = err.message;
	} finally {
		for (const button of buttons) button.disabled = false;
	}
}

async function write({ projectId, name, version, request, session, card }, action) {
	const sending = action === "save" || action === "ephemeral";
	const response = api("POST", path(projectId), { name, version, action, request, session, resume: sending && !!card, value: sending ? input.value : undefined });
	if (sending) input.value = "";
	if (!(await response).ok) throw new Error("Couldn’t update this secret. Please try again.");
	if (card) answered(card, action);
	// A replacement needs the new version even though its name stayed the same.
	if (dialog.open && managing.id === projectId) void load();
}

// The reason is the agent's own text, not Markdown. Neither it nor the name can create controls.
export function secretCard(event, session) {
	const card = el("div", "proposal secret-request");
	card.dataset.request = event.request;
	const info = { ...event, session, card };
	const foot = el("div", "proposal-foot");
	const label = event.remove ? "Delete secret" : event.ephemeral ? "Share secret" : event.version === null ? "Add secret" : "Replace secret";
	const apply = el("button", event.remove ? "btn btn-danger" : "btn btn-primary", label);
	const dismiss = el("button", "btn btn-ghost", "Dismiss");
	apply.onclick = () => event.remove ? confirmDelete(info, foot) : edit(info);
	dismiss.onclick = () => act(info, foot, "dismiss");
	foot.append(apply, dismiss);
	card.append(
		el("p", "proposal-kind", event.remove ? "Secret deletion requested" : event.ephemeral ? "Temporary secret requested" : "Secret requested"),
		el("p", "proposal-name", event.name),
		el("p", "proposal-when", event.projectName),
		el("p", "proposal-prompt", event.reason),
		foot,
	);
	return card;
}

function answered(card, action) {
	if (editing?.card === card) editor.close();
	const status = { save: "Saved", ephemeral: "Shared until sleep", delete: "Deleted", dismiss: "Dismissed" };
	card.lastElementChild.replaceChildren(el("span", action === "dismiss" ? "" : "badge badge-ok", status[action]));
}

// Replay and answers from another device settle the card in this session, even before its log is mounted.
export function settleSecret(log, event) {
	const card = log.querySelector(`.secret-request[data-request="${CSS.escape(event.request)}"]`);
	if (card) answered(card, event.action);
}
