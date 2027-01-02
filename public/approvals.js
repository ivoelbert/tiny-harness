// What a service asks before it does what the agent wants, such as Gmail before it sends an email. The question, the
// preview and the answers are the service's own words. Only the session's owner can answer.
import { api } from "./api.js";
import { markOf } from "./connections.js";
import { render } from "./markdown.js";
import { $, el, icon, anchorPopover, toast } from "./ui.js";

export function approvalCard(session, event) {
	const cards = (session.approvals ??= new Map());
	const { request, server, title, tool, message, question, choices } = event;
	if (typeof request !== "string" || !Array.isArray(choices) || cards.has(request)) return;
	const card = el("div", "proposal approval");
	const head = el("p", "proposal-kind");
	head.append(markOf({ name: server, title }), el("span", "", `${title} · ${sayTool(tool)}`));
	const body = el("div", "proposal-prompt approval-body");
	render(body, message);
	const foot = el("div", "proposal-foot");
	foot.setAttribute("aria-live", "polite");
	const info = { session, request, foot };
	cards.set(request, info);
	const button = (choice, className) => {
		const node = el("button", `btn ${className}`, choice.label);
		node.type = "button";
		node.onclick = () => answer(info, choice);
		return node;
	};
	const [once, ...always] = choices.filter((choice) => choice.allows);
	foot.append(button(once, "btn-primary"), ...choices.filter((choice) => !choice.allows).map((choice) => button(choice, "btn-secondary")), ...(always.length ? [more(info, always)] : []));
	card.append(head, el("p", "proposal-name", question), ...(message ? [body] : []), foot);
	return card;
}

// "send_message" reads "Send message".
const sayTool = (tool) => { const words = String(tool).replaceAll("_", " "); return words.slice(0, 1).toUpperCase() + words.slice(1); };

// The answers that also count for later calls.
function more(info, choices) {
	const wrap = el("span", "approval-more");
	const open = el("button", "btn btn-ghost", "Always allow");
	const menu = el("div", "menu menu-wide");
	open.type = "button";
	open.append(icon("chevron-down", "icon-sm"));
	open.setAttribute("aria-haspopup", "menu");
	menu.popover = "auto";
	open.popoverTargetElement = menu;
	anchorPopover(menu, open);
	for (const choice of choices) {
		const item = el("button", "menu-item", choice.label);
		item.type = "button";
		item.onclick = () => { menu.hidePopover(); void answer(info, choice); };
		menu.append(item);
	}
	wrap.append(open, menu);
	return wrap;
}

async function answer(info, { value }) {
	const { session, request, foot } = info;
	if (info.busy || info.answered) return;
	info.busy = foot.inert = true;
	try {
		settleApproval(session, await api("POST", `/sessions/${session.id}/approval`, { request, choice: value }));
	} catch (error) {
		if (info.answered) return;
		if (error.status === 409) foot.replaceChildren(error.message);
		else toast(error.message, "alert");
	} finally {
		info.busy = foot.inert = false;
	}
}

export function settleApproval(session, { request, label, allowed }) {
	const info = session.approvals?.get(request);
	if (!info || info.answered) return;
	info.answered = true;
	info.foot.replaceChildren(el("span", allowed ? "badge badge-ok" : "", label));
}
