import { catalogEntry } from "./catalog.ts";
import { toKey, validName } from "./mcp.ts";
import { PUBLIC_PLANS, planFor, preferences, type Plans, type Preferences } from "./providers.ts";
import type { Member, Person, Role } from "./sharing.ts";
import type { Tool } from "./tools.ts";

export const MACHINES = {
	"standard-1": { cpu: 0.5, memory: 4 },
	"standard-2": { cpu: 1, memory: 6 },
	"standard-3": { cpu: 2, memory: 8 },
	"standard-4": { cpu: 4, memory: 12 },
};
export type Project = { id: string; name: string; archived: boolean; repo: string; branch: string; accountCheckout: boolean; defaultModel?: Preferences["model"] | null; machine?: keyof typeof MACHINES; mac?: boolean;
	instructions?: string; emblem?: string; icon?: string; tools?: Tool[]; suggested?: Suggestion[]; members?: Member[]; owner?: Person & { email?: string } };
// What a client saves. `image` is a new icon as base64, or null to go back to the emblem. `icon` only names the version
// that is stored, so lists stay small and the picture can be cached for good.
export type ProjectSettings = Omit<Project, "id"> & { image?: string | null };
export const MAX_INSTRUCTIONS = 8000;
export const ICON_SIDE = 256;
const MAX_ICON = 300_000;
// The clients draw every icon to one size (public/icon.js). A PNG says its size up front, so nobody's device has to
// open a picture that unpacks to far more than it weighs.
function validIcon(image: unknown): image is string {
	if (typeof image !== "string" || image.length > MAX_ICON * 4 / 3 || image.length % 4 || !/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(image)) return false;
	const head = Uint8Array.from(atob(image.slice(0, 32)), char => char.charCodeAt(0));
	if (head.length < 24) return false;
	const view = new DataView(head.buffer);
	return view.getUint32(12) === 0x49484452 && view.getUint32(16) === ICON_SIDE && view.getUint32(20) === ICON_SIDE && atob(image.slice(-16)).endsWith("IEND\xae\x42\x60\x82");
}
// Whether this person may configure a project, by their own copy of it. A change is checked with its owner's registry.
export const manages = (project: Pick<Project, "owner" | "members">, user: string) =>
	!project.owner || project.members?.find(member => member.id === user)?.role === "admin";
export const validRole = (role: unknown): role is Role => role === "admin" || role === "developer";
// A service the project uses. Everyone connects their own account to it. GitHub needs no entry: a project with a
// repository uses it.
export type Suggestion = { name: string; title: string; url: string };
// Sessions created before project connections have no scope and use their original account grants.
export type Setup = Pick<Project, "repo" | "branch" | "accountCheckout" | "machine"> & { scope?: string; connections: string[]; instructions?: string; reader?: string };
export type NewSession = Partial<Preferences> & { projectId: string | null; branch?: string; connections?: string[]; off?: string[] };

export function serverNames(names: unknown): names is string[] {
	return Array.isArray(names) && names.length <= 100 && names.every((name) => typeof name === "string" && validName(name));
}

export function validBranch(branch: unknown): branch is string {
	return typeof branch === "string" && branch.length <= 200 && branch !== "HEAD" && branch !== "@" && !/^[\/-]|[\s\p{Cc}~^:?*\[\\]|\.\.|@\{|\.$/u.test(branch)
		&& branch.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock"));
}

// A built-in service is declared as itself, never as another address under its name.
export function declarable({ name, url }: Pick<Suggestion, "name" | "url">) {
	const entry = catalogEntry(name);
	return !entry || (entry.mcp !== false && entry.url === url);
}

// An address can carry a credential in its user, query or fragment. Those never reach the other members.
export function parseSuggestions(input: unknown): Suggestion[] | undefined {
	if (!Array.isArray(input) || input.length > 30) return;
	const seen = new Set<string>();
	const list: Suggestion[] = [];
	for (const item of input) {
		const { title, url } = (item ?? {}) as Partial<Suggestion>;
		if (typeof title !== "string" || title.length > 64 || typeof url !== "string" || url.length > 2000 || !URL.canParse(url)) return;
		const name = toKey(title), address = new URL(url);
		if (!validName(name) || !declarable({ name, url: address.href }) || seen.has(name) || address.protocol !== "https:" || address.username || address.password || address.search || address.hash) return;
		seen.add(name);
		list.push({ name, title, url: address.href });
	}
	return list;
}

export function parseProject(input: unknown, plans: Plans = PUBLIC_PLANS): ProjectSettings | { error: string } {
	const { name, repo = "", branch = "main", archived = false, accountCheckout = false, defaultModel, machine, mac, instructions, emblem, image, suggested } = (input ?? {}) as Partial<ProjectSettings>;
	const title = typeof name === "string" ? name.trim() : "";
	if (!title || title.length > 64 || /\p{Cc}/u.test(title) || title.toLowerCase() === "no project") return { error: "Choose a project name of 1 to 64 characters other than “No project”." };
	if (typeof repo !== "string" || (repo && (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[\w.-]{1,100}$/.test(repo) || /\/\.{1,2}$/.test(repo)))) return { error: "Use a GitHub repository like owner/repo." };
	if (!validBranch(branch)) return { error: "Enter a valid branch name." };
	if (typeof archived !== "boolean" || typeof accountCheckout !== "boolean" || (mac !== undefined && typeof mac !== "boolean")) return { error: "Check the project settings and try again." };
	if (defaultModel != null && !planFor(defaultModel, plans)) return { error: "Choose an available default model." };
	if (machine !== undefined && (typeof machine !== "string" || !Object.hasOwn(MACHINES, machine))) return { error: "Choose a machine size." };
	const guide = typeof instructions === "string" ? instructions.replace(/\r\n?/g, "\n").trim() : undefined;
	if (instructions !== undefined && (guide === undefined || guide.length > MAX_INSTRUCTIONS || guide.includes("\0"))) return { error: `Use up to ${MAX_INSTRUCTIONS.toLocaleString("en")} characters for the instructions.` };
	// Four shapes, each one of ten (public/emblem.js). Without one, the clients draw the emblem the id gives.
	if (emblem !== undefined && (typeof emblem !== "string" || !/^[0-9]{4}$/.test(emblem))) return { error: "Choose one of the emblems." };
	if (image != null && !validIcon(image)) return { error: "Couldn’t read that icon. Try another image." };
	const connections = suggested === undefined ? undefined : parseSuggestions(suggested);
	if (suggested !== undefined && !connections) return { error: "Choose connections with an HTTPS address that contains no sign-in, query or fragment, and a name no built-in service has." };
	return { name: title, repo, branch, archived, accountCheckout: !!repo && accountCheckout, ...(defaultModel !== undefined && { defaultModel }), ...(machine && { machine }), ...(mac !== undefined && { mac }), ...(guide !== undefined && { instructions: guide }), ...(emblem && { emblem }), ...(image !== undefined && { image }), ...(connections && { suggested: connections }) };
}

export function parseSession(input: unknown, plans: Plans = PUBLIC_PLANS): NewSession | undefined {
	if (!input || typeof input !== "object" || Array.isArray(input)) return;
	const { projectId = null, model, effort, branch, connections, off } = input as NewSession;
	if (projectId !== null && (typeof projectId !== "string" || !projectId)) return;
	if ((model !== undefined || effort !== undefined) && !preferences(input, plans)) return;
	if (branch !== undefined && (!projectId || !validBranch(branch))) return;
	if (connections !== undefined && (!projectId || !serverNames(connections))) return;
	if (off !== undefined && (projectId || !serverNames(off))) return;
	return { projectId, model, effort, branch, connections, off };
}

// Install scripts have a page of their own. Every other answer about a project only names its tools.
export function withoutScripts<T extends object>(project: T) {
	const { tools, ...rest } = project as T & { tools?: Tool[] };
	return { ...rest, ...(tools && { tools: tools.map(({ name, version }) => ({ name, version })) }) };
}

// Whether new sessions start from a disk made for the project, rather than from the shared image.
export const prebuilt = ({ repo, tools }: Pick<Project, "repo" | "tools">) => !!repo || !!tools?.length;

// Moving a session changes its filing, never which project's connections its machine can use.
export function startingPoint(project: Project, options: NewSession): Setup {
	return {
		scope: project.id,
		repo: project.repo,
		branch: options.branch ?? project.branch,
		accountCheckout: project.accountCheckout,
		...(project.machine && { machine: project.machine }),
		...(project.instructions && { instructions: project.instructions }),
		connections: [...new Set(options.connections)],
	};
}

export function connectionRegistry(user: string, scope?: string) {
	return scope ? `${user}:${scope}` : user;
}

// A project can change repository or checkout grant while older sessions still use the original clone.
export function builderKey({ id, repo, accountCheckout }: Pick<Project, "id" | "repo" | "accountCheckout">) {
	return `${id}:${repo}:${accountCheckout}`;
}

export function builderName(user: string, key: string) {
	return `project:${user}:${key}`;
}
