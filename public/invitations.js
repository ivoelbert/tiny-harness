import { api } from "./api.js";
import { $, el, confirmAction } from "./ui.js";

export function openInvitations() {
	const dialog = $("invitations");
	const body = $("invitation-list");
	const notice = el("div");
	notice.hidden = true;
	const input = el("input");
	input.type = "email";
	input.placeholder = "name@example.com";
	input.setAttribute("aria-label", "Email address");
	input.required = true;
	input.maxLength = 254;
	const loading = el("p", "sheet-lede loading", "Loading invitations…");
	body.replaceChildren(loading, notice);
	if (!dialog.open) dialog.showModal();
	void request();

	async function request(change) {
		notice.hidden = true;
		const controls = body.querySelectorAll("button, input");
		for (const control of controls) control.disabled = true;
		try {
			const list = await api(change ? "POST" : "GET", "/invitations", change);
			if (!dialog.open || !notice.isConnected) return;
			if (change?.action === "invite" && change.email === input.value) input.value = "";
			render(list);
		} catch (error) {
			if (!dialog.open || !notice.isConnected) return;
			loading.remove();
			const retry = el("button", "btn btn-secondary", "Refresh");
			retry.onclick = () => request();
			notice.replaceChildren(el("p", "problem", error.message), retry);
			notice.hidden = false;
			body.scrollTop = 0;
		} finally {
			for (const control of controls) control.disabled = false;
		}
	}

	function render({ accounts, revision, managed }) {
		const submit = (action, email) => request({ action, email, revision });
		const form = el("form");
		const send = el("button", "btn btn-primary", managed ? "Invite" : "Import invitations");
		if (managed) form.append(input);
		form.append(send);
		form.onsubmit = event => {
			event.preventDefault();
			void submit(managed ? "invite" : "migrate", input.value);
		};
		const note = el("p", "sheet-lede", managed
			? "No email is sent. Share the app link and ask them to sign in with this verified address."
			: "Import existing invitations once. Future changes to ALLOWED_EMAILS will have no effect.");
		const rows = el("div");
		for (const { state, email, pending } of accounts) {
			const row = el("div", "invitation");
			const info = el("div");
			const status = pending ? "Revoked · Cleanup pending" : state[0].toUpperCase() + state.slice(1);
			info.append(el("code", "", email), el("p", pending ? "sheet-lede pending" : "sheet-lede", status));
			row.append(info);
			rows.append(row);
			if (!managed || state === "owner") continue;
			const active = state === "active";
			const label = pending ? "Retry" : state === "revoked" ? "Reinvite" : active ? "Revoke" : "Cancel";
			const button = el("button", "btn btn-ghost", label);
			button.setAttribute("aria-label", label + " " + email);
			button.onclick = async () => {
				if (pending) return submit("retry", email);
				if (state === "revoked") return submit("invite", email);
				const ok = await confirmAction({
					title: active ? "revoke access?" : "cancel invitation?",
					text: email + (active ? " will be signed out on all devices. Work will stop and schedules will turn off. Saved work stays." : " will lose access."),
					ok: active ? "Revoke" : "Cancel invitation",
				});
				if (ok && dialog.open && notice.isConnected) await submit("revoke", email);
			};
			row.append(button);
		}
		body.replaceChildren(note, form, notice, rows);
		if (managed && document.activeElement === body) input.focus();
	}
}
