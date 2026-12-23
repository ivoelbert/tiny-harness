// Who can reach what in a shared project. A project lives in its owner's registry, which alone says who its
// members are. Members' registries hold a copy of its settings. Sessions stay in their creator's registry and
// run on the creator's plan and connections, whoever writes in them.
import type { Project } from "./projects";
import type { ScheduleInfo, SessionInfo } from "./registry";
import type { RunInfo } from "./schedules";

export type Person = { id: string; name: string };
export type Member = Person & { email: string };
export type SharedSession = SessionInfo & { owner: Person };
export type Access = { role: "owner" } | { role: "member"; owner: Person; projectId: string };

// The people this account shares projects with, checked with each project's owner on every use, so a stale
// copy never keeps a removed member in.
async function circle(env: Env, user: string, only?: string[]) {
	const projects = (await env.REGISTRY.getByName(user).projects()).filter(p => (p.owner || p.members?.length) && (!only || only.includes(p.id)));
	const people = new Map<string, Person & { projects: string[] }>();
	await Promise.all(projects.map(async (project) => {
		const host = project.owner?.id ?? user;
		for (const { id, name } of await env.REGISTRY.getByName(host).people(project.id, host, user)) {
			if (id === user) continue;
			const person = people.get(id) ?? { id, name, projects: [] };
			person.projects.push(project.id);
			people.set(id, person);
		}
	}));
	return [...people.values()];
}

export async function inProject(env: Env, user: string, { id, owner }: Pick<Project, "id" | "owner">) {
	const host = owner?.id ?? user;
	return (await env.REGISTRY.getByName(host).people(id, host, user)).length > 0;
}

// Other people's shared sessions and their threads, the most recently used first.
export async function sharedSessions(env: Env, user: string, filter: { projects?: string[]; id?: string; before?: { at: number; id: string }; limit?: number } = {}): Promise<SharedSession[]> {
	const lists = await Promise.all((await circle(env, user, filter.projects)).map(async ({ projects, ...owner }) =>
		(await env.REGISTRY.getByName(owner.id).sharedIn(projects, filter)).map(session => ({ ...session, owner }))));
	return lists.flat().sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : -1));
}

// The one rule for opening a session. A made-up ID finds nothing in any registry and never reaches a Durable Object.
export async function accessTo(env: Env, user: string, session: string): Promise<Access | undefined> {
	if (await env.REGISTRY.getByName(user).preferencesFor(session)) return { role: "owner" };
	const [found] = await sharedSessions(env, user, { id: session });
	if (found?.projectId) return { role: "member", owner: found.owner, projectId: found.projectId };
}

export async function sharedSchedules(env: Env, user: string): Promise<(ScheduleInfo & { owner: Person })[]> {
	const lists = await Promise.all((await circle(env, user)).map(async ({ projects, ...owner }) =>
		(await env.REGISTRY.getByName(owner.id).schedulesIn(projects)).map(schedule => ({ ...schedule, owner }))));
	return lists.flat();
}

export async function sharedRuns(env: Env, user: string, schedule: string, before: number, limit: number): Promise<RunInfo[]> {
	const lists = await Promise.all((await circle(env, user)).map(({ id, projects }) => env.REGISTRY.getByName(id).runsOf(schedule, before, limit, projects)));
	return lists.flat();
}

export async function sharedCalendar(env: Env, user: string, from: number, to: number) {
	const calendar: { runs: RunInfo[]; planned: Record<string, number[]> } = { runs: [], planned: {} };
	for (const theirs of await Promise.all((await circle(env, user)).map(({ id, projects }) => env.REGISTRY.getByName(id).calendar(from, to, projects)))) {
		calendar.runs.push(...theirs.runs);
		Object.assign(calendar.planned, theirs.planned);
	}
	calendar.runs.sort((a, b) => a.at - b.at);
	return calendar;
}
