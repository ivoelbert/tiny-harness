import { api } from "./api.js";
import { $, el, icon, confirmAction, showPage } from "./ui.js";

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
	if (!dialog.open) showPage(dialog);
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

	function render({ accounts, revision }) {
		const submit = (action, email) => request({ action, email, revision });
		const form = el("form");
		const send = el("button", "btn btn-primary", "Invite");
		form.append(input, send);
		form.onsubmit = event => {
			event.preventDefault();
			void submit("invite", input.value);
		};
		const note = el("div", "invite-link");
		const copy = el("button", "copy");
		const label = el("span", "", "Copy link");
		copy.append(icon("copy"), label);
		copy.onclick = async () => {
			try {
				await navigator.clipboard.writeText(location.origin + "/");
				label.textContent = "Copied";
				setTimeout(() => label.textContent = "Copy link", 2000);
			} catch {
				copy.replaceWith(el("code", "", location.origin + "/"));
			}
		};
		note.append(el("p", "sheet-lede", "No email is sent. Share the link to sign in."), copy);
		const previous = el("details", "sub");
		const summary = el("summary");
		summary.append(icon("chevron-right"), "Past access");
		previous.append(summary);
		const rows = el("div");
		for (const { state, email, pending } of accounts) {
			const row = el("div", "invitation");
			const info = el("div");
			const status = pending ? "Access removed. Cleanup is still in progress." : state[0].toUpperCase() + state.slice(1);
			info.append(el("span", "", email), el("p", pending ? "sheet-lede pending" : "sheet-lede", status));
			row.append(info);
			(state === "revoked" && !pending ? previous : rows).append(row);
			if (state === "owner") continue;
			const active = state === "active";
			const label = pending ? "Retry" : state === "revoked" ? "Reinvite" : active ? "Revoke" : "Cancel";
			const button = el("button", "btn btn-ghost", label);
			button.setAttribute("aria-label", label + " " + email);
			button.onclick = async () => {
				if (pending) return submit("retry", email);
				if (state === "revoked") return submit("invite", email);
				const ok = await confirmAction({
					title: active ? "Revoke access?" : "Cancel invitation?",
					text: email + (active ? " will be signed out on all devices. Work will stop and schedules will turn off. Saved work stays." : " will lose access."),
					ok: active ? "Revoke" : "Cancel invitation",
				});
				if (ok && dialog.open && notice.isConnected) await submit("revoke", email);
			};
			row.append(button);
		}
		body.replaceChildren(form, note, notice, rows);
		if (previous.childElementCount > 1) body.append(previous);
		if (document.activeElement === body) input.focus();
	}
}
