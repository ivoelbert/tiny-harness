// A workflow's run, as its session shows it: one line from top to bottom. Every step has a head that says who does it,
// a question has its answers, and a run that stopped has a way to go on.
import { api } from "./api.js";
import { state } from "./state.js";
import { el, icon, toast } from "./ui.js";
import { whoMark } from "./map.js";
import { whenText } from "./schedules.js";

export function stepHead({ who, label, text, part }) {
	const head = el("section", "run-step"), title = el("h3");
	title.append(el("small", "", [label, part && `${part.item}, ${part.k} of ${part.n}`].filter(Boolean).join(" · ")), text);
	head.append(whoMark(who), title);
	return head;
}

export const waitLine = ({ until }) => {
	const line = el("p", "note");
	line.append(icon("clock"), el("span", "", `Goes on ${whenText(until)}`));
	return line;
};

// What each agent of a step found. A click opens its conversation.
export function laneRows({ lanes }, openThread) {
	const rows = el("div", "lane-rows");
	for (const { name, thread, ok, text } of lanes) {
		const row = el("button");
		row.type = "button";
		// The first line says enough here.
		const said = (text ?? "").split("\n").find((line) => line.trim())?.replace(/[*_`#]+/g, "").trim();
		row.append(ok ? whoMark("agent") : el("span", "run-mark failed"), el("strong", "cut", name), el("span", "cut", said || (ok ? "Done" : "Didn’t finish")), icon("chevron-right", "icon-sm"));
		row.addEventListener("click", () => openThread(thread));
		rows.append(row);
	}
	return rows;
}

const answer = (session, body) => api("POST", `/sessions/${session.id}/workflow`, body);

// One button for each way. A way that goes back first asks what should be different.
export function questionCard(session, { request, paths }) {
	const card = el("div", "decide"), row = el("div");
	card.dataset.request = request;
	const send = async (pick, note) => {
		for (const button of card.querySelectorAll("button")) button.disabled = true;
		try {
			await answer(session, { request, pick, ...(note && { note }) });
		} catch (error) {
			toast(error.message, "alert");
			for (const button of card.querySelectorAll("button")) button.disabled = false;
		}
	};
	const ask = (label) => {
		const field = el("textarea"), foot = el("div"), go = el("button", "btn btn-primary", "Send"), back = el("button", "btn btn-ghost", "Cancel");
		field.placeholder = "What should be different?";
		field.maxLength = 4000;
		field.setAttribute("aria-label", field.placeholder);
		go.type = back.type = "button";
		go.disabled = true;
		field.addEventListener("input", () => { go.disabled = !field.value.trim(); });
		go.addEventListener("click", () => send(label, field.value.trim()));
		back.addEventListener("click", () => card.replaceChildren(row));
		foot.append(go, back);
		card.replaceChildren(field, foot);
		field.focus();
	};
	paths.forEach(({ label, note }, i) => {
		const button = el("button", i ? "btn btn-secondary" : "btn btn-primary", label);
		button.type = "button";
		button.addEventListener("click", () => (note ? ask(label) : send(label)));
		row.append(button);
	});
	card.append(row);
	return card;
}

export function settleQuestion(log, { request, pick, note, by }) {
	const card = log.querySelector(`.decide[data-request="${CSS.escape(request)}"]`);
	if (!card) return;
	const row = el("div");
	row.append(el("span", "way", pick));
	if (by && by.id !== state.me?.id) row.append(el("span", "note-by", by.name));
	card.replaceChildren(row, ...(note ? [el("p", "", note)] : []));
}

// Does the step that failed again and goes on from there.
export function continueButton(session) {
	const button = el("button", "btn btn-secondary flow-continue", "Try this step again");
	button.type = "button";
	button.addEventListener("click", async () => {
		button.disabled = true;
		try {
			await answer(session, { resume: true });
		} catch (error) {
			toast(error.message, "alert");
			button.disabled = false;
		}
	});
	return button;
}
