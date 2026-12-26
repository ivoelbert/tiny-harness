// What a new session still needs: a plan, GitHub, and the services its project uses. The welcome lists them in one
// card until each is connected or put off.
import { state, readySteps, planFor, connected } from "./state.js";
import { $, el, icon, toast } from "./ui.js";
import { planStep } from "./plans.js";
import { MARKS, connectService, domainOf, projectServers, serverHooks, startOAuth } from "./connections.js";

const SERVICES = { slack: "Read and write Slack as you" };
const card = $("ready");
let painted;
let returned = false;

// What someone put off, by project, on this browser. A service the project adds later is asked for again.
const key = () => `later:${state.me.id}`;
const saved = () => JSON.parse(localStorage.getItem(key()) ?? "{}");
const later = () => saved()[state.project?.id ?? ""] ?? [];
function putOff(names) {
	localStorage.setItem(key(), JSON.stringify({ ...saved(), [state.project?.id ?? ""]: names }));
	renderReady();
}

const steps = () => readySteps(state.project, { planned: connected(planFor(state.current.model)), account: state.servers, servers: state.project && projectServers(state.project.id) });

// The first thing this session can't do without. The composer asks before it sends.
export const missingGithub = () => !state.current.id && steps().some((step) => step.name === "github" && step.required && !step.done);
export function nudgeReady() {
	card.scrollIntoView({ block: "nearest" });
	card.classList.remove("shake");
	void card.offsetWidth;
	card.classList.add("shake");
	card.querySelector("[data-step=github] button")?.focus({ preventScroll: true });
}

function describe(step) {
	const { project } = state;
	if (step.name === "plan") return { mark: "spark", ...planStep() };
	if (step.name === "github") return {
		mark: "github", title: "GitHub", action: "Connect", open: (button) => startOAuth(button, "github", project?.id),
		text: project ? `Clone ${project.repo}, push and open pull requests as you` : "Find your repositories, push and open pull requests as you",
	};
	return {
		mark: MARKS[step.name], title: step.title, action: "Connect", open: (button) => connectService(button, step, project),
		text: SERVICES[step.name] ?? domainOf(step.url),
	};
}

export function renderReady() {
	const { project, current, me } = state;
	// An invitation comes first: what to connect depends on the project it opens.
	const shown = me && state.view === "session" && !current.id && !!planFor(current.model) && (project || !me.invitations?.length);
	const all = shown ? steps() : [];
	if (returned && all.length && all.every((step) => step.done !== undefined)) {
		returned = false;
		if (all.every((step) => step.done)) toast("Everything is connected");
	}
	const put = shown ? later() : [];
	const waiting = all.filter((step) => step.done === false && !put.includes(step.name));
	card.hidden = !waiting.length;
	const off = card.hidden ? all.filter((step) => step.done === false) : [];
	const chip = $("ready-chip");
	chip.hidden = !off.length || current.sending;
	chip.lastElementChild.textContent = off.length === 1 ? `Connect ${describe(off[0]).title}` : `${off.length} to connect`;
	const rows = card.hidden ? [] : all.map((step) => ({ ...step, ...describe(step), done: step.done }));
	// Redrawing would take the focus and a button that is already opening a sign-in.
	const now = JSON.stringify([project?.id, rows]);
	if (painted === now) return;
	painted = now;
	card.replaceChildren();
	if (card.hidden) return;
	const skippable = !rows.some((row) => row.required && !row.done);
	if (rows.length > 1 || skippable) {
		const head = el("header", "ready-head");
		head.append(el("strong", "", "Connect to get started"));
		if (rows.length > 1) head.append(el("span", "", `${rows.filter((row) => row.done).length} of ${rows.length}`));
		if (skippable) {
			const skip = el("button", "chip chip-dim", "Not now");
			skip.type = "button";
			skip.onclick = () => putOff(rows.filter((row) => !row.done).map((row) => row.name));
			head.append(skip);
		}
		card.append(head);
	}
	const next = rows.find((row) => row.done === false);
	for (const row of rows) {
		const node = el("div", "ready-step");
		node.dataset.step = row.name;
		const mark = el("span", "connect-mark");
		mark.setAttribute("aria-hidden", "true");
		mark.append(row.mark ? icon(row.mark) : row.title.slice(0, 1).toUpperCase());
		const text = el("span", "connect-text");
		text.append(el("strong", "", row.title), el("span", "", row.text));
		node.append(mark, text);
		if (row.done) node.append(el("span", "badge badge-ok", "Connected"));
		else if (row.done === false) {
			const button = el("button", `btn ${row === next ? "btn-primary" : "btn-secondary"}`, row.action);
			button.type = "button";
			if (row.title !== row.action) button.setAttribute("aria-label", row.title.startsWith(row.action) ? row.title : `${row.action} ${row.title}`);
			button.onclick = () => void open(button, row);
			node.append(button);
		}
		card.append(node);
	}
}

async function open(button, row) {
	const label = button.textContent;
	if (row.name === "plan") return row.open();
	button.disabled = true;
	button.replaceChildren(el("span", "spinner"), el("span", "", "Opening"));
	try {
		await row.open(button);
	} catch (error) {
		toast(error.message, "alert");
		button.disabled = false;
		button.textContent = label;
	}
}

// Back from connecting something. The card shows it, but once nothing is left there is no card, so say so.
export function connectedReady() {
	returned = true;
	renderReady();
}

$("ready-chip").onclick = () => {
	putOff([]);
	card.querySelector("button")?.focus();
};
serverHooks.changed = renderReady;
