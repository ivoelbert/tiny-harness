// The track on a workflow's card: its map in one row, with the way a run went. It has a stop for each step at the top
// level, and the ways one can go fan out between two stops. What is inside a way is on the workflow's page (map.js).
// macos/TinyHarness/Places/WorkflowTrack.swift is its twin.
import { el, icon } from "./ui.js";
import { everyStep, stateAt, whoMark } from "./map.js";

const SVG = "http://www.w3.org/2000/svg";
// The height of a way, the middle of a stop's mark, and the width in which the lines part.
const GAP = 30, MID = 14, FAN = 30;
// A long one names its first steps and its last, and counts those between.
const MOST = 6, HEAD = 4;
// Below these widths a stop and a set of ways have no room for words.
const STOP = 112, WAYS = 150;

function fan(n, lanes, out) {
	const svg = document.createElementNS(SVG, "svg"), height = MID * 2 + (n - 1) * GAP;
	svg.setAttribute("class", `fan ${out ? "out" : "in"}`);
	svg.setAttribute("viewBox", `0 0 ${FAN} ${height}`);
	svg.setAttribute("preserveAspectRatio", "none");
	svg.setAttribute("width", String(FAN));
	svg.setAttribute("height", String(height));
	svg.setAttribute("aria-hidden", "true");
	for (const i of lanes) {
		const line = document.createElementNS(SVG, "path"), y = MID + i * GAP, [from, to] = out ? [MID, y] : [y, MID];
		line.dataset.lane = String(i);
		line.setAttribute("d", `M0 ${from}C${FAN * 0.62} ${from} ${FAN * 0.38} ${to} ${FAN} ${to}`);
		svg.append(line);
	}
	return svg;
}

function stop(steps, mark, text) {
	const cell = el("div", "stop"), rail = el("div", "rail"), words = el("p", "", text);
	cell.steps = steps;
	words.append(el("small"));
	rail.append(mark, el("i", "line"));
	cell.append(rail, words);
	return cell;
}

function ways(step, last) {
	const list = step.lanes ? step.lanes.map(({ name }) => ({ label: name, who: "agent" })) : step.paths.map((path) => ({ ...path, who: path.steps[0]?.who }));
	const box = el("div", "ways"), lanes = el("div"), on = [];
	box.step = step;
	list.forEach((way, i) => {
		const lane = el("div", "way-row"), pill = el("span", "pill");
		lane.dataset.lane = String(i);
		pill.append(el("span", "cut", way.label));
		if (way.who) pill.append(whoMark(way.who));
		if (way.back) pill.append(icon("restore", "icon-sm"));
		lane.append(pill);
		if (!way.end && !way.back && !last) {
			on.push(i);
			lane.append(el("i", "line"));
		}
		lanes.append(lane);
	});
	box.append(fan(list.length, list.map((_, i) => i), true), lanes);
	if (on.length) box.append(fan(list.length, on, false));
	return box;
}

const widths = new ResizeObserver((entries) => {
	for (const { target } of entries) {
		const track = target.firstChild, width = target.clientWidth;
		if (!width) continue;
		target.classList.toggle("tight", width < target.least);
		target.classList.remove("dots");
		target.classList.toggle("dots", track.scrollWidth > track.clientWidth + 1);
	}
});

export function drawTrack({ steps, starts }) {
	const box = el("div", "track-box"), track = el("div", "track"), first = stop([], whoMark(starts?.who ?? "you"), starts?.text ?? "When you run it");
	const folded = steps.length > MOST ? steps.slice(HEAD, -1) : [], cells = [first];
	first.classList.add("start");
	steps.forEach((step, i) => {
		if (folded.includes(step)) {
			if (step === folded[0]) cells.push(stop(folded, el("span", "who", `+${folded.length}`), `${folded.length} more steps`));
			return;
		}
		if (step.kind !== "together") cells.push(stop([step], whoMark(step.who === "each" ? "each" : step.who), step.text));
		if (step.lanes || step.paths) cells.push(ways(step, i === steps.length - 1));
	});
	track.style.gridTemplateColumns = cells.map((cell) => (cell.matches(".ways") ? "auto" : "minmax(var(--stop), 1fr)")).join(" ");
	track.append(...cells);
	box.append(track, el("p", "track-when", starts?.text ?? "When you run it"));
	box.least = cells.reduce((sum, cell) => sum + (cell.matches(".ways") ? WAYS : STOP), 0);
	widths.observe(box);
	return box;
}

// Lights the way one run went: dark where it passed, faded where it can't go any more. Without a run it is plain.
export function lightTrack(box, run) {
	const trace = run?.trace, track = box.firstChild, cells = [...track.children];
	for (const part of track.querySelectorAll(".stop, .way-row, .line, path")) part.classList.remove("on", "off", "ahead", "now", "waiting", "failed");
	for (const part of track.querySelectorAll(".stop small")) part.textContent = "";
	track.classList.toggle("lit", !!trace);
	if (!trace) return;
	const at = stateAt(run), over = !trace.now || at === "failed";
	const inside = (step) => everyStep([step]).some(({ id }) => id === trace.now);
	const reached = (step) => everyStep([step]).some(({ id }) => id === trace.now || trace.done[id]);
	const went = (cell) => !!cell && (cell.steps ?? [cell.step]).some(reached);
	const mark = (part, on, gone = over) => part?.classList.add(on ? "on" : gone ? "off" : "ahead");
	cells.forEach((cell, i) => {
		// The ways of a step are lit by the one it took, and what comes below them by the next stop.
		const next = cells[i + 1], line = cell.querySelector(":scope > .rail > .line");
		if (cell.matches(".stop")) {
			const start = cell.matches(".start"), here = cell.steps.find((step) => (step.paths ? step.id === trace.now : inside(step)));
			mark(cell, start || went(cell));
			if (here) cell.classList.add(at);
			if (here?.kind === "each" && trace.part) cell.querySelector("small").textContent = `${trace.part.item}, ${trace.part.k} of ${trace.part.n}`;
			mark(line, next?.matches(".ways") && next.step.paths ? !!trace.ways[next.step.id]?.some(Boolean) : went(next));
			return;
		}
		const { step } = cell, list = step.lanes ?? step.paths, taken = list.map((_, k) => (step.lanes ? reached(step) : !!trace.ways[step.id]?.[k])), decided = over || taken.some(Boolean);
		for (const row of cell.querySelectorAll(".way-row")) {
			const k = Number(row.dataset.lane);
			mark(row, taken[k], decided);
			mark(row.querySelector(".line"), taken[k] && went(next), decided && !taken[k]);
			if (step.lanes ? step.id === trace.now : taken[k] && list[k].steps.some(inside)) row.classList.add(at);
		}
		for (const path of cell.querySelectorAll("path")) {
			const k = Number(path.dataset.lane);
			mark(path, taken[k] && (path.parentNode.matches(".out") || went(next)), decided && !taken[k]);
		}
		// The way taken is above the others, which start or end at the same point.
		for (const path of cell.querySelectorAll("path.on")) path.parentNode.append(path);
	});
}
