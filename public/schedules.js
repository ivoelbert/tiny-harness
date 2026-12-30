// Schedules: the calendar of what ran and what will, the list of schedules under it, one schedule's sheet with its
// runs, the form that makes or changes one, and the card that asks the person about a schedule the agent proposed.
// The Worker works out when runs happen (src/schedules.ts), so the page only draws what it is told. A workflow with a
// time is a schedule here too. Those without one are only in workflows.js.
import { api, loadSchedules as fetchSchedules } from "./api.js";
import { state, isTeam, canShareWith, originOf, workOf, startingModel, effortsFor, chosenEffort, modelText, planFor, connected } from "./state.js";
import { $, el, icon, runMark, toast, confirmAction, anchorPopover, duration, fillModels } from "./ui.js";
import { openPlan } from "./plans.js";
import { asksAt, drawMap } from "./map.js";

// What the rest of the page does for schedules; app.js sets it.
export const scheduleHooks = { loaded: () => {}, changed: () => {}, openSession: () => {}, refreshSessions: () => {}, openWorkflow: () => {}, loadWorkflows: async () => {}, workflowsChanged: () => {}, workflowSaved: () => {} };

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const DAY_NAMES = { sun: "Sunday", mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday" };
const HOUR_STEPS = [1, 2, 3, 4, 6, 8, 12];
// Where the person is. A schedule they make here keeps its times in this timezone.
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
export const timezone = ZONE;
// A timezone as people say it: "Cordoba time" for America/Argentina/Cordoba.
const zoneName = (zone) => `${zone.split("/").pop().replaceAll("_", " ")} time`;
// Whether a timezone's clock shows another time than the person's own. One place can have two names.
const wall = (zone) => new Date().toLocaleString("en-GB", { timeZone: zone });
const elsewhere = (zone) => zone !== ZONE && wall(zone) !== wall(ZONE);

// Dates and times are written as the Worker writes a schedule's "when": in English, on a 24-hour clock.
const two = (n) => String(n).padStart(2, "0");
export const clock = (ms) => `${two(new Date(ms).getHours())}:${two(new Date(ms).getMinutes())}`;
export const dayText = (ms) => new Date(ms).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }).replace(",", "");
export const whenText = (ms) => `${dayText(ms)}, ${clock(ms)}`;
export const dayKey = (date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
const addDays = (date, n) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
const monthOf = (date) => new Date(date.getFullYear(), date.getMonth(), 1);

const byId = (id) => state.schedules?.find((schedule) => schedule.id === id) ?? state.workflows?.find((workflow) => workflow.id === id);
const isWorkflow = (schedule) => !!(schedule?.settings ?? schedule?.proposal?.settings)?.steps;
const projectName = (id) => (id ? state.projects.find((project) => project.id === id)?.name ?? "" : "");
export const runDetail = (session) => [whenText(session.createdAt), projectName(session.projectId)].filter(Boolean).join(" · ");
// Runs of one schedule share a name, so the list tells them apart by the time today and by the day before that.
export const runTime = (ms) => dayKey(new Date(ms)) === dayKey(new Date()) ? clock(ms) : new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
// The start of a session's row says one thing: a yellow triangle for work under way, a blue dot for an answer nobody
// read, or nothing. Its place is always kept, so the name stays where it is.
export function workMark(work) {
	const mark = el("span", "work-mark");
	if (!work) return mark;
	mark.append(el("span", work === "working" ? "tip" : "dot"));
	mark.setAttribute("role", "img");
	mark.setAttribute("aria-label", work === "working" ? "Working" : "Unread");
	return mark;
}
export function muteMark({ muted }) {
	if (!muted) return null;
	const mark = el("span", "origin-mark");
	mark.setAttribute("role", "img");
	mark.setAttribute("aria-label", mark.title = "Muted");
	mark.append(icon("mute"));
	return mark;
}
export const runName = (session) => (state.workflows?.some(({ id }) => id === session.scheduleId) ? "Workflow run" : "Scheduled run");
export function originMark(session) {
	const origin = originOf(session);
	if (!origin) return null;
	const mark = el("span", "origin-mark");
	mark.setAttribute("role", "img");
	mark.setAttribute("aria-label", origin === "slack" ? "Slack" : runName(session));
	mark.append(icon(origin === "slack" ? "slack" : runName(session) === "Scheduled run" ? "calendar" : "workflow"));
	return mark;
}
// Who can see a row, which ends it: a coworker's initial on theirs, and people on one's own that is shared.
export function personMark({ owner, shared, projectId }) {
	if (!owner && shared && canShareWith(state.projects.find((project) => project.id === projectId))) {
		const mark = el("span", "origin-mark shared-mark");
		mark.setAttribute("role", "img");
		mark.setAttribute("aria-label", mark.title = `Shared with ${projectName(projectId)}`);
		mark.append(icon("people"));
		return mark;
	}
	if (!owner) return null;
	const mark = el("span", "person-mark", owner.name.slice(0, 1).toUpperCase());
	mark.setAttribute("role", "img");
	mark.setAttribute("aria-label", `${owner.name}’s`);
	mark.title = owner.name;
	return mark;
}
// Where a session came from and when it goes by itself, in words.
export function originText(session) {
	const origin = originOf(session);
	if (!origin) return "";
	const goes = session.deleteAt ? "" : session.run ? "Deleted after 20 newer runs" : session.ephemeralUntil ? `Expires ${whenText(session.ephemeralUntil)} without further activity` : "";
	return [origin === "slack" ? "Slack" : `${runName(session)}, ${whenText(session.createdAt)}`, goes].filter(Boolean).join(" · ");
}
// What runs next in a project, in one line, or nothing. The time comes first, so a long name never hides it.
export function nextRun(project) {
	const [first] = (state.schedules ?? []).filter(({ settings, next }) => settings?.on && settings.projectId === project && next).sort((a, b) => a.next - b.next);
	if (!first) return "";
	const today = dayKey(new Date(first.next)) === dayKey(new Date());
	return `${today ? "Today" : dayText(first.next)} ${clock(first.next)} · ${first.settings.name}`;
}
const visible = () => state.view === "schedules";
// What a schedule's settings hold besides `when`, which the Worker writes.
const bodyOf = ({ when: _when, ...settings }) => settings;

// ---- The account's schedules ----

let loading;
export async function loadSchedules() {
	const request = (loading = fetchSchedules());
	const schedules = await request;
	if (loading === request) setSchedules(schedules);
}

const due = () => state.schedules?.some((s) => !s.owner && s.next && s.next <= Date.now());

export function setSchedules(schedules) {
	if (!Array.isArray(schedules)) throw new Error("Couldn’t load schedules.");
	// The calendar can learn that a run was due before the session list does.
	if (due()) scheduleHooks.refreshSessions();
	const first = !state.schedules;
	state.schedules = schedules;
	if (first) {
		scheduleHooks.loaded();
		if (visible() && !cal.data.has(+cal.month)) void refreshCalendar();
	}
	// The list now knows every proposal, so it decides which ones still wait.
	for (const [proposal, workflow] of fresh) if (!workflow) fresh.delete(proposal);
	changed();
}
// The same for workflows, whose list comes on its own.
export function workflowsKnown() {
	for (const [proposal, workflow] of fresh) if (workflow) fresh.delete(proposal);
	paintCards();
}

// Puts one schedule the Worker answered with into the list, or takes it out when it is gone.
export function putSchedule(id, schedule) {
	const workflow = isWorkflow(schedule ?? byId(id)), index = state.schedules?.findIndex((other) => other.id === id) ?? -1;
	const dated = schedule && "at" in (schedule.settings ?? schedule.proposal.settings).repeat;
	if (dated && index >= 0) state.schedules[index] = schedule;
	else if (dated) state.schedules?.push(schedule);
	else if (index >= 0) state.schedules.splice(index, 1);
	if (workflow) scheduleHooks.workflowSaved(id, schedule);
	cal.data.clear();
	changed();
	if (visible()) void refreshCalendar();
}

function changed() {
	const waiting = state.schedules?.filter((schedule) => schedule.proposal && !isWorkflow(schedule)).length ?? 0;
	$("schedules-count").hidden = !waiting;
	$("schedules-count").textContent = String(waiting);
	$("schedules-count").title = waiting === 1 ? "1 proposed schedule waits for you" : `${waiting} proposed schedules wait for you`;
	paintCards();
	if (visible()) renderCalendar();
	if ($("schedule").open) paintSchedule();
	scheduleHooks.workflowsChanged();
	scheduleHooks.changed();
}

function paintCards() {
	for (const shown of cards.values()) for (const card of shown) paintCard(card);
}

// ---- A schedule the agent proposed ----

// The cards in conversations, by proposal ID, and what the person answered. A proposal that just arrived is
// `fresh`: it waits, though the list of schedules, or of workflows when its value is true, has not heard of it yet.
const cards = new Map();
const answers = new Map();
// Whether the person wants a proposed schedule shared, by proposal ID, so drawing its card again keeps the choice.
const sharing = new Map();
const fresh = new Map();

const sharedOf = (info) => sharing.get(info.proposal) ?? !!info.shared;

export function statusOf(info) {
	if (answers.has(info.proposal)) return answers.get(info.proposal) ? "started" : "dismissed";
	if (info.host) return "theirs";
	if (!(info.steps ? state.workflows : state.schedules)) return "unknown";
	if (fresh.has(info.proposal) || byId(info.schedule)?.proposal?.id === info.proposal) return "waiting";
	return "gone";
}

// One card: what the agent asks for, the prompt each run would start with, and the person's answer. Its last
// row is the buttons, then what they chose, in the same space. A workflow shows its map in place of a prompt.
export function proposalCard(info) {
	const card = el("div", "proposal");
	card.info = info;
	// In the calendar the prompt shows its first two lines, and opens to the rest.
	const prompt = el("p", "proposal-prompt", info.prompt);
	prompt.addEventListener("click", () => prompt.classList.add("open"));
	const map = info.steps && !info.remove && drawMap(info, { marks: info.marks });
	const marks = Object.values(info.marks ?? {}), changes = info.change && !info.remove && marks.length ? `${marks.length === 1 ? "1 step is" : `${marks.length} steps are`} new or different` : "";
	card.append(
		el("p", "proposal-kind", info.remove ? "Deletion proposed" : info.change ? "Change proposed" : info.steps ? "Workflow proposed" : "Schedule proposed"),
		el("p", "proposal-name", info.name),
		el("p", "proposal-when", [map ? changes : info.when, map ? `Runs as you with ${modelText(info)}` : modelText(info)].filter(Boolean).join(" · ")),
		...(map ? [map] : info.steps ? [] : [prompt]),
		el("div", "proposal-foot"),
	);
	paintCard(card);
	return card;
}

function paintCard(card) {
	const { info } = card;
	const status = statusOf(info), thing = info.steps ? "workflow" : "schedule";
	if (card.status === status && status !== "started") return;
	card.status = status;
	const foot = card.lastElementChild;
	if (status === "waiting") {
		const start = el("button", info.remove ? "btn btn-danger" : "btn btn-primary", info.remove ? `Delete ${thing}` : info.change ? "Apply change" : `Start ${thing}`);
		const dismiss = el("button", "btn btn-ghost", "Dismiss");
		start.type = dismiss.type = "button";
		start.addEventListener("click", async () => {
			if (!info.remove || await confirmDelete(!!info.steps)) void answer(info, true);
		});
		dismiss.addEventListener("click", () => answer(info, false));
		foot.replaceChildren(start, dismiss);
		// The agent may suggest sharing, and this switch decides.
		const project = state.projects.find((other) => other.id === (info.projectId ?? byId(info.schedule)?.proposal?.settings.projectId));
		if (isTeam(project) && !info.remove) {
			const share = el("button", "chip");
			const paint = () => {
				const shared = sharedOf(info);
				share.setAttribute("aria-checked", String(shared));
				share.replaceChildren(el("span", "switch"), shared ? "Shared" : "Private");
			};
			share.type = "button";
			share.setAttribute("role", "switch");
			share.setAttribute("aria-label", `Share the ${thing} and its runs with ${project.name}`);
			share.addEventListener("click", () => {
				sharing.set(info.proposal, !sharedOf(info));
				paint();
			});
			paint();
			foot.append(el("span", "grow"), share);
		}
	} else if (status === "started") {
		const schedule = byId(info.schedule);
		const next = !info.change && schedule?.next ? ` · next run ${whenText(schedule.next)}` : "";
		foot.replaceChildren(el("span", "badge badge-ok", `${info.remove ? "Deleted" : info.change ? "Applied" : "Started"}${next}`));
		if (schedule?.settings && !card.closest("#schedule")) {
			const open = el("button", "chip");
			open.type = "button";
			open.append(icon(info.steps ? "workflow" : "calendar"), `Open ${thing}`);
			open.addEventListener("click", () => openSchedule(info.schedule));
			foot.append(el("span", "grow"), open);
		}
	} else if (status === "unknown") foot.replaceChildren(el("span", "", info.steps ? "" : "Schedule status unavailable"));
	else foot.replaceChildren(el("span", "", status === "theirs" ? `${info.host} can answer this` : status === "dismissed" ? "Dismissed" : "No longer waiting"));
}

// The answer shows at once, and is taken back if the Worker refuses it.
async function answer(info, start) {
	answers.set(info.proposal, start);
	changed();
	try {
		const { schedule } = await api("POST", `/schedules/${info.schedule}/${start ? "start" : "dismiss"}`, { proposal: info.proposal, ...(start && (info.remove ? { remove: true } : { shared: sharedOf(info) })) });
		putSchedule(info.schedule, schedule);
		if (start && info.remove) scheduleHooks.refreshSessions();
	} catch (error) {
		answers.delete(info.proposal);
		toast(error.message, "alert");
		await Promise.all([loadSchedules(), info.steps && scheduleHooks.loadWorkflows()]).catch(() => changed());
	}
}

// The card for a proposal in a conversation's log. `live` is set for one that arrived while the person watched.
export function showProposal(event, live, host) {
	if (live && !host) {
		fresh.set(event.proposal, !!event.steps);
		void loadSchedules().catch(() => {});
		if (event.steps) void scheduleHooks.loadWorkflows();
	}
	const card = proposalCard({ ...event, host });
	cards.set(event.proposal, [...(cards.get(event.proposal) ?? []), card]);
	return card;
}

// The conversation's log says what the person answered, on this device or another. `live` is set for an answer
// that arrived while the person watched, which may have been given elsewhere.
export function settleProposal(proposal, started, live) {
	if (answers.get(proposal) === started) return;
	answers.set(proposal, started);
	changed();
	if (!live) return;
	void loadSchedules().catch(() => {});
	void scheduleHooks.loadWorkflows();
}

export const infoOf = (schedule) => ({ schedule: schedule.id, proposal: schedule.proposal.id, change: !!schedule.settings, remove: schedule.proposal.remove, marks: schedule.proposal.marks, ...schedule.proposal.settings });

// ---- The calendar ----

// `project` is the project whose schedules show: undefined for all, null for the ones without a project. `data`
// holds what the Worker said about each month already visited, by the month's first instant.
const cal = { month: monthOf(new Date()), project: undefined, mode: localStorage.getItem("scheduleView") === "list" ? "list" : "month", data: new Map(), request: 0, scrollTo: null, earlier: false, drawn: "" };
const narrow = matchMedia("(max-width: 760px)");
// A month grid cannot hold names at phone width, so there the calendar is always the list.
const modeNow = () => (narrow.matches ? "list" : cal.mode);
narrow.addEventListener("change", () => visible() && renderCalendar());

// The day a week starts on where the person is, with Monday when the browser cannot say.
const FIRST_DAY = (() => {
	try {
		const locale = new Intl.Locale(navigator.language);
		return ((locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 1) % 7;
	} catch {
		return 1;
	}
})();
const gridStart = (month) => addDays(month, -((month.getDay() - FIRST_DAY + 7) % 7));
// Six weeks always, so the grid keeps its height from month to month.
const GRID_DAYS = 42;

export const calendarPath = (project = cal.project) => `/schedules${project === undefined ? "" : `?project=${project ?? "none"}`}`;

export function openCalendar(project) {
	cal.project = project;
	cal.earlier = false;
	cal.scrollTo = "top";
	cal.drawn = "";
	renderCalendar();
	void refreshCalendar();
}

async function refreshCalendar() {
	const month = cal.month;
	const start = gridStart(month);
	const request = ++cal.request;
	try {
		const range = `from=${+start}&to=${+addDays(start, GRID_DAYS)}`;
		const [schedules, mine, shared] = await Promise.all([fetchSchedules(), api("GET", `/schedules/calendar?${range}`), api("GET", `/schedules/calendar?shared=1&${range}`)]);
		if (request !== cal.request) return;
		cal.data.set(+month, { runs: [...mine.runs, ...shared.runs], planned: { ...mine.planned, ...shared.planned } });
		setSchedules(schedules);
	} catch (error) {
		if (request === cal.request && visible()) toast(error.message, "alert");
	}
}

// While the calendar is open it keeps up: often while a run is going, otherwise every half minute.
let ticks = 0;
setInterval(() => {
	if (document.hidden || !state.me) return;
	if (!visible()) {
		if (due()) void loadSchedules().catch(() => {});
		return;
	}
	const running = cal.data.get(+cal.month)?.runs.some((run) => run.state === "running" && !run.waits);
	const starting = due();
	if (starting || running || ++ticks % 6 === 0) void refreshCalendar();
	if ($("schedule").open && (starting || $("schedule-runs").querySelector(".morph"))) void loadRuns();
}, 5000);

// How a run shows. A day's runs of one schedule share an entry, which takes the state that most needs a look.
const STATES = ["waiting", "running", "paused", "failed", "stopped", "planned", "done", "skipped"];
const STATE_NAMES = { waiting: "Waits for you", paused: "Waiting", running: "Running", failed: "Failed", stopped: "Stopped", planned: "Planned", done: "Done", skipped: "Skipped" };
// A workflow's run can wait for the person, or for a time.
const runStateOf = (run, settings) => (!run.waits ? run.state : settings.steps && asksAt(settings.steps, run) ? "waiting" : "paused");
const shows = (settings) => cal.project === undefined || settings.projectId === cal.project;

function entriesByDay(data) {
	const days = new Map();
	const add = (id, at, runState) => {
		const settings = byId(id)?.settings;
		if (!settings || !shows(settings) || (runState === "planned" && !settings.on)) return;
		const key = dayKey(new Date(at));
		if (!days.has(key)) days.set(key, new Map());
		const day = days.get(key);
		if (!day.has(id)) day.set(id, { id, name: settings.name, projectId: settings.projectId, at, states: [] });
		const entry = day.get(id);
		entry.at = Math.min(entry.at, at);
		entry.states.push(runState);
	};
	for (const run of data.runs) add(run.schedule, run.at, runStateOf(run, byId(run.schedule)?.settings ?? {}));
	for (const [id, times] of Object.entries(data.planned)) for (const at of times) add(id, at, "planned");
	return (date) => [...(days.get(dayKey(date))?.values() ?? [])].sort((a, b) => a.at - b.at);
}

const stateOf = (entry) => STATES.find((runState) => entry.states.includes(runState));
// One failure among three runs reads "1 of 3", because "×3" beside a red cross would say that all of them failed.
const countOf = (entry) => {
	const all = entry.states.length, same = entry.states.filter((runState) => runState === stateOf(entry)).length;
	return all < 2 ? "" : same < all ? `${same} of ${all}` : `×${all}`;
};
const labelOf = (entry) => [entry.name, countOf(entry)].filter(Boolean).join(" ");

function entryButton(entry, className) {
	const runState = stateOf(entry);
	const button = el("button", `${className} ${runState}`);
	button.type = "button";
	button.title = `${clock(entry.at)} · ${labelOf(entry)} · ${STATE_NAMES[runState]}`;
	button.setAttribute("aria-label", button.title);
	button.append(runMark(runState), el("span", "cal-time", clock(entry.at)), el("span", "cut", entry.name));
	if (countOf(entry)) button.append(el("span", "cal-count", countOf(entry)));
	button.addEventListener("click", () => openSchedule(entry.id));
	return button;
}

function monthGrid(entriesOn) {
	const start = gridStart(cal.month);
	const today = dayKey(new Date());
	const week = el("div", "cal-week");
	for (let i = 0; i < 7; i++) week.append(el("span", "", addDays(start, i).toLocaleDateString("en", { weekday: "short" })));
	const grid = el("div", "cal-days");
	for (let i = 0; i < GRID_DAYS; i++) {
		const date = addDays(start, i);
		const cell = el("div", `cal-day${date.getMonth() === cal.month.getMonth() ? "" : " out"}${dayKey(date) === today ? " today" : ""}`);
		const number = el("span", "cal-date", String(date.getDate()));
		number.setAttribute("aria-label", date.toLocaleDateString("en", { weekday: "long", day: "numeric", month: "long" }));
		cell.append(number);
		const entries = entriesOn(date);
		// Three rows: three entries, or two and the count of the rest.
		const room = entries.length > 3 ? 2 : 3;
		for (const entry of entries.slice(0, room)) cell.append(entryButton(entry, "cal-entry"));
		if (entries.length > room) {
			const more = el("button", "cal-more", `+${entries.length - room} more`);
			more.type = "button";
			more.addEventListener("click", () => {
				cal.month = monthOf(date);
				cal.earlier = true;
				cal.scrollTo = date;
				setMode("list", false);
				void refreshCalendar();
			});
			cell.append(more);
		}
		grid.append(cell);
	}
	const box = el("div", "month");
	box.append(week, grid);
	return box;
}

function agenda(entriesOn) {
	const box = el("div", "agenda");
	const now = new Date();
	const today = dayKey(now);
	// This month's list starts today, so nothing has to scroll to get there. The days already over fold into one row.
	const folds = +cal.month === +monthOf(now) && !cal.earlier;
	const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	let folded = 0;
	for (let date = cal.month; date.getMonth() === cal.month.getMonth(); date = addDays(date, 1)) {
		const entries = entriesOn(date);
		if (!entries.length) continue;
		if (folds && date < midnight) {
			folded++;
			continue;
		}
		const heading = el("p", "group-label", dayText(+date));
		heading.dataset.day = String(+date);
		if (dayKey(date) === today) heading.append(el("span", "agenda-today", "today"));
		box.append(heading);
		for (const entry of entries) {
			const row = entryButton(entry, "agenda-row");
			row.append(el("small", "cut", [projectName(entry.projectId), STATE_NAMES[stateOf(entry)]].filter(Boolean).join(" · ")));
			box.append(row);
		}
	}
	if (!box.children.length) box.append(el("p", "sessions-empty", !cal.data.has(+cal.month) ? "" : folded ? "Nothing else runs this month." : "Nothing runs this month."));
	if (folded) {
		const earlier = el("button", "run-row more");
		earlier.type = "button";
		earlier.append(icon("plus", "icon-sm"), el("span", "", "Earlier this month"));
		earlier.addEventListener("click", () => {
			cal.earlier = true;
			renderCalendar();
			$("cal-body").querySelector(".agenda-row")?.focus();
		});
		box.prepend(earlier);
	}
	return box;
}

function scheduleList(mine) {
	const rows = mine.filter((schedule) => schedule.settings).map((schedule) => {
		const { settings } = schedule;
		const row = el("div", "sched-row");
		const open = el("button", "sched-open");
		open.type = "button";
		const text = el("span", "sched-text");
		text.append(el("span", "cut", settings.name), el("small", "cut", [settings.when, projectName(settings.projectId), settings.steps && "Workflow", schedule.owner?.name ?? (settings.shared && "Shared")].filter(Boolean).join(" · ")));
		open.append(text, el("small", "", nextText(schedule)));
		open.addEventListener("click", () => openSchedule(schedule.id));
		if (schedule.owner) {
			const place = el("span", "sched-switch");
			place.append(personMark(schedule));
			row.append(open, place);
			return row;
		}
		const toggle = el("button", "sched-switch");
		toggle.type = "button";
		toggle.hidden = !!schedule.elapsed;
		toggle.setAttribute("role", "switch");
		toggle.setAttribute("aria-checked", String(settings.on));
		toggle.setAttribute("aria-label", `Run ${settings.name} on its schedule`);
		toggle.append(el("span", "switch"));
		toggle.addEventListener("click", () => setOn(schedule, !settings.on));
		row.append(open, toggle);
		return row;
	});
	$("cal-schedules").replaceChildren(...(rows.length ? [el("p", "group-label", "Schedules"), ...rows] : []));
}

const nextText = (schedule) => (schedule.elapsed ? "Ended" : !schedule.settings.on ? "Off" : schedule.next ? `Next ${whenText(schedule.next)}` : "Project archived");

function renderCalendar() {
	$("calendar").hidden = !state.schedules;
	if (!state.schedules) return;
	const mode = modeNow();
	const data = cal.data.get(+cal.month);
	const mine = state.schedules.filter((schedule) => shows(schedule.settings ?? schedule.proposal.settings));
	// Drawing again would take the focus from what the person is on, so the calendar is drawn only when it differs.
	const drawing = JSON.stringify([+cal.month, cal.project, mode, cal.earlier, dayKey(new Date()), data, state.schedules, state.projects.map((project) => project.name), [...answers]]);
	if (drawing !== cal.drawn) {
		cal.drawn = drawing;
		$("calendar-title").textContent = cal.month.toLocaleDateString("en", { month: "long", year: "numeric" });
		$("cal-filter-label").textContent = cal.project === undefined ? "All projects" : cal.project === null ? "No project" : projectName(cal.project) || "Project";
		$("cal-empty").hidden = !data || state.schedules.length > 0;
		const waiting = mine.filter((schedule) => schedule.proposal && !isWorkflow(schedule) && statusOf(infoOf(schedule)) === "waiting");
		$("cal-waiting").replaceChildren(...(waiting.length ? [el("p", "group-label", "Waiting for you"), ...waiting.map((schedule) => proposalCard(infoOf(schedule)))] : []));
		const entriesOn = entriesByDay(data ?? { runs: [], planned: {} });
		$("cal-body").replaceChildren(mode === "month" ? monthGrid(entriesOn) : agenda(entriesOn));
		scheduleList(mine);
		for (const button of $("cal-mode").children) button.setAttribute("aria-checked", String(button.dataset.mode === mode));
	}
	// A new list opens at its top, or at the day whose "+2 more" was chosen, just under the bar when the bar stays in view.
	if (cal.scrollTo && data) {
		const heading = cal.scrollTo !== "top" && mode === "list" && [...$("cal-body").querySelectorAll("[data-day]")].find((day) => Number(day.dataset.day) >= +cal.scrollTo);
		const bar = $("calendar").querySelector(".cal-head");
		$("calendar").scrollTop = heading ? heading.offsetTop - (getComputedStyle(bar).position === "sticky" ? bar.offsetHeight : 12) : 0;
		cal.scrollTo = null;
	}
}

// `remember` is false for a look at one full day, which is not a choice of view.
function setMode(mode, remember = true) {
	cal.mode = mode;
	if (remember) localStorage.setItem("scheduleView", mode);
	renderCalendar();
}
$("cal-mode").replaceChildren(
	...[["month", "Month"], ["list", "List"]].map(([mode, label]) => {
		const button = el("button", "", label);
		button.type = "button";
		button.dataset.mode = mode;
		button.setAttribute("role", "radio");
		button.addEventListener("click", () => {
			cal.earlier = false;
			cal.scrollTo = "top";
			setMode(mode);
		});
		return button;
	}),
);

function showMonth(month) {
	cal.month = month;
	cal.earlier = false;
	// Every month's grid is the same height, so it keeps its place. A list is a different list.
	cal.scrollTo = modeNow() === "list" ? "top" : null;
	// A month not seen yet is drawn when the Worker has answered, whole, or empty if that takes long enough to notice.
	if (cal.data.has(+month)) renderCalendar();
	else setTimeout(() => +cal.month === +month && renderCalendar(), 400);
	void refreshCalendar();
}
$("cal-prev").addEventListener("click", () => showMonth(new Date(cal.month.getFullYear(), cal.month.getMonth() - 1, 1)));
$("cal-next").addEventListener("click", () => showMonth(new Date(cal.month.getFullYear(), cal.month.getMonth() + 1, 1)));
$("cal-today").addEventListener("click", () => showMonth(monthOf(new Date())));
$("new-schedule").addEventListener("click", () => edit(null));

// Which project's schedules show. Archived projects are offered only while they still have schedules.
anchorPopover($("cal-filter-menu"), $("cal-filter"), "end");
$("cal-filter-menu").addEventListener("beforetoggle", (event) => {
	if (event.newState !== "open") return;
	const used = new Set(state.schedules.map((schedule) => (schedule.settings ?? schedule.proposal.settings).projectId));
	const choices = [[undefined, "All projects"], ...state.projects.filter((project) => !project.archived || used.has(project.id)).map((project) => [project.id, project.name]), [null, "No project"]];
	$("cal-filter-options").replaceChildren(
		...choices.map(([project, name]) => {
			const item = el("button", "menu-item");
			item.type = "button";
			item.setAttribute("role", "radio");
			item.setAttribute("aria-checked", String(project === cal.project));
			item.append(el("span", "cut grow", name), el("span", "option-check"));
			item.addEventListener("click", () => {
				$("cal-filter-menu").hidePopover();
				cal.project = project;
				history.replaceState(null, "", calendarPath());
				renderCalendar();
			});
			return item;
		}),
	);
});

// ---- One schedule, and its runs ----

let showing = null;
let runsRequest = 0;

export function openSchedule(id) {
	if (!byId(id)?.settings) return toast("That schedule is gone.", "alert");
	if (isWorkflow(byId(id))) return scheduleHooks.openWorkflow(id);
	showing = id;
	$("schedule-message").open = false;
	paintSchedule();
	$("schedule-runs").replaceChildren(el("p", "sessions-empty pending", "Loading runs…"));
	if (!$("schedule").open) $("schedule").showModal();
	void loadRuns();
}

function paintSchedule() {
	const schedule = byId(showing);
	if (!schedule?.settings) return $("schedule").close();
	const { settings } = schedule;
	$("schedule-title").textContent = settings.name;
	// The timezone is named only when the schedule keeps another one than the person is in.
	const { owner } = schedule;
	const facts = [owner && `${owner.name}’s`, settings.when, elsewhere(settings.timezone) && zoneName(settings.timezone), projectName(settings.projectId), modelText(settings)];
	const plan = planFor(settings.model);
	if (owner) {}
	else if (!plan) facts.push("Model unavailable");
	else if (!connected(plan)) facts.push(`${plan.name} not connected`);
	$("schedule-start").hidden = !plan || !!owner;
	$("schedule-foot").hidden = !!owner;
	const project = state.projects.find((other) => other.id === settings.projectId);
	const share = $("schedule-shared");
	share.hidden = !!owner || !isTeam(project);
	share.setAttribute("aria-checked", String(!!settings.shared));
	share.querySelector(".field-label").textContent = `Share with ${project?.name}`;
	share.querySelector(".field-help").textContent = settings.shared ? "Members can see this schedule and open its runs." : "Only you can see this schedule and its runs.";
	$("schedule-when").textContent = facts.filter(Boolean).join(" · ");
	$("schedule-switch").hidden = !!owner || !!schedule.elapsed;
	$("schedule-switch").setAttribute("aria-checked", String(settings.on));
	const waitsFor = settings.on && schedule.next;
	$("schedule-next").textContent = waitsFor ? "Next run" : "Runs";
	$("schedule-state").textContent = waitsFor ? whenText(schedule.next) : nextText(schedule);
	$("schedule-prompt").textContent = settings.prompt;
	const waits = schedule.proposal && statusOf(infoOf(schedule)) === "waiting";
	if (!waits) $("schedule-change").replaceChildren();
	else if ($("schedule-change").firstElementChild?.info.proposal !== schedule.proposal.id) $("schedule-change").replaceChildren(proposalCard(infoOf(schedule)));
}

async function loadRuns(before) {
	const id = showing;
	const request = ++runsRequest;
	const list = $("schedule-runs");
	try {
		const runs = await api("GET", `/schedules/${id}/runs?${new URLSearchParams({ ...(before && { before }), ...(byId(id)?.owner && { shared: 1 }) })}`);
		if (request !== runsRequest || showing !== id) return;
		const rows = runs.map(runRow);
		if (runs.length === 30) {
			const more = el("button", "run-row more");
			more.type = "button";
			more.append(icon("plus", "icon-sm"), el("span", "", "Earlier runs"));
			more.addEventListener("click", () => loadRuns(runs[runs.length - 1].at));
			rows.push(more);
		}
		if (before) list.querySelector(".more")?.replaceWith(...rows);
		else list.replaceChildren(...(rows.length ? rows : [el("p", "sessions-empty", "No runs yet.")]));
	} catch (error) {
		if (request === runsRequest && showing === id && !before) list.replaceChildren(el("p", "sessions-empty", error.message));
	}
}

// One run: when it was due, and how it went. A run whose session is kept opens it.
function runRow(run) {
	const row = el(run.session ? "button" : "div", "run-row");
	const took = run.state !== "running" && run.startedAt && run.endedAt - run.startedAt >= 1000 ? duration(run.endedAt - run.startedAt) : "";
	const detail = [STATE_NAMES[run.state], run.reason ?? took].filter(Boolean).join(" · ");
	row.append(runMark(run.state), el("span", "", whenText(run.at)), el("small", "cut", detail));
	row.title = detail;
	if (!run.session) return row;
	row.type = "button";
	row.append(icon("chevron-right", "icon-sm"));
	row.addEventListener("click", () => {
		$("schedule").close();
		scheduleHooks.openSession(run.session);
	});
	return row;
}

// Switches a schedule on or off. The switch moves at once, and moves back if the Worker refuses.
export async function setOn(schedule, on) {
	const before = { ...schedule };
	schedule.settings = { ...schedule.settings, on };
	if (!on) schedule.next = null;
	changed();
	try {
		putSchedule(schedule.id, await api("PUT", `/schedules/${schedule.id}`, bodyOf(schedule.settings)));
	} catch (error) {
		putSchedule(schedule.id, before);
		toast(error.message, "alert");
	}
}
$("schedule-switch").addEventListener("click", () => {
	const schedule = byId(showing);
	if (schedule?.settings) void setOn(schedule, !schedule.settings.on);
});

// One tap, both ways. Runs that already happened stay as they were.
$("schedule-shared").addEventListener("click", () => setShared(byId(showing)));
export async function setShared(schedule) {
	if (!schedule?.settings || schedule.sharing) return;
	const { settings } = schedule;
	const shared = !settings.shared;
	schedule.sharing = true;
	schedule.settings = { ...settings, shared };
	changed();
	try {
		putSchedule(schedule.id, await api("PATCH", `/schedules/${schedule.id}`, { shared }));
	} catch (error) {
		putSchedule(schedule.id, { ...schedule, settings, sharing: undefined });
		toast(error.message, "alert");
	}
}

$("schedule-run").addEventListener("click", async ({ currentTarget: button }) => {
	const id = showing;
	const plan = planFor(byId(id)?.settings?.model);
	if (!plan) return;
	if (!connected(plan)) return openPlan(plan.id);
	button.disabled = true;
	try {
		await api("POST", `/schedules/${id}/run`);
		scheduleHooks.refreshSessions();
		toast("Run started");
	} catch (error) {
		toast(error.message, "alert");
	}
	button.disabled = false;
	cal.data.clear();
	if (visible()) void refreshCalendar();
	if (showing === id && $("schedule").open) void loadRuns();
});

export const confirmDelete = (workflow) => confirmAction({ title: workflow ? "Delete this workflow?" : "Delete this schedule?", text: "It stops running, and its runs are deleted with their sessions. Sessions you wrote in are kept. This cannot be undone.", ok: workflow ? "Delete workflow" : "Delete schedule" });

$("schedule-edit").addEventListener("click", () => edit(byId(showing)));
$("schedule-delete").addEventListener("click", async () => {
	const schedule = byId(showing);
	if (!schedule) return;
	if (!await confirmDelete()) return;
	try {
		await api("DELETE", `/schedules/${schedule.id}`);
	} catch (error) {
		return toast(error.message, "alert");
	}
	$("schedule").close();
	putSchedule(schedule.id, null);
	scheduleHooks.refreshSessions();
	toast("Schedule deleted");
});

// ---- Making or changing a schedule ----

const form = $("schedule-form");
const fields = form.elements;
const KINDS = [["once", "Once"], ["days", "Days"], ["hours", "Hours"], ["month", "Monthly"]];
let editing = null;
let kind = "days";
let days = new Set();

const option = (value, label) => {
	const node = el("option", "", label);
	node.value = value;
	return node;
};
fields.hours.replaceChildren(...HOUR_STEPS.map((hours) => option(String(hours), hours === 1 ? "Hour" : `${hours} hours`)));

// Only an automatic choice follows a change of project or plan connections.
let pinnedModel, preferredEffort;
export function refreshScheduleModels() {
	if ($("schedule").open) paintSchedule();
	// A background refresh must not move a prompt in progress to another plan.
	if ($("schedule-editor").open) paintModels(fields.prompt.value ? fields.model.value : undefined);
}
function paintModels(model = pinnedModel) {
	const project = state.projects.find(item => item.id === fields.project.value);
	fillModels(fields.model, model || startingModel(project, localStorage.getItem("model")));
	paintEffort();
}
function paintEffort() {
	const efforts = effortsFor(fields.model.value);
	fields.effort.disabled = !efforts.length;
	if (!efforts.length) return fields.effort.replaceChildren(option("", "Unavailable"));
	fields.effort.replaceChildren(...efforts.map((effort) => option(effort.value, effort.name)));
	fields.effort.value = chosenEffort(efforts, preferredEffort).value;
}
function paintShare() {
	const project = state.projects.find((other) => other.id === fields.project.value);
	fields.shared.hidden = !isTeam(project);
	fields.shared.querySelector(".field-label").textContent = `Share with ${project?.name ?? "project"}`;
}
fields.shared.onclick = () => { fields.shared.ariaChecked = String(fields.shared.ariaChecked !== "true"); };
fields.project.addEventListener("change", () => {
	// Another project has other people, so sharing starts again from private.
	fields.shared.ariaChecked = String(fields.project.value === editing?.settings.projectId && !!editing.settings.shared);
	paintShare();
	paintModels();
});
fields.model.addEventListener("change", () => {
	pinnedModel = fields.model.value;
	paintEffort();
});
fields.effort.addEventListener("change", () => {
	preferredEffort = fields.effort.value;
});

$("repeat-kind").replaceChildren(
	...KINDS.map(([value, label]) => {
		const button = el("button", "", label);
		button.type = "button";
		button.dataset.kind = value;
		button.setAttribute("role", "radio");
		button.addEventListener("click", () => {
			kind = value;
			paintRepeat();
		});
		return button;
	}),
);
$("repeat-days").replaceChildren(
	...WEEKDAYS.map((_, index) => WEEKDAYS[(index + FIRST_DAY) % 7]).map((day) => {
		const button = el("button", "", DAY_NAMES[day].slice(0, 3));
		button.type = "button";
		button.dataset.day = day;
		button.setAttribute("aria-label", DAY_NAMES[day]);
		button.addEventListener("click", () => {
			if (days.has(day)) days.delete(day);
			else days.add(day);
			paintRepeat();
		});
		return button;
	}),
);

// The timing options share one row, so choosing another moves nothing.
function paintRepeat() {
	for (const button of $("repeat-kind").children) button.setAttribute("aria-checked", String(button.dataset.kind === kind));
	for (const button of $("repeat-days").children) button.setAttribute("aria-pressed", String(days.has(button.dataset.day)));
	$("repeat-date-field").hidden = fields.date.disabled = kind !== "once";
	$("repeat-days-field").hidden = kind !== "days";
	$("repeat-hours-field").hidden = fields.hours.disabled = kind !== "hours";
	$("repeat-month-field").hidden = fields.monthDay.disabled = kind !== "month";
	$("repeat-at-label").textContent = kind === "hours" ? "First run of the day" : "At";
}

function edit(schedule) {
	editing = schedule;
	const settings = schedule?.settings;
	$("schedule-heading").textContent = schedule ? "Edit schedule" : "New schedule";
	$("schedule-submit").textContent = schedule?.elapsed ? "Reschedule" : schedule ? "Save changes" : "Create schedule";
	$("schedule-error").textContent = "";
	fields.name.value = settings?.name ?? "";
	fields.prompt.value = settings?.prompt ?? "";
	// A schedule keeps its project in the list even after the project was archived.
	const projects = state.projects.filter((project) => !project.archived || project.id === settings?.projectId);
	fields.project.replaceChildren(option("", "No project"), ...projects.map((project) => option(project.id, project.name)));
	fields.project.value = (settings ? settings.projectId : cal.project) ?? "";
	fields.shared.ariaChecked = String(!!settings?.shared);
	paintShare();
	const repeat = settings?.repeat ?? { days: ["mon", "tue", "wed", "thu", "fri"], at: "09:00" };
	// Add a calendar day in the schedule's timezone, even across a clock change.
	const today = new Date().toLocaleDateString("sv-SE", { timeZone: settings?.timezone ?? ZONE });
	fields.date.min = today;
	fields.date.value = repeat.date ?? new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
	kind = "date" in repeat ? "once" : "hours" in repeat ? "hours" : "monthDay" in repeat ? "month" : "days";
	days = new Set(repeat.days ?? ["mon", "tue", "wed", "thu", "fri"]);
	fields.hours.value = String(repeat.hours ?? 6);
	fields.monthDay.value = String(repeat.monthDay ?? 1);
	fields.at.value = repeat.at;
	pinnedModel = settings?.model;
	preferredEffort = settings?.effort ?? localStorage.getItem("effort");
	paintModels();
	$("schedule-zone").textContent = `Times are in ${settings && elsewhere(settings.timezone) ? zoneName(settings.timezone) : "your timezone"}.`;
	paintRepeat();
	form.scrollTop = 0;
	$("schedule-editor").showModal();
}

form.addEventListener("submit", async (event) => {
	event.preventDefault();
	const at = fields.at.value.slice(0, 5);
	if (kind === "days" && !days.size) return void ($("schedule-error").textContent = "Choose at least one day.");
	if (!fields.effort.value) return void ($("schedule-error").textContent = "Choose an available model for this schedule.");
	const repeat =
		kind === "once" ? { date: fields.date.value, at }
		: kind === "hours" ? { hours: Number(fields.hours.value), at }
		: kind === "month" ? { monthDay: Number(fields.monthDay.value), at }
		: { days: WEEKDAYS.filter((day) => days.has(day)), at };
	const schedule = editing;
	const settings = {
		name: fields.name.value,
		prompt: fields.prompt.value,
		repeat,
		timezone: schedule?.settings.timezone ?? ZONE,
		projectId: fields.project.value || null,
		model: fields.model.value,
		effort: fields.effort.value,
		shared: !fields.shared.hidden && fields.shared.ariaChecked === "true",
		on: schedule?.elapsed || (schedule?.settings.on ?? true),
	};
	$("schedule-submit").disabled = true;
	try {
		const saved = await api(schedule ? "PUT" : "POST", schedule ? `/schedules/${schedule.id}` : "/schedules", settings);
		$("schedule-editor").close();
		putSchedule(saved.id, saved);
		toast(schedule ? "Schedule saved" : "Schedule created");
	} catch (error) {
		$("schedule-error").textContent = error.message;
	} finally {
		$("schedule-submit").disabled = false;
	}
});
