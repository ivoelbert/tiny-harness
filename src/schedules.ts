// Schedules: a saved message the harness sends once or repeatedly, each time to a new session. This file has no
// storage or network code. It checks what a schedule may hold, says in words when one runs, and works out the
// instants of its runs in the person's timezone. The account's registry stores schedules and starts their runs.
//
// A schedule uses one of four shapes, never cron syntax, so every schedule reads back as a short phrase, a small
// form can edit it, and none can run more often than once an hour:
//   { date: "2027-01-15", at: "09:00" }    once, on this local date
//   { days: ["mon", "wed"], at: "09:00" }  on these weekdays, and every day when all seven are named
//   { hours: 6, at: "03:00" }              every 6 hours; `at` is the day's first run
//   { monthDay: 31, at: "09:00" }          on that day of each month, or on the last day of a shorter month
//
// A workflow is a schedule with steps (workflows.ts). It can also start without a time of its own:
//   { event: "issue_opened", repo: "owner/repo" }  when that happens on GitHub (triggers.ts)
//   { event: "mcp" | "webhook", when: "…", … }     when that happens in any other service (happenings.ts)
//   { manual: true }                               when the person, or an agent they ask, runs it

// With its extension, so that Node can load this file in the tests.
import { PUBLIC_PLANS, modelChoices, preferences, type Plans, type Preferences } from "./providers.ts";
import { isHappening, listensTo, parseHappening, type HappeningRule } from "./happenings.ts";
import { parseSteps, type Step, type Trace } from "./workflows.ts";

export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
// The gaps that divide a day evenly, so a schedule runs at the same hours every day.
export const HOUR_STEPS = [1, 2, 3, 4, 6, 8, 12];

type Once = { date: string; at: string };
type Recurring = { days: Weekday[]; at: string } | { hours: number; at: string } | { monthDay: number; at: string };
// Without `workflow` or `branch`, any of them counts.
export type GitHubRule =
	| { event: "workflow_failed"; repo: string; workflow?: string; branch?: string }
	| { event: "issue_opened" | "pull_request_opened" | "pull_request_merged"; repo: string }
	| { event: "issue_labeled"; repo: string; label: string };
export type Timed = Once | Recurring;
export type Repeat = Timed | GitHubRule | HappeningRule | { manual: true };
// A workflow has `steps` and an empty prompt.
export type ScheduleSettings = Preferences & { projectId: string | null; name: string; prompt: string; steps?: Step[]; repeat: Repeat; timezone: string; on: boolean; shared?: boolean };
export const timed = (repeat: Repeat): repeat is Timed => "at" in repeat;
export const happening = (repeat: Repeat): repeat is HappeningRule => isHappening(repeat);

// `shared` lets the project's members see a schedule and open the sessions of its later runs.
// A run is "running" from its start to the end of its session's first turn. "skipped" is a run the harness did
// not start, and `reason` says why. A workflow's run also has a name, what came of it in a few words, and the way it
// went. It is still "running" while `waits` says what it waits for.
export type RunState = "running" | "done" | "failed" | "stopped" | "skipped";
export type RunInfo = { id: number; schedule: string; at: number; state: RunState; session: string | null; reason: string | null; startedAt: number | null; endedAt: number | null; title?: string; out?: string; waits?: string; trace?: Trace };

export const MAX_PROMPT_CHARS = 20_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

// ---- Checking ----

export const PAST_DATE = "Choose a future date and time for a one-time run.";
const REPEAT_HELP = `For a one-time run, use "repeat": {"date": "YYYY-MM-DD", "at": "09:00"}. For recurring runs, "repeat" is one of {"days": ["mon", "wed", "fri"], "at": "09:00"}, {"hours": 6, "at": "09:00"} with hours of ${HOUR_STEPS.join(", ")}, or {"monthDay": 1, "at": "09:00"}. Times are 24-hour HH:MM.`;

const START_HELP = `"start" is one of {"days": ["mon", "wed"], "at": "09:00"}, {"hours": 6, "at": "09:00"}, {"monthDay": 1, "at": "09:00"}, {"date": "YYYY-MM-DD", "at": "09:00"}, {"event": "workflow_failed", "workflow": "Release", "branch": "main"} with workflow and branch optional, {"event": "issue_opened"}, {"event": "issue_labeled", "label": "agent"}, {"event": "pull_request_opened"}, {"event": "pull_request_merged"}, or {"manual": true}. Times are 24-hour HH:MM. An event is on the project's own GitHub repository unless "repo" is another "owner/repo". For anything that happens in another service, use {"event": "mcp", …} or {"event": "webhook", …}: see tiny workflows --help.`;

const clock = (at: unknown) => (typeof at === "string" ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(at) : null);
const two = (n: number) => String(n).padStart(2, "0");

function parseEvent(input: Record<string, unknown>): GitHubRule | undefined {
	const { event, repo, workflow, branch, label, ...other } = input;
	if (Object.keys(other).length || typeof repo !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[\w.-]{1,100}$/.test(repo) || /\/\.{1,2}$/.test(repo)) return undefined;
	const text = (value: unknown) => (typeof value === "string" && value.length <= 200 && !/\p{Cc}/u.test(value) ? value.trim() : undefined);
	if (event === "issue_opened" || event === "pull_request_opened" || event === "pull_request_merged") return { event, repo };
	if (event === "issue_labeled") {
		const named = text(label);
		return named ? { event, repo, label: named } : undefined;
	}
	const [named, on] = [text(workflow ?? ""), text(branch ?? "")];
	if (event !== "workflow_failed" || named === undefined || on === undefined) return undefined;
	return { event, repo, ...(named && { workflow: named }), ...(on && { branch: on }) };
}

const parseStart = (input: unknown): Repeat | { error: string } | undefined => {
	if (typeof input !== "object" || input === null) return undefined;
	if (isHappening(input)) return parseHappening(input as Record<string, unknown>);
	if ("event" in input) return parseEvent(input as Record<string, unknown>);
	return "manual" in input ? (input.manual === true && Object.keys(input).length === 1 ? { manual: true } : undefined) : parseRepeat(input);
};

// Returns the recurrence in its one stored form: weekdays in week order, and an hourly rule's first run of the day.
export function parseRepeat(input: unknown): Timed | undefined {
	if (typeof input !== "object" || input === null) return undefined;
	const { date, days, hours, monthDay, at } = input as Record<string, unknown>;
	const time = clock(at);
	if (!time || [date, days, hours, monthDay].filter((value) => value !== undefined).length !== 1) return undefined;
	if (date !== undefined) {
		if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
		// Date.parse normalizes some impossible dates into the following month.
		const midnight = Date.parse(date);
		if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date) return undefined;
		return { date, at: time[0] };
	}
	if (days !== undefined) {
		if (!Array.isArray(days) || days.length === 0 || !days.every((day) => WEEKDAYS.includes(day))) return undefined;
		return { days: WEEKDAYS.filter((day) => days.includes(day)), at: time[0] };
	}
	if (hours !== undefined) {
		if (typeof hours !== "number" || !HOUR_STEPS.includes(hours)) return undefined;
		return { hours, at: `${two(Number(time[1]) % hours)}:${time[2]}` };
	}
	if (typeof monthDay !== "number" || !Number.isInteger(monthDay) || monthDay < 1 || monthDay > 31) return undefined;
	return { monthDay, at: time[0] };
}

export function validTimezone(timezone: unknown): timezone is string {
	if (typeof timezone !== "string" || timezone.length > 64) return false;
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: timezone });
		return true;
	} catch {
		return false;
	}
}

// Checks what the page or the agent sent for a schedule. Each refusal says what to send instead, because the
// agent reads it too. `approved` holds the steps a workflow already has, for a change to something else.
export function parseSchedule(input: unknown, plans: Plans = PUBLIC_PLANS, defaultModel: Preferences["model"] = plans[0].models[0].value, approved?: Step[]): ScheduleSettings | { error: string } {
	if (typeof input !== "object" || input === null || Array.isArray(input)) return { error: `Send one JSON object with "name", "prompt", and "repeat".` };
	const { name, prompt, repeat, timezone, projectId = null, model = defaultModel, effort = "high", on = true, shared, steps } = input as Record<string, unknown>;
	const title = typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "";
	if (!title || title.length > 64 || /\p{Cc}/u.test(title)) return { error: `"name" is a name of 1 to 64 characters, such as "Close stale issues".` };
	const flow = steps !== undefined && steps !== approved ? parseSteps(steps) : approved;
	if (flow && "error" in flow) return flow;
	if (!flow && (typeof prompt !== "string" || prompt.trim() === "" || prompt.length > MAX_PROMPT_CHARS)) return { error: `"prompt" is the message each run starts with, up to ${MAX_PROMPT_CHARS} characters.` };
	const rule = flow ? parseStart(repeat) : parseRepeat(repeat);
	if (!rule) return { error: flow ? START_HELP : REPEAT_HELP };
	if ("error" in rule) return rule;
	if (!validTimezone(timezone)) return { error: `"timezone" is an IANA timezone, such as "America/Argentina/Cordoba".` };
	if ("date" in rule && nextAfter(rule, timezone, Date.now()) === null) return { error: PAST_DATE };
	if (projectId !== null && (typeof projectId !== "string" || !projectId)) return { error: "No such project." };
	const choice = { model, effort };
	if (!preferences(choice, plans)) return { error: modelChoices(plans) };
	if (typeof on !== "boolean") return { error: `"on" is true or false.` };
	if (shared !== undefined && typeof shared !== "boolean") return { error: `"shared" is true to let the project’s members see the schedule and its runs, or false.` };
	return { ...(shared !== undefined && { shared: shared && projectId !== null }), projectId: projectId as string | null, name: title, ...(flow ? { prompt: "", steps: flow } : { prompt: (prompt as string).trim() }), repeat: rule, timezone, ...choice, on };
}

// ---- In words ----

const DAY_NAMES: Record<Weekday, string> = { sun: "Sunday", mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday" };
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;

// When a schedule runs, as the page and the agent read it: "every day · 09:00".
export function describe(repeat: Repeat): string {
	if ("manual" in repeat) return "when you run it";
	if (happening(repeat)) return `when ${repeat.when}`;
	if ("event" in repeat) {
		return repeat.event === "workflow_failed" ? `when ${repeat.workflow ? `“${repeat.workflow}”` : "a workflow"} fails${repeat.branch ? ` on ${repeat.branch}` : ""}`
			: repeat.event === "issue_labeled" ? `when an issue gets the label “${repeat.label}”`
			: repeat.event === "issue_opened" ? "when someone opens an issue"
			: repeat.event === "pull_request_merged" ? "when a pull request is merged"
			: "when someone opens a pull request";
	}
	if ("date" in repeat) {
		const day = new Date(repeat.date).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
		return `once on ${day} · ${repeat.at}`;
	}
	if ("hours" in repeat) return repeat.hours === 1 ? `every hour at :${repeat.at.slice(3)}` : `every ${repeat.hours} hours from ${repeat.at}`;
	if ("monthDay" in repeat) return `monthly on the ${ordinal(repeat.monthDay)} · ${repeat.at}`;
	const days = repeat.days.join(" ");
	const which =
		repeat.days.length === 7 ? "every day"
		: days === "mon tue wed thu fri" ? "weekdays"
		: days === "sun sat" ? "weekends"
		: repeat.days.length === 1 ? `every ${DAY_NAMES[repeat.days[0]]}`
		: repeat.days.map((day) => DAY_NAMES[day].slice(0, 3)).join(", ");
	return `${which} · ${repeat.at}`;
}

// What starts a workflow, as the first step on its map: "Every Tuesday at 16:00".
// `detail` says what it listens to, for whoever wants to know before they approve it.
export function starts(repeat: Repeat): { who: string; text: string; detail?: string } {
	const text = describe(repeat).replace(" · ", " at ").replace("every hour at :", "every hour, at minute ");
	if (happening(repeat)) return { who: repeat.event === "mcp" ? repeat.server : repeat.from.toLowerCase().replace(/[^a-z0-9]+/g, "-"), text: text[0].toUpperCase() + text.slice(1), detail: listensTo(repeat) };
	return { who: "event" in repeat ? "github" : timed(repeat) ? "calendar" : "you", text: text[0].toUpperCase() + text.slice(1) };
}

// An instant as a person in that timezone reads it: "Tue 15 Dec 2026, 09:00".
export function localLabel(ms: number, timezone: string): string {
	return new Intl.DateTimeFormat("en-GB", { timeZone: timezone, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms).replace(",", "");
}

// ---- When ----

const formats = new Map<string, Intl.DateTimeFormat>();

// The wall clock a timezone shows at an instant, as the instant at which UTC shows the same.
function wallAt(ms: number, timezone: string): number {
	let format = formats.get(timezone);
	if (!format) {
		format = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
		formats.set(timezone, format);
	}
	const parts: Record<string, number> = {};
	for (const part of format.formatToParts(ms)) if (part.type !== "literal") parts[part.type] = Number(part.value);
	return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

const offsetAt = (ms: number, timezone: string) => wallAt(ms, timezone) - Math.floor(ms / 1000) * 1000;

// The instant a timezone's clock shows `wall`. A time the clock skips, when it is set forward, runs as much later
// as the clock moved. A time the clock shows twice, when it is set back, runs the first time.
function instantOf(wall: number, timezone: string, before: number, after: number): number {
	if (before === after) return wall - before;
	const [first, second] = [wall - before, wall - after];
	const shown = (ms: number) => wallAt(ms, timezone) === wall;
	if (shown(first) && shown(second)) return Math.min(first, second);
	return shown(second) ? second : first;
}

// The times of day a recurrence runs on a calendar day, in minutes after midnight, or none when it skips the day.
function minutesOn(repeat: Recurring, day: Date): number[] {
	const [hour, minute] = repeat.at.split(":").map(Number);
	const start = hour * 60 + minute;
	if ("hours" in repeat) return Array.from({ length: 24 / repeat.hours }, (_, index) => start + index * repeat.hours * 60);
	if ("days" in repeat) return repeat.days.includes(WEEKDAYS[day.getUTCDay()]) ? [start] : [];
	const lastDay = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).getUTCDate();
	return day.getUTCDate() === Math.min(repeat.monthDay, lastDay) ? [start] : [];
}

// A one-time run may be years away. Resolve it directly with the same clock-change rules as recurring runs.
function onceAt(repeat: Once, timezone: string): number {
	const midnight = Date.parse(repeat.date);
	return instantOf(Date.parse(`${repeat.date}T${repeat.at}Z`), timezone, offsetAt(midnight - DAY_MS, timezone), offsetAt(midnight + 2 * DAY_MS, timezone));
}

// Every run of a schedule from `from` up to, not including, `to`, in order.
export function occurrences(repeat: Repeat, timezone: string, from: number, to: number): number[] {
	if (!timed(repeat)) return [];
	if ("date" in repeat) {
		const at = onceAt(repeat, timezone);
		return at >= from && at < to ? [at] : [];
	}
	const found = new Set<number>();
	// Calendar days are counted as UTC midnights of the timezone's own dates. A day early and a day late cover
	// the hours by which the timezone's date differs from UTC's.
	const firstDay = Math.floor(wallAt(from, timezone) / DAY_MS) * DAY_MS - DAY_MS;
	const lastDay = Math.floor(wallAt(to, timezone) / DAY_MS) * DAY_MS + DAY_MS;
	for (let midnight = firstDay; midnight <= lastDay; midnight += DAY_MS) {
		const minutes = minutesOn(repeat, new Date(midnight));
		if (minutes.length === 0) continue;
		// The clock's offset well before and well after this day. They differ only around a change of the clock.
		const before = offsetAt(midnight - DAY_MS, timezone);
		const after = offsetAt(midnight + 2 * DAY_MS, timezone);
		for (const minute of minutes) {
			const at = instantOf(midnight + minute * 60_000, timezone, before, after);
			if (at >= from && at < to) found.add(at);
		}
	}
	return [...found].sort((a, b) => a - b);
}

// The first run after `after`. Every recurrence runs at least once a month, and what has no time has none.
export function nextAfter(repeat: Repeat, timezone: string, after: number): number | null {
	if (!timed(repeat)) return null;
	if ("date" in repeat) {
		const at = onceAt(repeat, timezone);
		return at > after ? at : null;
	}
	const soon = occurrences(repeat, timezone, after + 1, after + 2 * DAY_MS);
	return soon[0] ?? occurrences(repeat, timezone, after + 1, after + 63 * DAY_MS)[0];
}
