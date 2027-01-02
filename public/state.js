// What the page knows, shared by its modules: who is signed in (their profile and plan connections),
// their projects, sessions, MCP servers and schedules, and the session that is open. `view` is "projects", "schedules",
// "workflows", "workflow", "artifacts" or "artifact" while one of those takes the open session's place. A session with `run` set is a schedule's
// run that nobody wrote in or kept, which newer runs push out.
export const state = { me: null, projects: [], project: null, sessions: [], servers: null, schedules: null, workflows: null, current: null, view: "session" };
export const listed = (id) => state.sessions.find((s) => s.id === id);
// The person whose shared session this is, or undefined for one's own. Their row carries it from the Worker.
export const hostOf = (session = state.current) => listed(session?.id)?.owner;
// Whether anyone else is in a project, which is when sharing something with it means anything.
export const isTeam = (project) => !!(project?.owner || project?.members?.length);
// Whether a session can be shared with it. Someone invited reads it as soon as they join.
export const canShareWith = (project) => isTeam(project) || !!project?.invites?.length;
// Whether this person configures a project and manages its people. The owner always does. The Worker checks it again.
export const canManage = (project) => !project?.owner || roleIn(project) === "admin";
const roleIn = (project) => project.members?.find((member) => member.id === state.me?.id)?.role;
export const familyRoot = (row) => row?.parentId ? listed(row.parentId) : row;
// What started a session when the person did not: a schedule or Slack. Theirs, and an agent's threads, have no mark.
export const originOf = (row) => row?.scheduleId ? "schedule" : row?.slackThread || row?.ephemeralUntil ? "slack" : null;
// What a row's one mark says. A new turn covers an answer nobody read until it ends, but not someone who is waiting.
export const workOf = (row) => row.mention ? "unread" : row.running ? "working" : row.unread ? "unread" : "";
// A session whose threads are folded away speaks for them too, and first for what the person can read.
export const familyWork = (rows) => ["unread", "working"].find((work) => rows.some((row) => workOf(row) === work)) ?? "";
const QUIET_MS = 7 * 24 * 3_600_000;
// Restore the parent first, even when a thread has its own archive deadline.
export function archivedBy(row) {
	const root = familyRoot(row);
	return root?.deleteAt ? root : row?.deleteAt ? row : null;
}
export const hasDraft = (session) => !!(session?.draft?.text || session?.draft?.images?.length);
export function readyToSend({ text, images = [], dictating } = {}) {
	return !dictating && !!(text?.trim() || images.length) && images.length <= 4 && images.every(image => image.data);
}

// The stream confirms a local send after workspace setup. Keep its clock and row together.
// A follow-up that becomes a new turn gets a fresh clock even when its row is already visible.
export function beginTurn(session, event) {
	const { sent } = session;
	session.started = true;
	if (!event.followupId) session.sent = null;
	if (sent && !event.followupId && !event.agent && !event.scheduled && !event.approved &&
		sent.text === event.text && (sent.previews ?? []).join() === (event.previews ?? []).join()) {
		sent.confirmed = true;
		return true;
	}
	session.startedAt = session.ready ? Date.now() : -1;
	return false;
}

// Keep the sidebar in project directory order, with unfiled sessions last. The index itself stays in
// recent activity order for search and project pages. A session nobody wrote in for a week, with nothing new in it, is
// filed under its project's Older. Opening a row never files it anew, so it stays under the pointer that chose it:
// one read a moment ago (`kept`) goes to Older only on the next visit.
export function sessionListing(sessions, projects, open, now = Date.now()) {
	const ids = new Set(sessions.map(row => row.id));
	const threads = new Map();
	const roots = [];
	for (const row of sessions) {
		if (row.deleteAt || !ids.has(row.parentId)) {
			roots.push(row);
			continue;
		}
		if (!threads.has(row.parentId)) threads.set(row.parentId, []);
		threads.get(row.parentId).push(row);
	}
	// Even sessions started in the same millisecond keep their places across refreshes.
	const byId = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
	roots.sort((a, b) => b.createdAt - a.createdAt || byId(a, b));
	for (const list of threads.values()) list.sort((a, b) => a.createdAt - b.createdAt || byId(a, b));

	const groups = new Map(projects.map(project => [project.id, { project, rows: [], older: [] }]));
	const unfiled = { project: null, rows: [], older: [] };
	const archived = [];
	for (const row of roots) {
		if (row.deleteAt) archived.push(row);
		else {
			const group = groups.get(row.projectId) ?? unfiled;
			if (group.project?.archived && row.id !== open && !threads.get(row.id)?.some(thread => thread.id === open)) continue;
			const quiet = [row, ...threads.get(row.id) ?? []].every((each) => !workOf(each) && !each.kept && each.updatedAt < now - QUIET_MS);
			group[quiet ? "older" : "rows"].push(row);
		}
	}
	archived.sort((a, b) => b.deleteAt - a.deleteAt);
	return { groups: [...groups.values(), unfiled].filter(group => group.rows.length || group.older.length), threads, archived };
}

// Where to go once the open session is archived: a thread's session, or the session next in its project's list, the one
// below before the one above. Older comes last, because it is folded away. Without an `id` it is the project's page.
export function nextTo(row) {
	if (row.parentId && listed(row.parentId)) return { id: row.parentId };
	const project = state.projects.find((each) => each.id === row.projectId);
	// An archived project still lists its own on its page.
	const projects = state.projects.map((each) => each === project ? { ...each, archived: false } : each);
	const { rows = [], older = [] } = sessionListing(state.sessions, projects, row.id).groups.find((group) => group.project?.id === project?.id) ?? {};
	const [own, other] = rows.includes(row) ? [rows, older[0]] : [older, rows.at(-1)];
	const at = own.indexOf(row);
	return { id: (own[at + 1] ?? own[at - 1] ?? other)?.id ?? null, projectId: project?.id ?? null };
}

// A browser keeps pictures by address. Naming the picture keeps one account's photo from showing for the next.
export const avatarPath = (profile) => `/auth/avatar?${new URLSearchParams({ of: profile.avatar })}`;

// /me lists eligible plans in picker order, whether or not they're connected. A saved session
// can only change models within its own plan. Without access its history stays read-only.
export const providers = () => state.me?.providers ?? [];
export const planFor = (model) => providers().find(plan => plan.models.some(option => option.value === model));
// Only the owner of a shared session changes its model.
export const modelsFor = (session) => session?.id ? (planFor(sessionModel(session))?.models ?? []).filter(option => !hostOf(session) || option.value === session.model) : providers().flatMap(plan => plan.models);
export const connected = (plan) => !!plan && state.me[plan.id]?.state === "connected";

export function startingModel(project, last) {
	if (planFor(project?.defaultModel)) return project.defaultModel;
	const previous = planFor(last);
	if (connected(previous)) return last;
	const firstConnected = providers().find(connected);
	if (firstConnected) return firstConnected.models[0].value;
	return previous ? last : providers()[0]?.models[0].value;
}

// A background refresh never redirects a draft. Deliberately changing projects applies the
// new default unless the person chose a model or the draft's plan has since gone away.
export function sessionModel(session, project, last, { projectChanged = false } = {}) {
	if (session.id) return session.model ?? "opus";
	if (session.draft?.model) return session.draft.model;
	if (session.sending || (hasDraft(session) && (!projectChanged || !connected(planFor(session.model))))) return session.model;
	return startingModel(project, last);
}

const EFFORTS = [
	{ value: "low", label: "Low", name: "Low", hint: "Quick answers with little thinking." },
	{ value: "medium", label: "Med", name: "Medium", hint: "Some thinking before each step." },
	{ value: "high", label: "High", name: "High", hint: "Thorough. A good default." },
	{ value: "xhigh", label: "XHigh", name: "Extra high", hint: "More thinking for hard problems." },
	{ value: "max", label: "Max", name: "Max", hint: "As much thinking as it needs. Slowest." },
];
const effortOption = (value) => EFFORTS.find(option => option.value === value) ?? { value, label: value, name: value, hint: "" };
export const effortsFor = (model) => planFor(model)?.efforts.map(effortOption) ?? [];
export function chosenEffort(efforts, value) {
	const match = efforts.find(option => option.value === value);
	if (match) return match;
	if (value === "max") return efforts.at(-1);
	return efforts.find(option => option.value === "high") ?? efforts[0];
}

export function modelText({ model, effort }) {
	if (!model) return "";
	const name = modelsFor().find(option => option.value === model)?.label ?? model;
	return effort ? `${name} · ${effortOption(effort).name} effort` : name;
}

// Old rate limit events didn't name the provider. Their session still does.
export const usageKey = (id) => `usage:${id}:${state.me.profile?.email ?? ""}`;
export function usagePlan(event, model) {
	return event.provider == null ? planFor(model) : providers().find(plan => plan.id === event.provider);
}
export function usageWindows(plan, info) {
	const reported = info?.unifiedWindows ?? {};
	const labels = Object.entries(plan.usageWindows);
	if (plan.showOtherUsageWindows) {
		for (const key of Object.keys(reported).sort()) if (!Object.hasOwn(plan.usageWindows, key)) labels.push([key, key]);
	}
	return labels.flatMap(([key, label]) => {
		const used = reported[key]?.utilization;
		return Number.isFinite(used) ? [{ label, percent: Math.round(used * 100) }] : [];
	});
}

// ---- Getting ready ----

// Connected means signed in, given a token of the person's own, or a server that asked for neither.
export const serviceConnected = (server) => !!server && !!(server.oauth.signedIn || server.headerNames?.length || server.oauth.open);

// What a person connects before work in a project goes well, in the order it matters. `done` is undefined until the
// project's own connections are known. Without a project, GitHub is how the first one finds its repository.
export function readySteps(project, { planned, account, servers }) {
	const steps = [{ name: "plan", done: planned, required: true }];
	const github = account?.find((server) => server.name === "github");
	if (github && (github.oauth.signedIn || github.builtin?.ready) && (!project || project.repo)) {
		// A private repository can't be cloned without it.
		steps.push({ name: "github", done: github.oauth.signedIn, required: !!project?.accountCheckout });
	}
	for (const { name, title, url } of project?.suggested ?? []) {
		const server = servers?.find((item) => item.name === name);
		if (server?.builtin && !server.builtin.ready && !server.oauth.signedIn) continue;
		steps.push({ name, title, url, done: servers ? serviceConnected(server) : undefined, required: false });
	}
	return steps;
}
