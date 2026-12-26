// The people in a project. Its owner adds and removes them, and anyone else can leave.
import { api } from "./api.js";
import { state } from "./state.js";
import { $, el, icon, confirmAction, toast } from "./ui.js";
import { invitationLink } from "./join.js";
import { declareOwn, titleOf, undeclared } from "./connections.js";

export const peopleHooks = {};
const dialog = $("people");
const list = $("people-list");
const form = $("people-form");
const email = form.elements.email;
const error = $("people-error");
let managing;

export function openPeople(project) {
	managing = project;
	form.reset();
	error.textContent = "";
	$("people-note").textContent = "";
	paint();
	dialog.showModal();
	void offerConnections();
}

// Services the owner connected here that nobody else would be asked for.
async function offerConnections() {
	const project = managing;
	$("people-declare").hidden = true;
	if (project.owner || project.archived) return;
	const servers = await undeclared(project).catch(() => []);
	if (managing !== project || !servers.length) return;
	const names = new Intl.ListFormat("en").format(servers.map(titleOf));
	$("declare-title").textContent = `Does everyone need ${names}?`;
	$("people-declare").hidden = false;
	$("declare-button").disabled = false;
	$("declare-button").onclick = async ({ currentTarget: button }) => {
		button.disabled = true;
		try {
			await declareOwn(project, servers);
			if (managing !== project) return;
			$("people-declare").hidden = true;
			$("people-note").textContent = `${names} added to the project.`;
		} catch (err) {
			button.disabled = false;
			if (managing === project) error.textContent = err.message;
		}
	};
}

async function copyInvitation(id) {
	try {
		await navigator.clipboard.writeText(invitationLink(id));
		toast("Invitation link copied");
		return true;
	} catch {
		return false;
	}
}

function paint() {
	const { name, owner, members = [], invites = [], archived } = managing;
	$("people-title").textContent = `${name} · people`;
	const me = state.me.id;
	const row = (person, detail, action) => {
		const node = el("div", "person-row");
		const text = el("span", "option-text grow");
		text.append(el("span", "cut", person.id === me ? `${person.name} (you)` : person.name), el("small", "cut", detail));
		node.append(el("span", "person-mark", person.name.slice(0, 1).toUpperCase()), text);
		if (action) node.append(action);
		return node;
	};
	const button = (person) => {
		if (owner && person.id !== me) return;
		const node = el("button", "chip chip-danger", owner ? "Leave" : "Remove");
		if (!owner) node.setAttribute("aria-label", `Remove ${person.name}`);
		node.onclick = () => remove(person);
		return node;
	};
	list.replaceChildren(
		row(owner ?? { id: me, name: state.me.profile?.name ?? "Owner" }, "Owner"),
		...members.map((person) => row(person, person.email, button(person))),
		...invites.map((invite) => {
			const actions = el("span", "person-actions");
			const copy = el("button", "chip", "Copy link");
			copy.onclick = async () => { if (!await copyInvitation(invite.id)) error.textContent = `Couldn’t copy. The link is ${invitationLink(invite.id)}`; };
			const cancel = el("button", "icon-btn");
			cancel.title = "Take back the invitation";
			cancel.setAttribute("aria-label", `Take back the invitation for ${invite.email}`);
			cancel.append(icon("x"));
			cancel.onclick = () => withdraw(invite);
			actions.append(copy, cancel);
			const node = row({ name: invite.email }, "Invited", actions);
			node.classList.add("invited");
			return node;
		}),
	);
	form.hidden = !!owner || archived;
	$("people-help").hidden = !owner;
	$("people-help").textContent = owner ? `Ask ${owner.name} to invite someone.` : "";
}

form.onsubmit = async (event) => {
	event.preventDefault();
	const project = managing;
	const button = form.querySelector("button");
	error.textContent = "";
	button.disabled = true;
	try {
		const address = email.value.trim();
		const saved = await api("POST", `/projects/${project.id}/members`, { email: address });
		peopleHooks.changed(project, saved);
		if (managing !== project) return;
		form.reset();
		paint();
		const invite = saved.invites.find((item) => item.email === address.toLowerCase());
		const copied = invite && await copyInvitation(invite.id);
		$("people-note").textContent = `${copied ? "Link copied. Send it" : "Copy the link and send it"} to ${invite?.email ?? address}. Only that address can join with it.`;
	} catch (err) {
		if (managing === project) error.textContent = err.message;
	} finally {
		button.disabled = false;
	}
};
form.oninput = () => { error.textContent = ""; };

async function withdraw(invite) {
	const project = managing;
	error.textContent = $("people-note").textContent = "";
	list.inert = true;
	try {
		await api("DELETE", `/projects/${project.id}/invites/${invite.id}`);
		peopleHooks.changed(project, { ...project, invites: project.invites.filter((other) => other !== invite) });
		if (managing === project) paint();
	} catch (err) {
		if (managing === project) error.textContent = err.message;
	} finally {
		list.inert = false;
	}
}

async function remove(person) {
	const project = managing;
	const leaving = !!project.owner;
	const ok = await confirmAction({
		title: leaving ? `Leave ${project.name}?` : `Remove ${person.name}?`,
		text: leaving
			? "Your sessions stay yours, private and outside the project. Work that is running stops, and your schedules in this project turn off."
			: `${person.name} loses this project and everything shared in it. Their own sessions stay theirs, outside the project.`,
		ok: leaving ? "Leave project" : "Remove",
	});
	if (!ok) return;
	error.textContent = "";
	list.inert = true;
	try {
		await api("DELETE", `/projects/${project.id}/members/${person.id}`);
		if (leaving) {
			dialog.close();
			peopleHooks.left(project);
		} else {
			peopleHooks.changed(project, { ...project, members: project.members.filter((other) => other.id !== person.id) });
			if (managing === project) paint();
		}
	} catch (err) {
		if (managing === project) error.textContent = err.message;
	} finally {
		list.inert = false;
	}
}
