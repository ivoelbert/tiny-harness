// Who can reach what in a shared project. A project lives in its owner's registry, which alone says who its
// members are. Members' registries hold a copy of its settings. Sessions stay in their creator's registry and
// run on the creator's plan and connections, whoever writes in them.
import type { ProjectInvite } from "./accounts";
import type { ArtifactInfo } from "./artifacts";
import { manages, type Project } from "./projects.ts";
import type { ScheduleInfo, SessionInfo, WorkflowInfo } from "./registry";
import type { RunInfo } from "./schedules";

export type Person = { id: string; name: string };
// Admins configure the project and manage its people. Developers work in it with their own sessions and connections.
// The owner is always an admin, and is not in the list of members.
export type Role = "admin" | "developer";
// `invite` is the invitation they joined with. A message can name someone before they answer, under that ID.
export type Member = Person & { email: string; role: Role; invite?: string };
export type SharedSession = SessionInfo & { owner: Person };
// What the person invited sees before they answer.
export type Invitation = { id: string; project: string; by: string };
export type Access = { role: "owner" } | { role: "member"; owner: Person; projectId: string };

// The people this account shares projects with, checked with each project's owner on every use, so a stale
// copy never keeps a removed member in. `invites` are the invitations this account joined those projects with.
async function circle(env: Env, user: string, only?: string[]) {
	const projects = (await env.REGISTRY.getByName(user).projects()).filter(p => (p.owner || p.members?.length) && (!only || only.includes(p.id)));
	const people = new Map<string, { owner: Person; projects: string[]; invites: string[] }>();
	const invites: string[] = [];
	await Promise.all(projects.map(async (project) => {
		const host = project.owner?.id ?? user;
		for (const { id, name, invite } of await env.REGISTRY.getByName(host).people(project.id, host, user)) {
			if (id === user) {
				if (invite) invites.push(invite);
				continue;
			}
			const person = people.get(id) ?? { owner: { id, name }, projects: [], invites };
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

// The account that owns a project, when this person may configure it. Its registry decides, never their own copy.
export async function managedHost(env: Env, user: string, id: string): Promise<string | undefined> {
	const project = (await env.REGISTRY.getByName(user).projects()).find(p => p.id === id);
	const host = project?.owner?.id ?? user;
	if (project && await env.REGISTRY.getByName(host).manages(id, host, user)) return host;
}

// Who is still invited to the projects this person manages.
export async function waitingInvites(env: Env, user: string, projects: Project[]): Promise<ProjectInvite[]> {
	const directory = env.ACCOUNTS.getByName("main");
	const lists = await Promise.allSettled([
		(async () => directory.projectInvites(user))(),
		...projects.filter(p => p.owner && manages(p, user)).map(async ({ id }) => {
			const host = await managedHost(env, user, id);
			return host ? directory.projectInvites(host, id) : [];
		}),
	]);
	return lists.flatMap(list => list.status === "fulfilled" ? list.value : []);
}

// Other people's shared sessions and their threads, the most recently used first.
export async function sharedSessions(env: Env, user: string, filter: { projects?: string[]; id?: string; before?: { at: number; id: string }; limit?: number } = {}): Promise<SharedSession[]> {
	const lists = await Promise.all((await circle(env, user, filter.projects)).map(async ({ owner, projects, invites }) =>
		(await env.REGISTRY.getByName(owner.id).sharedIn(projects, { ...filter, person: user, invites })).map(session => ({ ...session, owner }))));
	return lists.flat().sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : -1));
}

// The one rule for opening a session. A made-up ID finds nothing in any registry and never reaches a Durable Object.
export async function accessTo(env: Env, user: string, session: string): Promise<Access | undefined> {
	if (await env.REGISTRY.getByName(user).preferencesFor(session)) return { role: "owner" };
	const [found] = await sharedSessions(env, user, { id: session });
	if (found?.projectId) return { role: "member", owner: found.owner, projectId: found.projectId };
}

export async function sharedSchedules(env: Env, user: string): Promise<(ScheduleInfo & { owner: Person })[]> {
	const lists = await Promise.all((await circle(env, user)).map(async ({ owner, projects }) =>
		(await env.REGISTRY.getByName(owner.id).schedulesIn(projects)).map(schedule => ({ ...schedule, owner }))));
	return lists.flat();
}

export async function sharedWorkflows(env: Env, user: string): Promise<(WorkflowInfo & { owner: Person })[]> {
	const lists = await Promise.all((await circle(env, user)).map(async ({ owner, projects }) =>
		(await env.REGISTRY.getByName(owner.id).workflows(projects)).map(workflow => ({ ...workflow, owner }))));
	return lists.flat();
}

export type SharedArtifact = ArtifactInfo & { owner: Person };

export async function sharedArtifacts(env: Env, user: string, filter: { projects?: string[]; id?: string } = {}): Promise<SharedArtifact[]> {
	const lists = await Promise.all((await circle(env, user, filter.projects)).map(async ({ owner, projects }) =>
		(await env.REGISTRY.getByName(owner.id).artifactsIn(projects, filter.id)).map(artifact => ({ ...artifact, owner }))));
	return lists.flat().sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : -1));
}

// The one rule for opening an artifact while signed in: it is the person's own, or shared in a project they are in.
// `projects` are the ones to read a coworker's through.
export async function artifactAccess(env: Env, user: string, id: string): Promise<{ artifact: ArtifactInfo & { owner?: Person }; projects?: string[] } | undefined> {
	const own = (await env.REGISTRY.getByName(user).artifacts(id))[0];
	if (own) return { artifact: own };
	const [found] = await sharedArtifacts(env, user, { id });
	if (found?.projectId) return { artifact: found, projects: [found.projectId] };
}

export async function sharedRuns(env: Env, user: string, schedule: string, before: number, limit: number): Promise<RunInfo[]> {
	const lists = await Promise.all((await circle(env, user)).map(({ owner, projects }) => env.REGISTRY.getByName(owner.id).runsOf(schedule, before, limit, projects)));
	return lists.flat();
}

export async function sharedCalendar(env: Env, user: string, from: number, to: number) {
	const calendar: { runs: RunInfo[]; planned: Record<string, number[]> } = { runs: [], planned: {} };
	for (const theirs of await Promise.all((await circle(env, user)).map(({ owner, projects }) => env.REGISTRY.getByName(owner.id).calendar(from, to, projects)))) {
		calendar.runs.push(...theirs.runs);
		Object.assign(calendar.planned, theirs.planned);
	}
	calendar.runs.sort((a, b) => a.at - b.at);
	return calendar;
}

// ---- Invitations ----

// Someone's invitations as they stand now: a renamed project has its new name, and one that is gone has none.
async function describeInvite(env: Env, invite: ProjectInvite): Promise<Invitation | undefined> {
	const about = await env.REGISTRY.getByName(invite.host).invitedTo(invite.project);
	if (!about) return;
	const sender = invite.sender && invite.sender !== invite.host ? await env.REGISTRY.getByName(invite.sender).profile() : undefined;
	return { id: invite.id, project: about.project, by: sender?.name || about.by };
}

export async function invitationsFor(env: Env, user: string): Promise<Invitation[]> {
	const invites = await env.ACCOUNTS.getByName("main").invitesFor(user);
	const found = await Promise.allSettled(invites.map(invite => describeInvite(env, invite)));
	return found.flatMap(result => result.status === "fulfilled" && result.value ? [result.value] : []);
}

// Enough of the address to recognize one's own. A link can end up in front of other people.
export const hintOf = (email: string) => email.replace(/^(.{1,2}).*@/, "$1…@");

// What a link says before anyone signs in. It joins nobody: only the invited address can answer.
export async function openInvitation(env: Env, id: string) {
	const invite = await env.ACCOUNTS.getByName("main").projectInvite(id);
	const about = invite && await describeInvite(env, invite);
	return about && { ...about, email: hintOf(invite.email) };
}

export async function acceptInvitation(env: Env, user: string, id: string): Promise<{ project: string } | { error: string }> {
	const directory = env.ACCOUNTS.getByName("main");
	const mine = (await directory.invitesFor(user)).some(invite => invite.id === id);
	const invite = await directory.projectInvite(id);
	if (!invite) return { error: "This invitation has ended. Ask for a new one." };
	if (!mine) return { error: `This invitation is for ${hintOf(invite.email)}. Sign in with that address to join.` };
	const profile = await env.REGISTRY.getByName(user).profile();
	const added = await env.REGISTRY.getByName(invite.host).addMember(invite.host, invite.project, { id: user, name: profile?.name || invite.email, email: invite.email, role: invite.role, invite: id });
	if ("error" in added) return added;
	const copy = await env.REGISTRY.getByName(invite.host).readShared(invite.host, invite.project, user);
	if (copy) await env.REGISTRY.getByName(user).joinProject(copy);
	// Joining first means a lost reply leaves an invitation that can be answered again, never a missing member.
	await directory.settleInvite(user, id);
	return { project: invite.project };
}
