// The open session's transcript: how each stored event is drawn, the status of the turn that runs, Send and
// Stop, scrolling with the newest output, and the plan's usage the events report.
import { render } from "./markdown.js";
import { markMentions, renderMessage } from "./message.js";
import { colorCode } from "./code.js";
import { state, hostOf, modelText, readyToSend, beginTurn } from "./state.js";
import { joined, listNames, recipients, toWords } from "./mentions.js";
import { $, el, icon, duration, shortDuration, timeOf, plural } from "./ui.js";
import { recordUsage } from "./plans.js";
import { approvalCard, settleApproval } from "./approvals.js";
import { connectionCard, settleConnection, sessionServers, titleOf, MARKS } from "./connections.js";
import { liveCard } from "./live.js";
import { artifactCard } from "./artifacts.js";
import { showProposal, settleProposal } from "./schedules.js";
import { continueButton, laneRows, questionCard, settleQuestion, stepHead, waitLine } from "./runs.js";
import { secretCard, settleSecret } from "./secrets.js";
import { macRequestCard, projectOf, settleMacRequest } from "./projects.js";
import { toolCard, settleTool } from "./tools.js";

// What the rest of the page does when the transcript learns something; app.js sets them.
export const hooks = { runningChanged: () => {}, title: () => {}, turnFailed: () => {}, threads: () => {}, openThread: () => {}, fork: () => {}, audience: () => null, ask: () => {}, shareWith: () => {} };

// A session as the page shows it: its ID, the last stored event shown, the request that carries its event stream,
// and its transcript element. `connections` is the choice of servers, which a new session keeps until it is
// created. `pending` holds tool calls waiting for their result, by tool_use ID. `startedAt` is when the running
// turn started, for the timer next to the status. A session is `ready` once its history is drawn: until then its
// transcript is built off the page, so it appears complete in one step instead of piece by piece. `sent` is the
// message the person just sent, already on the page before the Worker stores it. `artifacts` holds this turn's cards.
export function blankSession(id) {
	const log = el("div", "transcript");
	// A finished entrance animation is removed, so it does not play again when the transcript is shown again.
	log.addEventListener("animationend", (event) => event.target.classList.remove("enter", "reveal"));
	return { id, lastSeq: 0, stream: null, running: false, connections: { off: [] }, loadingSetup: !!id, log, pending: new Map(), followups: new Map(), artifacts: new Map(), startedAt: 0, ready: !id, usage: null, sent: null };
}

let timer;

// ---- Running, Send and Stop ----

export function setStatus(text) {
	const { stopping, waiting } = state.current;
	const label = stopping ? "Stopping" : waiting ? `Waiting for ${waiting}` : text;
	if ($("status-text").textContent !== label) $("status-text").textContent = label;
}

// A phone has room for fewer words, and the composer must not grow to hold its own hint.
const narrow = matchMedia("(max-width: 760px)");
narrow.addEventListener("change", updateAct);

export function updateAct() {
	const { current } = state;
	const people = hooks.audience();
	$("input").placeholder = current.running && current.ready ? "Send a follow-up" : narrow.matches ? "Ask the agent to build or fix something" : "Ask the agent to build, fix, or explore something";
	const empty = !readyToSend(current.draft);
	$("retry").disabled = empty;
	$("act").setAttribute("aria-label", people ? `Send to ${people}` : "Send");
	$("act").disabled = !current.ready || current.sending || current.stopping || empty;
	$("stop").hidden = !current.running || !current.ready;
	$("stop").disabled = !current.id || (current.sending && !current.started) || current.stopping;
}

// History replays the start and end of every turn. The page shows only where the session stands once it is caught up, so
// nothing flickers on the way there.
export function setRunning(running, label = "Working", live = true) {
	const { current } = state;
	current.running = running;
	if (running) current.startedAt ||= Date.now();
	else {
		current.startedAt = 0;
		endSteps();
	}
	if (!current.ready || !live) return;
	paintRunning(label);
	hooks.runningChanged();
}

// Shows whether the open session is running: Stop, the mark by the title, and the status line with its timer.
export function paintRunning(label = "Working") {
	const { current } = state;
	const running = current.running && current.ready;
	updateAct();
	$("status").hidden = !running;
	$("live-mark").hidden = !running;
	if (running) setStatus(label);
	clearInterval(timer);
	if (!running) return;
	// -1 means a replayed turn whose first timestamped event has not arrived yet.
	const tick = () => {
		if (current.resultAt && Date.now() - current.resultAt >= 1000) setStatus("Finishing background work");
		$("status-time").textContent = current.startedAt > 0 ? duration(Date.now() - current.startedAt) : "";
		for (const tool of current.pending.values()) updateActivity(tool.parentElement);
	};
	tick();
	timer = setInterval(tick, 1000);
}

export function stopTimer() {
	clearInterval(timer);
}

// ---- Scrolling ----

const scroller = $("scroll");
const nearBottom = (margin = 80) => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < margin;
export const toBottom = () => {
	scroller.scrollTop = scroller.scrollHeight;
};
// Keeps the newest output in view unless the reader has scrolled up. Only output that arrives while the reader
// watches animates in; history drawn off the page does not.
function append(parent, ...nodes) {
	if (parent === state.current.log) endSteps();
	if (!state.current.ready) return parent.append(...nodes);
	const pinned = nearBottom();
	if (parent === state.current.log) for (const node of nodes) node.classList.add("enter");
	parent.append(...nodes);
	if (pinned) toBottom();
}

// Whether the view follows the newest output. Content that grows later, such as a picture that finishes
// loading, keeps a following view at the bottom. Only scrolling up stops following, because a scroll event
// can arrive after the content already grew.
let following = true;
let lastTop = 0;
const updateScrollUi = () => {
	$("to-bottom").hidden = nearBottom(240) || !$("welcome").hidden;
};
scroller.addEventListener(
	"scroll",
	() => {
		if (nearBottom()) following = true;
		else if (scroller.scrollTop < lastTop - 2) following = false;
		lastTop = scroller.scrollTop;
		updateScrollUi();
	},
	{ passive: true },
);
const keepPosition = new ResizeObserver(() => {
	if (following) $("welcome").hidden && toBottom();
	else if (nearBottom()) following = true;
	updateScrollUi();
});
keepPosition.observe($("column"));
keepPosition.observe(scroller);
$("to-bottom").addEventListener("click", () => scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" }));

// Shown in place of a transcript while its history loads. It fades in only when loading takes long enough to notice.
export const loader = el("div", "transcript loading");
loader.setAttribute("aria-label", "Loading the session");
loader.append(el("div", "bone user-bone"), el("div", "bone"), el("div", "bone"), el("div", "bone short"));

// Remember the reader's place, or keep following if they were at the end.
export const readingPosition = () => nearBottom() ? undefined : scroller.scrollTop;
export function mount(node) {
	const shown = $("column").querySelector(":scope > .transcript");
	if (shown !== node) shown.replaceWith(node);
	// An entrance cut short when the transcript was last taken off the page would otherwise play again.
	node.classList.remove("reveal");
	for (const entering of node.querySelectorAll(".enter")) entering.classList.remove("enter");
	const top = node === loader ? undefined : state.current.scrollTop;
	following = top === undefined;
	// A conversation opens at its end, and the welcome at its start.
	scroller.scrollTop = $("welcome").hidden ? top ?? scroller.scrollHeight : 0;
	lastTop = scroller.scrollTop;
	updateScrollUi();
}

// Shows a session whose history is drawn: once the newest pictures are decoded, so none of them grows the page
// after it appears, and at most a moment later.
async function reveal(session) {
	const pictures = [...session.log.querySelectorAll("img")].slice(-6);
	await Promise.race([Promise.all(pictures.map((image) => image.decode().catch(() => {}))), new Promise((resolve) => setTimeout(resolve, 800))]);
	if (state.current !== session) return;
	session.ready = true;
	mount(session.log);
	session.log.classList.add("reveal");
	paintRunning();
	hooks.runningChanged();
	if (session.usage) recordUsage(session.usage, session.model);
}

// ---- Drawing events ----

// Gives each code block in a rendered reply or message its colors, and a header with its language and a copy button.
function decorateCode(container) {
	for (const pre of container.querySelectorAll(":scope > pre, blockquote > pre")) {
		if (pre.dataset.lang) colorCode(pre.firstChild, pre.textContent, pre.dataset.lang);
		const box = el("div", "code");
		const head = el("div", "code-head");
		head.append(el("span", "", pre.dataset.lang || "text"), el("span", "grow"));
		const copy = el("button", "copy");
		copy.type = "button";
		copy.append(icon("copy"), el("span", "", "Copy"));
		copy.addEventListener("click", async () => {
			await navigator.clipboard.writeText(pre.textContent);
			copy.replaceChildren(icon("check"), el("span", "", "Copied"));
			setTimeout(() => {
				copy.replaceChildren(icon("copy"), el("span", "", "Copy"));
			}, 1600);
		});
		head.append(copy);
		pre.replaceWith(box);
		box.append(head, pre);
	}
}

function renderReply(node, text) {
	render(node, text);
	decorateCode(node);
}

function note(text, iconName, className = "") {
	const node = el("p", `note ${className}`.trim());
	if (iconName) node.append(icon(iconName));
	node.append(el("span", "", text));
	append(state.current.log, node);
}

function problem(text) {
	const node = el("div", "problem");
	node.append(icon("alert"), el("span", "", text));
	append(state.current.log, node);
}

export function setLive(kind, text) {
	state.current.liveText = text;
	const live = $("live");
	if (kind === "text") renderReply(live, text);
	else live.replaceChildren();
	if (kind && state.current.running) setStatus({ text: "Writing", thinking: "Thinking", tool_use: "Writing a command" }[kind] ?? "Working");
	if (kind === "text" && text) endSteps();
	if (kind === "text" && nearBottom(200)) toBottom();
}

const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((block) => block.text ?? `[${block.type}]`).join("\n"));

// A command that runs this long says for how long.
const SLOW = 10_000;

// Keep the disclosure in place as new steps arrive. A reply or note starts a new run.
function stepsCard() {
	const last = state.current.log.lastElementChild;
	if (last?.classList.contains("activity")) return (state.current.steps = last.lastElementChild);
	const details = el("details", "activity");
	const summary = el("summary");
	const words = el("span", "activity-text");
	words.append(el("span", "cut"), el("span", "activity-time"));
	summary.append(words, icon("chevron-right", "icon-sm"));
	// Opening a long list at the bottom should reveal its first step, not scroll past it.
	summary.addEventListener("click", () => {
		if (!details.open) following = false;
	});
	const steps = el("div", "steps");
	steps.activity = { commands: 0, calls: 0, servers: new Map(), reads: true, threads: new Set() };
	details.append(summary, steps);
	append(state.current.log, details);
	state.current.steps = steps;
	return steps;
}

// The agent moved on from its run of steps, so their line says only what they came to.
function endSteps() {
	const card = state.current.steps;
	state.current.steps = null;
	if (card) updateActivity(card);
}

// While the agent works on a run of steps, its line counts them and names the last command. It keeps that name until
// the next command starts, so it doesn't flicker between two.
function updateActivity(card) {
	const { current } = state;
	const { commands, calls, servers, reads, threads, latest } = card.activity;
	const summary = card.previousElementSibling;
	const active = [...current.pending.values()].findLast((tool) => tool.parentElement === card && tool.classList.contains("running"));
	const working = !!active || (current.running && current.steps === card);
	const parts = [];
	if (commands) parts.push(plural(commands, "command"));
	if (calls) {
		const word = servers.size === 1 ? `${servers.values().next().value} ${reads ? "read" : "call"}` : "call";
		parts.push(plural(calls, word));
	}
	if (threads.size) parts.push(plural(threads.size, "thread"));
	const name = working && (active ?? latest)?.activityLabel;
	if (name) parts.push(name);
	const took = active ? Date.now() - active.since : 0;
	summary.classList.toggle("running", working);
	setText(summary.querySelector(".cut"), parts.join(" · "));
	setText(summary.querySelector(".activity-time"), took >= SLOW ? ` · ${duration(took)}` : "");
}

// Setting the same text again would drop the reader's selection.
function setText(node, text) {
	if (node.textContent !== text) node.textContent = text;
}

// Either event can arrive first. Keep just the ID once the stream confirms the optimistic message.
function showFollowup(event) {
	const { followups } = state.current;
	const sent = followups.get(event.followupId);
	if (sent) sent.confirmed = true;
	else if (!followups.has(event.followupId)) showUserMessage(event);
	// What went to people is the agent's too once it was asked.
	else if (event.type !== "harness.chat") asked(event.followupId);
	followups.set(event.followupId, null);
}

function asked(id) {
	const line = state.current.log.querySelector(`.turn-meta[data-chat="${CSS.escape(id)}"]`);
	if (!line) return;
	line.firstChild.textContent = line.dataset.asked;
	line.querySelector(".ask")?.remove();
}

// A schedule sends the person's saved words. Messages between agents aren't the person's, in either direction.
export function showUserMessage({ type, text, previews, model, effort, by, to, scheduled, agent, fromThread, fromJob, followupId, joins = type === "harness.followup" }) {
	$("welcome").hidden = true;
	const chat = type === "harness.chat";
	const from = by?.id ?? hostOf()?.id ?? state.me?.id;
	// The agent is asked about the last thing someone said, not about something since answered.
	if (!agent && !scheduled) state.current.log.querySelector(".ask")?.remove();
	// A message without a name is from the session's owner.
	let sender = scheduled ? "Sent by its schedule" : (by ? by.id !== state.me?.id && by.name : hostOf()?.name) || "";
	const person = !!sender && !scheduled && !agent;
	const turn = el("div", person ? "turn-start theirs" : "turn-start");
	if (previews?.length) {
		const strip = el("div", "sent-images");
		for (const [i, preview] of previews.entries()) {
			strip.append(pictureButton(`Image ${i + 1} preview`, `data:image/jpeg;base64,${preview}`));
		}
		turn.append(strip);
	}
	if (text) {
		const message = el("div", agent || person ? "user plain" : "user");
		renderMessage(message, text, agent ? undefined : recipients(to, projectOf(state.current.projectId)));
		decorateCode(message);
		turn.append(message);
	}
	if (fromJob) sender = "Resumed after a background job";
	else if (fromThread) sender = `From thread “${fromThread}”`;
	else if (agent) {
		const thread = state.sessions.find((session) => session.id === state.current.id)?.parentId;
		sender = thread ? "Sent by its session’s agent" : "Resumed after waiting for threads";
	}
	// The model and effort go without saying when the message went out as the person's last one did. A running turn
	// keeps its own.
	const choice = modelText({ model, effort });
	const before = [...state.current.log.querySelectorAll(":scope > .turn-start[data-choice]")].at(-1);
	const said = (!sender || person) && before?.dataset.choice === choice;
	if (!agent && !chat) turn.dataset.choice = choice;
	const words = (tiny) => [sender, to?.length && toWords(joined(to, projectOf(state.current.projectId)), state.me?.id, tiny), !chat && !said && !(joins && agent) && (joins ? `${choice} from the next turn` : choice)].filter(Boolean).join(" · ");
	const meta = words(!chat);
	if (meta) {
		const line = el("div", "turn-meta");
		line.append(el("span", "", meta));
		if (chat) Object.assign(line.dataset, { chat: followupId, asked: words(true) });
		// Only one's own words, and only as they were sent: the log keeps no full pictures.
		if (chat && from === state.me?.id && !previews?.length) {
			const ask = el("button", "ask", "Ask Tiny");
			ask.type = "button";
			ask.title = "Send this to the agent too";
			ask.addEventListener("click", () => hooks.ask(state.current, { text, followupId }, ask));
			line.append(ask);
		}
		turn.append(line);
	}
	append(state.current.log, turn);
	if (state.current.ready && !agent) toBottom();
	return turn;
}

// Attachments belong to the stored reply. Streaming drafts only draw Markdown,
// so a partial link can never trigger a request or capture a workspace file.
function renderFiles(parent, block, session) {
	const lines = block.text.split(/\r?\n/);
	let next = 0, gallery;
	function prose(end) {
		const text = lines.slice(next, end).join("\n");
		if (!text.trim()) return;
		gallery = null;
		const content = document.createDocumentFragment();
		render(content, text);
		parent.append(content);
	}
	for (const file of block.attachments) {
		if (!Number.isInteger(file.line) || file.line < next || file.line >= lines.length) continue;
		prose(file.line);
		next = file.line + 1;
		const image = file.mime?.startsWith("image/");
		if (!image) gallery = null;
		if (file.error) {
			parent.append(el("p", "file-error", file.label + " · " + file.error));
			continue;
		}
		if (!/^[a-f0-9-]{36}$/.test(file.id)) continue;
		const url = `/api/sessions/${encodeURIComponent(session)}/files/${file.id}`;
		const save = el("a", "", "Save");
		save.href = url + "?download";
		save.download = file.name;
		if (!image && !file.mime?.startsWith("video/")) {
			save.textContent = file.label;
			const row = el("p");
			row.append(save);
			parent.append(row);
			continue;
		}
		const figure = el("figure", "reply-file");
		const caption = el("figcaption");
		save.setAttribute("aria-label", "Save " + file.name);
		caption.append(el("span", "", file.label));
		const preview = file.preview ? url + "?preview" : url;
		let media;
		if (image) {
			if (!gallery || gallery.childElementCount >= 2) {
				gallery = el("div", "gallery");
				parent.append(gallery);
			}
			const button = pictureButton("Open " + file.label, preview, url, file.chart && url + "?chart");
			media = button.firstChild;
			media.loading = "lazy";
			media.alt = file.label;
			if (file.chart) {
				const explore = el("button", "", "Explore");
				explore.type = "button";
				explore.setAttribute("aria-label", "Explore " + file.label);
				explore.addEventListener("click", () => button.click());
				caption.append(explore);
			}
			figure.append(button);
			gallery.append(figure);
		} else {
			media = el("video");
			media.setAttribute("aria-label", file.label);
			media.controls = true;
			media.playsInline = true;
			media.preload = file.preview ? "none" : "metadata";
			if (file.preview) media.poster = preview;
			media.src = url;
			if (file.duration) caption.append(el("span", "file-duration", Math.floor(file.duration / 60) + ":" + String(file.duration % 60).padStart(2, "0")));
			figure.append(media);
			parent.append(figure);
		}
		if (file.width && file.height) {
			media.width = file.width;
			media.height = file.height;
		}
		media.addEventListener("error", () => {
			if (figure.querySelector(".file-error")) return;
			const retry = el("button", "file-error", "Preview unavailable · Retry");
			retry.type = "button";
			retry.onclick = () => {
				retry.remove();
				media.src = image ? preview : url;
			};
			figure.insertBefore(retry, caption);
		});
		caption.append(save);
		figure.append(caption);
	}
	prose(lines.length);
	decorateCode(parent);
}

function showAssistantBlock(block, at, streamed) {
	const { current } = state;
	if (block.type === "text" && block.text.trim()) {
		const message = el("div", "assistant");
		if (Array.isArray(block.attachments)) renderFiles(message, block, current.id);
		else renderReply(message, block.text);
		append(current.log, message);
		if (streamed) message.classList.remove("enter");
	} else if (block.type === "thinking" && block.thinking?.trim()) {
		const details = el("details", "thinking");
		const summary = el("summary");
		summary.append(icon("brain"), el("span", "", "Thought"), icon("chevron-right", "icon-sm"));
		details.append(summary, el("div", "", block.thinking.trim()));
		append(current.log, details);
	} else if (block.type === "tool_use") {
		const command = block.input?.command;
		const description = typeof block.input?.description === "string" ? block.input.description.trim() : "";
		const firstLine = (command ?? block.name).split("\n")[0];
		const tool = stepRow(icon("terminal"), description ? description + (block.input.run_in_background ? " (background)" : "") : firstLine);
		if (!description) tool.querySelector(".tool-title").classList.add("mono");
		tool.dataset.started = String(at);
		if (current.running) tool.classList.add("running");
		tool.querySelector(".tool-icon").append(el("span", "morph"));
		const code = el("pre", "cmd");
		colorCode(code, command ?? `${block.name} ${JSON.stringify(block.input)}`, command ? "sh" : "");
		tool.querySelector(".tool-body > div").append(code);
		tool.activityLabel = description;
		// A command the reader watches start is timed by their own clock, which may differ from the server's.
		tool.since = current.ready || !Number.isFinite(at) ? Date.now() : at;
		current.pending.set(block.id, tool);
		const card = stepsCard();
		append(card, tool);
		card.activity.commands++;
		card.activity.latest = tool;
		updateActivity(card);
		if (current.running) setStatus("Working");
	}
}

// One row of a steps card: a mark, a title, an optional dim detail (what was called, or which threads), facts on the right, and a body it opens to.
function stepRow(mark, title, detail, className = "") {
	const row = el("div", `tool ${className}`.trim());
	const head = el("button", "tool-head");
	head.type = "button";
	head.setAttribute("aria-expanded", "false");
	const box = el("span", "tool-icon");
	box.append(mark);
	const text = el("span", "tool-text");
	text.append(el("span", "tool-title", title));
	if (detail !== undefined) text.append(el("span", "tool-cmd", detail));
	head.append(box, text, el("span", "tool-meta"), icon("chevron-right", "tool-chev"));
	const body = el("div", "tool-body");
	body.append(el("div"));
	head.addEventListener("click", () => {
		const open = row.classList.toggle("open");
		head.setAttribute("aria-expanded", String(open));
	});
	row.append(head, body);
	return row;
}

// Calls the agent made to an MCP server. Calls in a row to the same server share one row of the steps card,
// which says which tools were called and opens to list each call.
function showMcpCall(event) {
	const card = stepsCard();
	let group = card.lastElementChild;
	if (!group?.classList.contains("mcp-group") || group.dataset.server !== event.server) {
		const server = sessionServers().find((candidate) => candidate.name === event.server);
		const name = server ? titleOf(server) : event.server;
		const mark = MARKS[event.server] ? icon(MARKS[event.server]) : el("span", "letter", name.slice(0, 1).toUpperCase());
		card.activity.servers.set(event.server, name);
		group = stepRow(mark, name, "", "mcp-group");
		group.dataset.server = event.server;
		group.calls = [];
		group.querySelector(".tool-body > div").append(el("div", "calls"));
		append(card, group);
	}
	group.calls.push(event);
	const { calls } = group;
	// "file_read ×6, file_list", in the order the tools were first called.
	const counts = new Map();
	for (const call of calls) counts.set(call.tool, (counts.get(call.tool) ?? 0) + 1);
	group.querySelector(".tool-cmd").textContent = [...counts].map(([tool, n]) => (n > 1 ? `${tool} ×${n}` : tool)).join(", ");
	group.querySelector(".tool-meta").textContent = calls.length === 1 ? shortDuration(event.ms) : plural(calls.length, "call");
	card.activity.calls++;
	card.activity.reads &&= event.tool.startsWith("read_") || event.tool.startsWith(`${event.server}_read_`);
	updateActivity(card);

	const row = el("div", `call${event.ok ? "" : " failed"}`);
	row.append(icon(event.ok ? "check" : "x", "call-status"), el("span", "call-tool", event.tool));
	const args = (event.arguments ?? "").trim();
	const argsNode = el("span", "call-args");
	argsNode.title = args;
	// An object of arguments reads as its keys and values. Anything else, such as text cut at 2,000 characters, shows as sent.
	let parsed;
	try {
		parsed = JSON.parse(args);
	} catch {}
	if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
		Object.entries(parsed).forEach(([key, value], index) => {
			if (index > 0) argsNode.append("  ");
			argsNode.append(el("span", "call-key", key), " ", typeof value === "string" ? value : JSON.stringify(value));
		});
	} else argsNode.textContent = args;
	row.append(argsNode, el("span", "call-ms", shortDuration(event.ms)));
	if (!event.ok && event.error) row.append(el("span", "call-error", event.error));
	group.querySelector(".calls").append(row);
}

// Threads the agent started, wrote to again, or deleted. A run of them shares one row of the steps card, which
// names them and opens to list each one, where a click opens a thread that is still there.
function showThread(event) {
	const card = stepsCard();
	let group = card.lastElementChild;
	if (!group?.classList.contains("thread-group")) {
		group = stepRow("", "Threads", "", "thread-group");
		group.threads = [];
		group.querySelector(".tool-body > div").append(el("div", "calls"));
		append(card, group);
	}
	group.threads.push(event);
	card.activity.threads.add(event.thread);
	updateActivity(card);
	const again = group.threads.filter((thread) => thread.again).length;
	const deleted = group.threads.filter((thread) => thread.deleted).length;
	const started = group.threads.length - again - deleted;
	group.querySelector(".tool-cmd").textContent = [...new Set(group.threads.map((thread) => thread.name))].join(", ");
	group.querySelector(".tool-meta").textContent = [started ? `${started} started` : "", again ? `${again} written to` : "", deleted ? `${deleted} deleted` : ""].filter(Boolean).join(" · ");
	const row = el(event.deleted ? "div" : "button", event.deleted ? "call thread-link deleted" : "call thread-link");
	row.title = event.name;
	row.append(icon(event.deleted ? "trash" : "chevron-right", "call-status"), el("span", "thread-name", event.name), el("span", "call-ms", event.deleted ? "Deleted" : event.again ? "Written to again" : "Started"));
	if (!event.deleted) {
		row.type = "button";
		row.addEventListener("click", () => hooks.openThread(event.thread));
	}
	group.querySelector(".calls").append(row);
	// The list of sessions on the left learns of the thread from here.
	hooks.threads();
}

// A picture a command returned to the agent. Only these formats are drawn, as data in the page.
const PICTURE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const isPicture = (part) =>
	part?.type === "image" && part.source?.type === "base64" && PICTURE_TYPES.includes(part.source.media_type) && typeof part.source.data === "string" && /^[A-Za-z0-9+/]+=*$/.test(part.source.data);

function showToolResult(block, at) {
	const { current } = state;
	const tool = current.pending.get(block.tool_use_id);
	if (!tool) return;
	current.pending.delete(block.tool_use_id);
	tool.classList.remove("running");
	const parts = Array.isArray(block.content) ? block.content : [];
	const pictures = parts.filter(isPicture);
	const output = (typeof block.content === "string" ? block.content : textOf(parts.filter((part) => !pictures.includes(part)))).replace(/\n+$/, "");
	const facts = [];
	if (block.is_error) facts.push("Failed");
	if (pictures.length > 0) facts.push(plural(pictures.length, "picture"));
	const started = Number(tool.dataset.started);
	if (Number.isFinite(started) && Number.isFinite(at) && at >= started) facts.push(shortDuration(at - started));
	tool.querySelector(".tool-meta").replaceChildren(facts.join(" · ") || (output === "" && pictures.length === 0 ? "No output" : ""));
	const inner = tool.querySelector(".tool-body > div");
	if (output !== "") inner.append(el("pre", "out", output));
	else if (pictures.length === 0) inner.append(el("pre", "out empty", "The command printed nothing."));
	if (block.is_error) {
		tool.classList.add("failed");
		tool.querySelector(".tool-icon").replaceChildren(icon("x"));
	}
	updateActivity(tool.parentElement);
	if (pictures.length > 0) {
		const strip = el("div", "pictures");
		for (const picture of pictures) {
			const button = pictureButton("Open the picture", `data:${picture.source.media_type};base64,${picture.source.data}`);
			const image = button.firstChild;
			// A picture of a few pixels is drawn larger, with sharp edges, so it can be seen at all.
			image.addEventListener("load", () => image.classList.toggle("tiny", image.naturalWidth < 48 && image.naturalHeight < 48), { once: true });
			strip.append(button);
		}
		const pinned = current.ready && nearBottom();
		tool.append(strip);
		if (pinned) toBottom();
	}
	if (current.running) setStatus("Working");
}

// A chart opens as the page that explores its data, and any other picture at its full size.
export function pictureButton(label, preview, full = preview, chart) {
	const button = el("button", "picture");
	button.type = "button";
	button.setAttribute("aria-label", label);
	const image = el("img");
	image.alt = "";
	image.src = preview;
	button.append(image);
	button.addEventListener("click", () => {
		$("viewer").classList.toggle("chart", !!chart);
		$("viewer-save").hidden = !!chart;
		if (chart) {
			$("viewer-chart").src = chart;
			$("viewer-chart").title = image.alt;
		} else {
			$("viewer-img").src = full;
			$("viewer-img").alt = image.alt;
			$("viewer-save").href = full.startsWith("data:") ? full : `${full}?download`;
			// The Worker names a file it sends. A picture the page holds takes its type's name.
			$("viewer-save").download = full.startsWith("data:") ? `picture.${/^data:image\/(\w+)/.exec(full)?.[1].replace("jpeg", "jpg") ?? "png"}` : "";
		}
		$("viewer").showModal();
	});
	return button;
}
$("viewer").addEventListener("click", (event) => {
	if (event.target.closest("#viewer-zoom")) {
		const zoom = $("viewer-zoom");
		zoom.setAttribute("aria-pressed", String(zoom.getAttribute("aria-pressed") !== "true"));
	} else if (!event.target.closest("#viewer-save")) $("viewer").close();
});
$("viewer").addEventListener("close", () => {
	$("viewer-zoom").setAttribute("aria-pressed", "false");
	$("viewer-img").removeAttribute("src");
	$("viewer-chart").removeAttribute("src");
});

// A command that never got a result, because the turn ended first.
function settlePending() {
	for (const tool of state.current.pending.values()) {
		tool.classList.remove("running");
		tool.querySelector(".tool-meta").replaceChildren("No result");
		updateActivity(tool.parentElement);
	}
	state.current.pending.clear();
}

// What an agent asks for in a shared session is its owner's to answer. The answer replaces these words.
function forOwner(card) {
	const host = hostOf();
	if (host) card.querySelector(".proposal-foot").replaceChildren(`${host.name} can answer this`);
	return card;
}

// Sets apart whom the turn's answer told. In a private session they can't open it, so its owner is offered to share it.
function showTold(to) {
	const { current } = state;
	const people = recipients(to, projectOf(current.projectId));
	for (let node = current.log.lastElementChild; node && !node.matches(".turn-end"); node = node.previousElementSibling) if (node.matches(".assistant")) markMentions(node, people);
	const others = people.filter(({ id }) => id !== state.me?.id);
	if (hostOf() || !others.length) return;
	const line = el("p", "note untold", `${listNames(others.map(({ now, handle }) => now ?? handle))} can’t see this session`);
	const share = el("button", "ask", "Share and notify");
	share.type = "button";
	share.addEventListener("click", () => hooks.shareWith(current, others, share));
	line.append(share);
	append(current.log, line);
}

// ---- One stored event ----

export function show(event, live) {
	const { current } = state;
	const at = timeOf(event);
	// The first timestamped event of a turn sets when it started, so a reloaded page shows the right time.
	if (current.running && Number.isFinite(at) && current.startedAt === -1) current.startedAt = at;
	if (current.resultAt && ["stream_event", "assistant", "user"].includes(event.type)) {
		current.resultAt = undefined;
		setStatus("Working");
	}
	switch (event.type) {
		case "harness.chat":
		case "harness.followup":
			showFollowup(event);
			if (event.type === "harness.chat") {
				current.started = true;
				updateAct();
			}
			break;
		case "harness.user": {
			const shown = current.sent;
			if (beginTurn(current, event)) {
				setStatus("Working");
				updateAct();
				break;
			}
			if (event.followupId) showFollowup(event);
			else {
				shown?.node.remove();
				// A workflow's step says who does it, and the agent asked again about the same step says nothing.
				if (event.step) {
					$("welcome").hidden = true;
					if (!event.agent) append(current.log, stepHead(event.step));
				}
				// Approving a card continues the work beneath it. The person wrote no message.
				else if (!event.approved) showUserMessage(event);
			}
			setRunning(true, undefined, live);
			break;
		}
		case "assistant": {
			// A reply that streamed in is already on the page, so its final copy replaces it without an entrance.
			const streamed = !!current.liveText?.trim();
			setLive("", "");
			for (const block of event.message?.content ?? []) showAssistantBlock(block, at, streamed);
			break;
		}
		case "user":
			for (const block of Array.isArray(event.message?.content) ? event.message.content : []) if (block.type === "tool_result") showToolResult(block, at);
			break;
		case "stream_event": {
			const inner = event.event ?? {};
			if (inner.type === "content_block_start") setLive(inner.content_block?.type ?? "", "");
			else if (inner.type === "content_block_delta" && inner.delta?.type === "text_delta") setLive("text", current.liveText + inner.delta.text);
			break;
		}
		case "harness.usage":
		case "rate_limit_event":
			if (current.ready) recordUsage(event, current.model);
			else current.usage = event;
			break;
		case "system":
			if (event.subtype === "compact_boundary") note("Earlier conversation summarized to save room", "", "divider");
			else if (event.subtype === "status" && event.status === "compacting" && current.running) setStatus("Summarizing the conversation so far");
			break;
		case "result":
			// Claude Code can keep working and report another result. Only its exit ends the turn.
			current.resultAt ??= Date.now();
			current.result = event;
			if (current.startedAt === -1 && typeof event.duration_ms === "number") current.startedAt = Date.now() - event.duration_ms;
			if (event.is_error && event.result) problem(String(event.result));
			break;
		case "harness.waiting":
			current.resultAt = undefined;
			current.waiting = event.job ? "a background job" : "threads";
			endSteps();
			setRunning(true, undefined, live);
			break;
		case "harness.mcp":
			showMcpCall(event);
			break;
		case "harness.thread":
			showThread(event);
			break;
		case "harness.artifact": {
			// An agent can publish several times on the way to what it meant. A turn shows where it ended up.
			const card = artifactCard(event);
			current.artifacts.get(event.artifact)?.remove();
			current.artifacts.set(event.artifact, card);
			append(current.log, card);
			break;
		}
		case "harness.schedule":
			append(current.log, showProposal(event, current.ready, hostOf()?.name));
			break;
		case "harness.schedule_answer":
			settleProposal(event.proposal, event.started, current.ready);
			break;
		case "harness.started": {
			$("welcome").hidden = true;
			append(current.log, el("p", "note", event.text));
			break;
		}
		case "harness.path": {
			// The answer to a question is already there.
			if (current.log.lastElementChild?.matches(".decide")) break;
			const way = el("p", "went");
			way.append(el("span", "way", event.label));
			append(current.log, way);
			break;
		}
		case "harness.ask":
			setRunning(false, undefined, live);
			append(current.log, stepHead(event.step), questionCard(current, event));
			break;
		case "harness.ask_answer":
			settleQuestion(current.log, event);
			break;
		case "harness.wait":
			setRunning(false, undefined, live);
			append(current.log, stepHead(event.step), waitLine(event));
			break;
		case "harness.lanes":
			append(current.log, laneRows(event, (id) => hooks.openThread(id)));
			break;
		case "harness.flow":
			for (const button of current.log.querySelectorAll(".flow-continue")) button.remove();
			if (event.state !== "running") setRunning(false, undefined, live);
			if (event.state === "done") {
				const end = el("p", "turn-end");
				end.append(el("span", "", ["Done", event.out].filter(Boolean).join(" · ")));
				append(current.log, end);
			} else if (event.state !== "running") {
				// The turn's end already said why, unless the harness itself ended the run.
				if (event.reason && current.log.lastElementChild?.textContent !== event.reason) problem(event.reason);
				append(current.log, continueButton(current));
			}
			break;
		case "harness.secret":
			append(current.log, forOwner(secretCard(event, current.id)));
			break;
		case "harness.secret_answer":
			settleSecret(current.log, event);
			break;
		case "harness.connection": {
			const card = connectionCard(current, event);
			if (card) append(current.log, forOwner(card));
			break;
		}
		case "harness.approval": {
			const card = approvalCard(current, event);
			if (card) append(current.log, forOwner(card));
			break;
		}
		case "harness.approval_answer":
			settleApproval(current, event);
			break;
		case "harness.connection_answer":
			settleConnection(current, event, live);
			break;
		case "harness.preview": {
			const card = liveCard(current, event);
			if (card) append(current.log, card);
			break;
		}
		case "harness.mac_request": {
			const card = macRequestCard(current, event);
			if (card) append(current.log, card);
			break;
		}
		case "harness.mac_answer":
			settleMacRequest(current, event, live);
			break;
		case "harness.tool": {
			const card = toolCard(current, event);
			if (card) append(current.log, card);
			break;
		}
		case "harness.tool_answer":
			settleTool(current, event, live);
			break;
		case "harness.title":
			hooks.title(event.title);
			break;
		case "harness.notice":
			note(event.message, "info");
			break;
		case "harness.turn_end": {
			current.artifacts.clear();
			setLive("", "");
			settlePending();
			const { result } = current;
			current.result = current.resultAt = undefined;
			current.waiting = current.stopping = false;
			setRunning(!!event.continuing, undefined, live);
			if (event.stopped) {
				const end = el("p", "turn-end stopped");
				end.append(el("span", "", "Stopped"));
				append(current.log, end);
			} else if (event.error) problem(event.error);
			else if (event.exitCode !== 0) problem(`The turn ended with exit code ${event.exitCode}.`);
			// Between the steps of a workflow the next head says enough.
			else if (!result?.is_error && !(event.continuing && current.log.querySelector(":scope > .run-step"))) {
				if (event.to) showTold(event.to);
				const end = el("p", "turn-end");
				end.dataset.turn = event.turn;
				if (typeof result?.duration_ms === "number") end.append(el("span", "", [duration(result.duration_ms), result.num_turns > 1 ? plural(result.num_turns, "step") : ""].filter(Boolean).join(" · ")));
				append(current.log, end);
				current.footer = end;
			}
			// A turn can fail because the plan's connection ended. The account menu then says so.
			if (event.error || event.exitCode !== 0) hooks.turnFailed();
			break;
		}
		case "harness.saved": {
			if (event.until <= Date.now() || current.footer?.dataset.turn !== String(event.turn)) break;
			const fork = el("button", "fork");
			fork.title = "Fork this session from this reply";
			const label = el("span", "", "Fork");
			fork.append(icon("branch"), label);
			fork.addEventListener("click", async () => {
				fork.disabled = true;
				const timer = setTimeout(() => label.textContent = "Forking…", 300);
				try {
					await hooks.fork(current, event.turn);
				} finally {
					clearTimeout(timer);
					label.textContent = "Fork";
					fork.disabled = false;
				}
			});
			current.footer.append(fork);
			break;
		}
		case "harness.caught_up":
			if (!current.sent) setRunning(event.running);
			if (!event.running) settlePending();
			if (!current.ready) void reveal(current);
			break;
	}
}
