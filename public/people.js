// The people in a project. Its owner adds and removes them, and anyone else can leave.
import { api } from "./api.js";
import { state } from "./state.js";
import { $, el, icon, confirmAction } from "./ui.js";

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
	paint();
	dialog.showModal();
}

function paint() {
	const { name, owner, members = [], archived } = managing;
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
	);
	form.hidden = !!owner || archived;
	$("people-help").hidden = !owner;
	$("people-help").textContent = owner ? `Ask ${owner.name} to add someone.` : "";
}

form.onsubmit = async (event) => {
	event.preventDefault();
	const project = managing;
	const button = form.querySelector("button");
	error.textContent = "";
	button.disabled = true;
	try {
		peopleHooks.changed(project, await api("POST", `/projects/${project.id}/members`, { email: email.value.trim() }));
		if (managing !== project) return;
		form.reset();
		paint();
	} catch (err) {
		if (managing === project) error.textContent = err.message;
	} finally {
		button.disabled = false;
	}
};
form.oninput = () => { error.textContent = ""; };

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
