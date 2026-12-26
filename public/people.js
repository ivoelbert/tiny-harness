// The people in a project and what each can do. Admins manage them, and anyone but the owner can leave.
import { api } from "./api.js";
import { state, canManage } from "./state.js";
import { $, el, icon, confirmAction, toast } from "./ui.js";
import { invitationLink } from "./join.js";

export const peopleHooks = {};
const dialog = $("people");
const list = $("people-list");
const form = $("people-form");
const { email, role: joining } = form.elements;
const error = $("people-error");
let managing;

const ROLES = { developer: "Developer", admin: "Admin" };
joining.append(...Object.entries(ROLES).map(([value, label]) => new Option(label, value)));

export function openPeople(project) {
	managing = project;
	form.reset();
	error.textContent = "";
	$("people-note").textContent = "";
	paint();
	dialog.showModal();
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
	const me = state.me.id, manage = canManage(managing);
	const row = (person, detail, ...actions) => {
		const node = el("div", "person-row");
		const text = el("span", "option-text grow");
		text.append(el("span", "cut", person.id === me ? `${person.name} (you)` : person.name), el("small", "cut", detail));
		node.append(el("span", "person-mark", person.name.slice(0, 1).toUpperCase()), text);
		node.append(...actions.filter(Boolean));
		return node;
	};
	// Nobody changes their own role, so an admin can't lose it by a slip.
	const role = (person) => {
		if (!manage || person.id === me) return el("span", "person-role", ROLES[person.role]);
		const node = el("select", "person-role");
		node.setAttribute("aria-label", `Role of ${person.name}`);
		node.append(...Object.entries(ROLES).map(([value, label]) => new Option(label, value, false, value === person.role)));
		node.onchange = () => changeRole(person, node.value);
		return node;
	};
	const button = (person) => {
		if (person.id === me) {
			const node = el("button", "chip chip-danger", "Leave");
			node.onclick = () => remove(person);
			return node;
		}
		if (!manage) return;
		const node = el("button", "icon-btn");
		node.title = `Remove ${person.name}`;
		node.setAttribute("aria-label", node.title);
		node.append(icon("x"));
		node.onclick = () => remove(person);
		return node;
	};
	list.replaceChildren(
		row(owner ?? { id: me, name: state.me.profile?.name ?? "Owner" }, "Owner"),
		...members.map((person) => row(person, person.email, role(person), button(person))),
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
			const node = row({ name: invite.email }, `Invited as ${ROLES[invite.role].toLowerCase()}`, actions);
			node.classList.add("invited");
			return node;
		}),
	);
	form.hidden = !manage || archived;
	$("people-help").textContent = manage ? "" : "An admin can invite people and change roles.";
}

form.onsubmit = async (event) => {
	event.preventDefault();
	const project = managing;
	const button = form.querySelector("button");
	error.textContent = "";
	button.disabled = true;
	try {
		const address = email.value.trim();
		const saved = await api("POST", `/projects/${project.id}/members`, { email: address, role: joining.value });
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

async function changeRole(person, role) {
	const project = managing;
	error.textContent = $("people-note").textContent = "";
	list.inert = true;
	try {
		await api("PUT", `/projects/${project.id}/members/${person.id}`, { role });
		peopleHooks.changed(project, { ...project, members: project.members.map((other) => other.id === person.id ? { ...other, role } : other) });
	} catch (err) {
		if (managing === project) error.textContent = err.message;
	} finally {
		// A refusal puts the old role back.
		if (managing === project) paint();
		list.inert = false;
	}
}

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
	const leaving = person.id === state.me.id;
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
