// The map of a workflow: what starts it, its steps from top to bottom, the ways it can go, and the way one run went.
// The steps come from the Worker (src/workflows.ts). This file only draws them, for the card that proposes a
// workflow, the workflow's page, and the head of each step in a run.
import { el, icon } from "./ui.js";

// Who does a step, as a mark: the agent's triangle, the person's circle, or the sign of what a command reaches.
const SIGNS = { github: "github", slack: "slack", calendar: "calendar", wait: "clock", command: "terminal" };
export function whoMark(who) {
	const mark = el("span", `who who-${who}`);
	if (who === "agent" || who === "together") mark.append(el("i", "tri"));
	else if (who === "you") mark.append(el("i", "circle"));
	else mark.append(icon(SIGNS[who] ?? "plug"));
	mark.setAttribute("aria-hidden", "true");
	return mark;
}

const wire = (className = "") => el("i", `wire ${className}`.trim());

// One step. What an agent is told and what a command runs open on a click, so nobody approves what they can't read.
function node(id, step, mark) {
	const cell = el("div", "cell");
	cell.dataset.n = id;
	const detail = step.prompt ?? step.command;
	const box = el(detail ? "button" : "div", "node");
	const text = el("span", "node-text");
	const label = el("small", "", step.label ?? "Agent");
	if (mark) label.append(el("span", "agenda-today", mark));
	text.append(label, el("b", "", step.text));
	box.append(whoMark(step.who ?? "agent"), text);
	if (detail) howOf(box, text, detail, step.command ? "The command it runs" : "What the agent is told", !!step.command);
	cell.append(wire(), box);
	return cell;
}
function howOf(box, text, detail, title, mono) {
	box.type = "button";
	box.title = title;
	box.setAttribute("aria-expanded", "false");
	text.append(el("span", mono ? "node-how mono" : "node-how", detail));
	box.append(icon("chevron-down", "icon-sm node-chev"));
	box.addEventListener("click", () => open(box, box.ariaExpanded !== "true"));
}
const open = (box, on) => {
	box.ariaExpanded = String(on);
	box.classList.toggle("open", on);
};

// The lines from one point to each of `n` ways, or from those in `ends` back to one.
const SVG = "http://www.w3.org/2000/svg";
function curves(n, ends, down) {
	const svg = document.createElementNS(SVG, "svg");
	svg.setAttribute("class", "curves");
	svg.setAttribute("viewBox", `0 0 ${n * 100} 30`);
	svg.setAttribute("preserveAspectRatio", "none");
	svg.setAttribute("aria-hidden", "true");
	for (const i of ends) {
		const x = i * 100 + 50, middle = n * 50, line = document.createElementNS(SVG, "path");
		line.dataset.lane = String(i);
		line.setAttribute("d", down ? `M${middle} 0C${middle} 20 ${x} 10 ${x} 30` : `M${x} 0C${x} 20 ${middle} 10 ${middle} 30`);
		svg.append(line);
	}
	return svg;
}

function jump(text, sign) {
	const cell = el("div", "cell"), box = el("span", "jump");
	if (sign) box.append(icon(sign, "icon-sm"));
	box.append(text);
	cell.append(wire(), box);
	return cell;
}

// The ways a step can go, side by side. `after` says what comes below them: more steps, nothing, or the next round.
function split(id, kind, ways, after, draw) {
	const box = el("div", `split ${kind}`), on = [];
	box.dataset.split = id;
	box.style.setProperty("--n", String(ways.length));
	const lanes = el("div", "lanes");
	ways.forEach((way, i) => {
		const ends = way.end || way.back || after === "nothing";
		if (!ends && after === "steps") on.push(i);
		const lane = el("div", ends ? "lane ends" : "lane"), name = el("span", "way", way.label);
		if (way.count) name.append(el("span", "way-n", String(way.count)));
		lane.append(name, ...draw(way, way.back ? "round" : ends ? "nothing" : after));
		if (way.back) lane.append(jump(`Back to “${way.back}”`, "restore"));
		else if (ends && kind === "choice" && !way.steps.at(-1)?.paths) lane.append(jump(way.steps.length ? "Done" : "Ends here"));
		else if (!ends && after === "steps") lane.append(wire("rest"));
		lanes.append(lane);
	});
	if (kind === "together") box.append(wire(), el("span", "split-note", "At the same time"));
	box.append(curves(ways.length, ways.map((_, i) => i), true), lanes);
	if (on.length) box.append(curves(ways.length, on, false));
	return box;
}

function sequence(steps, after, marks, counts, names) {
	return steps.flatMap((step, i) => {
		const below = i < steps.length - 1 ? "steps" : after;
		if (step.kind === "together") return [split(step.id, "together", step.lanes.map((lane) => ({ ...lane, label: lane.name })), below, (lane) => [node(lane.id, { ...lane, label: "Agent" }, marks[step.id])])];
		if (step.kind === "each") {
			const cell = el("div", "cell each-cell"), frame = el("div", "each"), head = el("p", "each-head");
			cell.dataset.n = step.id;
			head.append(icon("retry", "icon-sm"), el("b", "", step.text), el("span", "", "one at a time"), el("span", "each-part"));
			frame.append(head, ...sequence(step.steps, "round", marks, counts, names));
			cell.append(wire(), frame);
			return [cell];
		}
		const own = node(step.id, step, marks[step.id]);
		if (!step.paths) return [own];
		const ways = step.paths.map((path, k) => ({ ...path, back: path.back && names.get(path.back), count: counts[step.id]?.[k] }));
		return [own, split(step.id, "choice", ways, below, (way, next) => sequence(way.steps, next, marks, counts, names))];
	});
}

export const everyStep = (steps) => steps.flatMap((step) => [step, ...(step.paths ?? []).flatMap((path) => everyStep(path.steps)), ...(step.kind === "each" ? everyStep(step.steps) : [])]);

// Ways that would be too narrow to read stand under each other instead.
const WAY = 185;
const widths = new ResizeObserver((entries) => {
	for (const { target, contentRect } of entries) if (contentRect.width) target.classList.toggle("narrow", contentRect.width < Math.max(520, target.ways * WAY));
});

// `marks` names the steps the person hasn't approved before, and `counts` how many runs went each way.
export function drawMap({ steps, starts }, { marks = {}, counts = {} } = {}) {
	const map = el("div", "map"), all = everyStep(steps), first = el("div", "cell"), start = el(starts?.detail ? "button" : "div", "node start"), text = el("span", "node-text");
	text.append(el("small", "", "Starts"), el("b", "", starts?.text ?? "When you run it"));
	start.append(whoMark(starts?.who ?? "you"), text);
	// What it listens to in a service, for whoever wants more than the words for it.
	if (starts?.detail) howOf(start, text, starts.detail, "What it listens to");
	first.append(start);
	map.append(first, ...sequence(steps, "nothing", marks, counts, new Map(all.map((step) => [step.id, step.text]))));
	map.steps = all;
	map.ways = Math.max(1, ...all.map((step) => step.paths?.length ?? step.lanes?.length ?? 1));
	widths.observe(map);
	return map;
}

// Opens every step's prompt or command, or closes them.
export function detailsButton(map) {
	const button = el("button", "chip map-details");
	button.type = "button";
	const paint = (on) => {
		button.replaceChildren(icon("terminal"), on ? "Hide details" : "Show details");
		button.ariaPressed = String(on);
	};
	button.addEventListener("click", () => {
		const on = button.ariaPressed !== "true";
		for (const box of map.querySelectorAll("button.node")) open(box, on);
		paint(on);
	});
	paint(false);
	return button;
}

// Which step a run is at, and what it does there: "failed", "waiting" for the person or a time, or "now".
export const stateAt = (run) => (run.state === "failed" || run.state === "stopped" ? "failed" : run.waits ? "waiting" : "now");
export const asksAt = (steps, run) => !!run.waits && everyStep(steps).find((step) => step.id === run.trace?.now)?.kind === "ask";

const LIT = ["done", "now", "off", "failed", "waiting"];
// Lights the way one run went: dark where it passed, faded where it didn't. Without a run the map is plain again.
export function lightMap(map, run) {
	const trace = run?.trace;
	map.classList.toggle("lit", !!trace);
	for (const part of map.querySelectorAll(LIT.map((name) => `.${name}`).join())) part.classList.remove(...LIT);
	for (const part of map.querySelectorAll(".each-part")) part.textContent = trace?.part ? `${trace.part.k} of ${trace.part.n}` : "";
	if (!trace) return;
	const over = !trace.now, cells = [...map.querySelectorAll("[data-n]")];
	const lanes = new Map(map.steps.flatMap((step) => (step.lanes ?? []).map((lane) => [lane.id, step.id])));
	for (const cell of cells) {
		const id = lanes.get(cell.dataset.n) ?? cell.dataset.n;
		if (id === trace.now) cell.classList.add(lanes.has(cell.dataset.n) && stateAt(run) === "failed" ? "now" : stateAt(run));
		else if (trace.done[id] || (cell.matches(".each-cell") && cell.querySelector(`[data-n="${trace.now}"]`))) cell.classList.add("done");
		else if (over && !cell.matches(".each-cell")) cell.classList.add("off");
	}
	for (const box of map.querySelectorAll(".split")) {
		const id = box.dataset.split, ways = [...box.querySelectorAll(":scope > .lanes > .lane")], together = box.matches(".together");
		const taken = ways.map((_, i) => (together ? !!trace.done[id] || trace.now === id : !!trace.ways[id]?.[i])), decided = taken.some(Boolean);
		ways.forEach((lane, i) => {
			lane.classList.toggle("done", taken[i]);
			if (!taken[i] && (decided || over)) lane.classList.add("off");
		});
		if (together && decided) box.classList.add("done");
		const joined = over || cells.some((cell) => cell.matches(".done, .now, .failed, .waiting") && !box.contains(cell) && box.compareDocumentPosition(cell) & Node.DOCUMENT_POSITION_FOLLOWING);
		box.querySelectorAll(":scope > .curves").forEach((svg, below) => {
			for (const line of [...svg.children]) {
				const i = Number(line.dataset.lane);
				if (taken[i] && (!below || joined)) {
					line.classList.add("done");
					svg.append(line); // Above the others, which start or end at the same point.
				} else if (decided && !taken[i]) line.classList.add("off");
			}
		});
	}
}
