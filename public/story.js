// What a workflow is, for someone who has none yet: a small one that plays. It starts by itself, the agent does its
// step, and then it waits for the person, whose answer is one of the ways on the track. Nothing in it is real.
// macos/TinyHarness/Places/WorkflowStory.swift draws the same.
import { el, icon } from "./ui.js";

const STOPS = [
	{ id: "start", who: "Starts", text: "Every Friday" },
	{ id: "agent", who: "Agent", text: "Writes the release notes" },
	{ id: "you", who: "You", text: "Good to go?" },
	{ id: "end", who: "GitHub", text: "Publishes them" },
];
const SAYS = {
	start: "It’s Friday, so it starts by itself.",
	agent: "The agent does its part.",
	ask: "Now it waits for you. Pick one, it’s only an example.",
	back: "Back it goes, to write them again.",
	on: "You said yes, so it goes on by itself.",
	end: "Done. Next Friday it all happens again.",
};
const FACTS = [
	["start", "Something starts it", "A day and time, something that happens on GitHub, or you."],
	["agent", "The agent writes the steps", "Say what you want in your own words. You see the steps before anything runs."],
	["you", "You make the calls", "It stops and asks when a decision is yours, and shows which way every run went."],
];
// Below this many points the track goes down instead of across.
const WIDE = 680;
const SVG = "http://www.w3.org/2000/svg";
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// Where each stop stands, and the lines between them.
function layout(width) {
	if (width >= WIDE) {
		const y = 154, at = [0.125, 0.375, 0.625, 0.875].map((part) => [Math.round(width * part), y]), [a, b, c, d] = at.map(([x]) => x);
		return { height: 336, at, yes: [(c + d) / 2 + 2, y], no: [(b + c) / 2, 43],
			lines: { start: `M${a} ${y}H${b}`, agent: `M${b} ${y}H${c}`, on: `M${c} ${y}H${d}`, back: `M${c} ${y}V104C${c} 22 ${b} 22 ${b} 104V${y}` } };
	}
	const x = 64, at = [56, 152, 248, 378].map((y) => [x, y]);
	return { height: 482, at, yes: null, no: null, tall: true,
		lines: { start: `M${x} 56V152`, agent: `M${x} 152V248`, on: `M${x} 248V378`, back: `M${x} 248H40C6 248 6 152 40 152H${x}` } };
}

export function workflowStory(create) {
	const box = el("div", "story intro"), stage = el("div", "story-stage"), svg = document.createElementNS(SVG, "svg"), light = el("i", "story-light"), says = el("p", "story-says"), again = el("button", "chip", "Play again");
	stage.setAttribute("role", "group");
	stage.setAttribute("aria-label", "An example of a workflow");
	svg.setAttribute("aria-hidden", "true");
	const tracks = {};
	for (const name of ["back", "start", "agent", "on"]) {
		const rest = document.createElementNS(SVG, "path"), lit = document.createElementNS(SVG, "path");
		lit.setAttribute("class", "lit");
		svg.append(rest);
		tracks[name] = { rest, lit, done: 0 };
	}
	svg.append(...Object.values(tracks).map(({ lit }) => lit));
	const stops = STOPS.map(({ id, who, text }) => {
		const stop = el("div", `story-stop ${id}`), mark = el("span", "story-mark"), words = el("span", "story-text");
		mark.setAttribute("aria-hidden", "true");
		if (id === "start" || id === "end") mark.append(icon(id === "start" ? "calendar" : "github"));
		words.append(el("small", "", who), el("b", "", text));
		stop.append(mark, words);
		return stop;
	});
	const yes = el("button", "story-way", "Publish"), no = el("button", "story-way", "Change it");
	says.setAttribute("aria-live", "polite");
	for (const button of [yes, no, again]) button.type = "button";
	const foot = el("div", "story-foot");
	foot.append(says, again);
	stage.append(svg, light, ...stops, no, yes, foot);

	const show = (name) => {
		const { rest, lit, done } = tracks[name], long = rest.getTotalLength();
		lit.style.strokeDasharray = `${long * done} ${long + 8}`;
		lit.style.visibility = done ? "" : "hidden";
	};
	const place = (node, [x, y]) => { node.style.left = `${x}px`; node.style.top = `${y}px`; };
	let on = "start";
	const point = () => {
		const { rest, done } = tracks[on], { x, y } = rest.getPointAtLength(rest.getTotalLength() * done);
		light.style.transform = `translate(${x}px, ${y}px)`;
	};
	new ResizeObserver(([{ contentRect: { width } }]) => {
		if (!width) return;
		const plan = layout(width);
		stage.classList.toggle("tall", !!plan.tall);
		stage.style.height = `${plan.height}px`;
		svg.setAttribute("viewBox", `0 0 ${width} ${plan.height}`);
		stops.forEach((stop, i) => place(stop, plan.at[i]));
		for (const [button, at] of [[yes, plan.yes], [no, plan.no]]) if (at) place(button, at); else button.removeAttribute("style");
		for (const [name, line] of Object.entries(plan.lines)) {
			for (const path of [tracks[name].rest, tracks[name].lit]) path.setAttribute("d", line);
			show(name);
		}
		point();
	}).observe(stage);

	// The light goes along one line, and leaves it lit.
	const travel = (name, ms) => new Promise((done) => {
		const track = tracks[name], from = performance.now();
		on = name;
		const step = (now) => {
			// Out of sight there are no frames, so the clock decides how far it is.
			const part = calm() ? 1 : Math.min(1, Math.max(0, (now - from) / ms));
			track.done = part < 0.5 ? 2 * part * part : 1 - (2 - 2 * part) ** 2 / 2;
			show(name);
			point();
			if (part < 1) requestAnimationFrame(step);
			else done();
		};
		requestAnimationFrame(step);
	});
	const clear = (...names) => names.forEach((name) => { tracks[name].done = 0; show(name); });
	const say = (phase) => {
		stage.dataset.phase = phase;
		says.textContent = SAYS[phase];
		yes.disabled = no.disabled = phase !== "ask";
		again.hidden = phase !== "end";
	};
	const write = async () => {
		say("agent");
		await wait(calm() ? 300 : 2400);
		await travel("agent", 700);
		say("ask");
	};
	const play = async (first) => {
		clear("start", "agent", "back", "on");
		yes.classList.remove("taken");
		no.classList.remove("taken");
		on = "start";
		say("start");
		await wait(first ? 1500 : 700);
		await travel("start", 800);
		await write();
	};
	yes.addEventListener("click", async () => {
		say("on");
		yes.classList.add("taken");
		await travel("on", 900);
		say("end");
	});
	no.addEventListener("click", async () => {
		say("back");
		no.classList.add("taken");
		clear("back");
		await travel("back", 1200);
		clear("agent");
		await write();
	});
	again.addEventListener("click", () => void play(false));

	const head = el("header", "story-head"), words = el("div"), make = el("button", "btn btn-primary", "New workflow");
	make.type = "button";
	make.addEventListener("click", create);
	words.append(el("h2", "", "work that runs itself"), el("p", "", "A workflow is a job your agent does the same way every time. This one publishes release notes."));
	head.append(words, make);
	const facts = el("div", "story-facts");
	for (const [id, title, text] of FACTS) {
		const fact = el("div", `story-fact ${id}`), mark = el("span", "story-mark");
		mark.setAttribute("aria-hidden", "true");
		fact.append(mark, el("strong", "", title), el("p", "", text));
		facts.append(fact);
	}
	box.append(head, stage, facts);
	void play(true);
	return box;
}
