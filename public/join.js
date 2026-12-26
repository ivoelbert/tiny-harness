// Joining a project: what an invitation's link says before and after signing in, and the invitations waiting in the
// app. A link only names an invitation. Joining takes the address it was sent to.
import { api } from "./api.js";
import { state } from "./state.js";
import { $, el, icon, toast } from "./ui.js";

export const joinHooks = {};
const dialog = $("join");
export const invitationIn = (path) => /^\/join\/([\w-]{1,64})$/.exec(path)?.[1];
export const invitationLink = (id) => `${location.origin}/join/${id}`;

// Null when it has ended. Throws when nobody could say.
async function look(id) {
	const response = await fetch(`/auth/invitation/${id}`, { signal: AbortSignal.timeout(8000) });
	if (response.status === 404) return null;
	if (!response.ok) throw new Error("Couldn’t load the invitation. Try again.");
	return response.json();
}

// The sign-in page greets someone who followed a link. Choosing an account there is saying yes.
export async function greet(next) {
	const id = invitationIn(next);
	const invitation = id && await look(id).catch(() => undefined);
	$("signin-title").textContent = invitation ? `join ${invitation.project}` : "sign in to tiny-harness";
	$("signin-lede").textContent = invitation ? `${invitation.by} invited you to work on this project. Sign in with ${invitation.email}.`
		: invitation === null ? "This invitation has ended. Ask whoever sent it for a new one."
		: "Coding agents in the cloud, on your own plan.";
	return invitation ?? undefined;
}
export const agree = (invitation) => sessionStorage.setItem("joining", invitation.id);

export function renderInvitations() {
	const invitations = state.me?.invitations ?? [];
	$("menu").classList.toggle("waiting", invitations.length > 0);
	$("side-invitations").replaceChildren(...invitations.map((invitation) => {
		const row = el("button", "side-invitation");
		row.type = "button";
		row.setAttribute("aria-haspopup", "dialog");
		const text = el("span", "option-text");
		text.append(el("span", "cut", invitation.project), el("small", "cut", `${invitation.by} invited you`));
		row.append(el("span", "person-mark", invitation.by.slice(0, 1).toUpperCase()), text, el("span", "side-join", "Join"));
		row.onclick = () => ask(invitation);
		return row;
	}));
	$("welcome-invitations").hidden = !!state.project;
	$("welcome-invitations").replaceChildren(...invitations.map((invitation, i) => {
		const card = el("div", "connect-card");
		const text = el("span", "connect-text");
		text.append(el("strong", "", `Join ${invitation.project}`), el("span", "", `${invitation.by} invited you to work on this project.`));
		const join = el("button", `btn ${i ? "btn-secondary" : "btn-primary"}`, "Join");
		join.type = "button";
		join.onclick = () => ask(invitation);
		card.append(el("span", "person-mark", invitation.by.slice(0, 1).toUpperCase()), text, join);
		return card;
	}));
}

let asking;
function paint({ title, text, shares = false, accept, decline = false }) {
	$("join-title").textContent = title;
	$("join-text").textContent = text;
	$("join-shares").hidden = !shares;
	$("join-error").textContent = "";
	$("join-decline").hidden = !decline;
	$("join-close").hidden = decline;
	const button = $("join-accept");
	button.hidden = !accept;
	button.disabled = $("join-decline").disabled = false;
	button.textContent = accept?.label ?? "";
	button.onclick = accept?.run;
	if (!dialog.open) dialog.showModal();
}

function ask(invitation) {
	asking = invitation;
	paint({
		title: `Join ${invitation.project}?`, text: `${invitation.by} invited you to this project.`, shares: true, decline: true,
		accept: { label: "Join project", run: () => void accept(invitation.id) },
	});
}

// Opens the invitation a link names. Someone who agreed on the way in goes straight to the project.
export async function openInvitation(id) {
	const agreed = sessionStorage.getItem("joining") === id;
	sessionStorage.removeItem("joining");
	const mine = state.me.invitations?.find((invitation) => invitation.id === id);
	if (mine) return agreed ? accept(id) : ask(mine);
	try {
		const invitation = await look(id);
		if (!invitation) return paint({ title: "This invitation has ended", text: "It was already answered or taken back. Ask whoever sent it for a new one." });
		paint({
			title: "This invitation is for another account", text: `It was sent to ${invitation.email}. You’re signed in as ${state.me.profile?.email}.`,
			accept: { label: "Switch account", run: () => joinHooks.switchAccount(`/join/${id}`) },
		});
	} catch (error) {
		toast(error.message, "alert");
	}
}

function settled(id) {
	state.me.invitations = state.me.invitations.filter((invitation) => invitation.id !== id);
	dialog.close();
	renderInvitations();
}

async function accept(id) {
	$("join-accept").disabled = $("join-decline").disabled = true;
	try {
		const { project } = await api("POST", `/invitation/${id}`);
		settled(id);
		await joinHooks.joined(project);
	} catch (error) {
		if (!dialog.open) return toast(error.message, "alert");
		$("join-error").textContent = error.message;
		$("join-accept").disabled = $("join-decline").disabled = false;
	}
}

$("join-decline").onclick = async () => {
	const { id } = asking;
	$("join-accept").disabled = $("join-decline").disabled = true;
	try {
		await api("DELETE", `/invitation/${id}`);
		settled(id);
		joinHooks.declined();
	} catch (error) {
		$("join-error").textContent = error.message;
		$("join-accept").disabled = $("join-decline").disabled = false;
	}
};
