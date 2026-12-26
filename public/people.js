// The people in a project and what each can do. Admins manage them, and anyone but the owner can leave.
import { api } from "./api.js";
import { state, canManage } from "./state.js";
import { $, el, icon, confirmAction, anchorPopover } from "./ui.js";
import { invitationLink } from "./join.js";

export const peopleHooks = {};
const dialog = $("people");
const list = $("people-list");
const form = $("people-form");
const { email } = form.elements;
const invite = form.querySelector(".btn");
const note = $("people-note");
const menu = $("role-menu");
let managing;

const ROLES = {
	developer: { name: "Developer", can: "Starts and shares their own sessions" },
	admin: { name: "Admin", can: "Also manages settings, secrets and people" },
};
let joining = "developer";

export function openPeople(project) {
	managing = project;
	form.reset();
	chooseJoining("developer");
	say();
	paint();
	dialog.showModal();
}

// One line under the field holds what inviting does, what just happened, or what went wrong, so the list stays put.
function say(text = managing && canManage(managing) && !managing.archived ? "You get a link to send. Only that address can use it." : "", failed = false) {
	note.textContent = text;
	note.classList.toggle("failed", failed);
}
const fail = (project, err) => { if (managing === project) say(err.message, true); };

async function copyInvitation(id) {
	try {
		await navigator.clipboard.writeText(invitationLink(id));
		return true;
	} catch {
		return false;
	}
}

// ---- Roles ----

function label(chip, role) {
	chip.replaceChildren(ROLES[role].name, icon("chevron-down", "icon-sm"));
}

function chooseJoining(role) {
	joining = role;
	label($("invite-role"), role);
	$("invite-role").setAttribute("aria-label", `Invite as ${ROLES[role].name}`);
}

// One menu serves every role on the sheet: what each can do, the one chosen, and how to take the person out.
let opener;
anchorPopover(menu, () => opener, "end");
function openRoles(chip, chosen, choose, out) {
	if (menu.matches(":popover-open")) return menu.hidePopover();
	const pick = (run) => () => {
		menu.hidePopover();
		run();
	};
	opener = chip;
	menu.setAttribute("aria-label", chip.getAttribute("aria-label"));
	menu.replaceChildren(...Object.entries(ROLES).map(([role, { name, can }]) => {
		const item = el("button", "menu-item");
		item.type = "button";
		item.setAttribute("role", "menuitemradio");
		item.setAttribute("aria-checked", String(role === chosen));
		const text = el("span", "option-text");
		text.append(el("span", "", name), el("small", "", can));
		item.append(text, el("span", "option-check"));
		item.onclick = pick(() => { if (role !== chosen) choose(role); });
		return item;
	}));
	if (out) {
		const item = el("button", "menu-item danger", out.label);
		item.type = "button";
		item.setAttribute("role", "menuitem");
		item.onclick = pick(out.run);
		menu.append(el("div", "menu-sep"), item);
	}
	menu.showPopover();
	menu.querySelector('[aria-checked="true"]').focus();
}
$("invite-role").onclick = ({ currentTarget }) => openRoles(currentTarget, joining, chooseJoining);
menu.onkeydown = (event) => {
	const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
	if (event.key === "Tab") return menu.hidePopover();
	if (!step) return;
	event.preventDefault();
	const items = [...menu.querySelectorAll(".menu-item")];
	items.at((items.indexOf(document.activeElement) + step) % items.length).focus();
};
// A click beside the menu closes the menu, and only the next one closes the sheet.
let covered = false;
dialog.addEventListener("pointerdown", () => { covered = menu.matches(":popover-open"); }, true);
dialog.addEventListener("click", (event) => {
	if (covered && event.target === dialog) event.stopImmediatePropagation();
}, true);

// ---- The list ----

function paint() {
	const { name, owner, members = [], invites = [], archived } = managing;
	$("people-title").textContent = `${name} · people`;
	const { id: me, profile } = state.me, manage = canManage(managing);
	const focused = list.contains(document.activeElement) && document.activeElement.dataset.of;
	const row = (person, detail, role) => {
		const node = el("div", "person-row");
		const text = el("span", "option-text");
		const title = el("span", "cut", person.name);
		if (person.id === me) title.append(el("span", "person-you", "you"));
		text.append(title);
		if (detail) text.append(typeof detail === "string" ? el("small", "cut", detail) : detail);
		node.append(el("span", person.id === me ? "person-mark mine" : "person-mark", person.name.slice(0, 1).toUpperCase()), text, role);
		return node;
	};
	const fact = (text) => el("span", "person-role", text);
	const choice = (person, about, choose, out) => {
		const chip = el("button", "chip role-chip");
		chip.type = "button";
		chip.dataset.of = person.id;
		chip.setAttribute("aria-haspopup", "menu");
		chip.setAttribute("aria-label", `${about}: ${ROLES[person.role].name}`);
		label(chip, person.role);
		chip.onclick = () => openRoles(chip, person.role, choose, out);
		return chip;
	};
	list.classList.toggle("managed", manage);
	list.replaceChildren(
		row(owner ?? { id: me, name: profile?.name ?? "Owner" }, owner ? owner.email : profile?.email, fact("Owner")),
		// Nobody changes their own role, so an admin can't lose it by a slip.
		...members.map((person) => row(person, person.email, !manage || person.id === me ? fact(ROLES[person.role].name)
			: choice(person, `Role of ${person.name}`, (role) => changeRole(person, role), { label: "Remove from project", run: () => remove(person) }))),
		...invites.map((waiting) => {
			const detail = el("small", "", "Invited · ");
			const copy = el("button", "link-btn", "Copy link");
			copy.type = "button";
			copy.setAttribute("aria-label", `Copy the invitation link for ${waiting.email}`);
			copy.onclick = async () => {
				if (!await copyInvitation(waiting.id)) return say(`Couldn’t copy. The link is ${invitationLink(waiting.id)}`, true);
				copy.textContent = "Copied";
				setTimeout(() => { copy.textContent = "Copy link"; }, 2000);
			};
			detail.append(copy);
			const node = row({ name: waiting.email }, detail, choice(waiting, `Role of ${waiting.email}`, (role) => changeInvite(waiting, role),
				{ label: "Take back invitation", run: () => withdraw(waiting) }));
			node.classList.add("invited");
			return node;
		}),
	);
	if (focused) list.querySelector(`[data-of="${CSS.escape(focused)}"]`)?.focus();
	form.hidden = !manage || archived;
	invite.disabled = !email.value.trim();
	$("people-foot").hidden = !owner;
	$("people-foot").firstElementChild.textContent = manage ? "" : "Admins invite people and set up the project.";
}
$("leave-project").onclick = () => remove(managing.members.find((person) => person.id === state.me.id));

form.onsubmit = async (event) => {
	event.preventDefault();
	const project = managing;
	if (invite.disabled) return;
	invite.disabled = true;
	try {
		const address = email.value.trim();
		const saved = await api("POST", `/projects/${project.id}/members`, { email: address, role: joining });
		peopleHooks.changed(project, saved);
		if (managing !== project) return;
		form.reset();
		paint();
		const sent = saved.invites.find((item) => item.email === address.toLowerCase());
		const copied = sent && await copyInvitation(sent.id);
		if (managing === project) say(`${copied ? "Link copied. Send it" : "Copy the link below and send it"} to ${sent?.email ?? address}.`);
	} catch (err) {
		fail(project, err);
	} finally {
		invite.disabled = !email.value.trim();
	}
};
form.oninput = () => {
	invite.disabled = !email.value.trim();
	say();
};

// A choice shows at once. A refusal puts back only that person's role, as others may have changed meanwhile.
async function choose(key, id, role, send) {
	const project = managing;
	const set = (value) => {
		peopleHooks.changed(project, { ...project, [key]: project[key]?.map((other) => other.id === id ? { ...other, role: value } : other) });
		if (managing === project) paint();
	};
	const before = project[key].find((other) => other.id === id).role;
	say();
	set(role);
	try {
		await send(project);
	} catch (err) {
		set(before);
		fail(project, err);
	}
}
const changeRole = ({ id }, role) => choose("members", id, role, (project) => api("PUT", `/projects/${project.id}/members/${id}`, { role }));
// Inviting the same address again keeps its link and changes what they join as.
const changeInvite = ({ id, email: address }, role) => choose("invites", id, role, (project) => api("POST", `/projects/${project.id}/members`, { email: address, role }));

async function withdraw(waiting) {
	const project = managing;
	say();
	list.inert = true;
	try {
		await api("DELETE", `/projects/${project.id}/invites/${waiting.id}`);
		peopleHooks.changed(project, { ...project, invites: project.invites.filter((other) => other.id !== waiting.id) });
		if (managing === project) paint();
	} catch (err) {
		fail(project, err);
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
	say();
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
		fail(project, err);
	} finally {
		list.inert = false;
	}
}
