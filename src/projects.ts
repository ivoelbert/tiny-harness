import { validName } from "./mcp.ts";

export const MODELS = ["opus", "fable", "sonnet"] as const;
export const CODEX_MODELS = ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol"] as const;
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export const MACHINES = {
	"standard-1": { cpu: 0.5, memory: 4 },
	"standard-2": { cpu: 1, memory: 6 },
	"standard-3": { cpu: 2, memory: 8 },
	"standard-4": { cpu: 4, memory: 12 },
};
export type Preferences = { model: (typeof MODELS)[number] | (typeof CODEX_MODELS)[number] | "neon"; effort: (typeof EFFORTS)[number] };
export type Project = { id: string; name: string; archived: boolean; repo: string; branch: string; accountCheckout: boolean; defaultModel?: Preferences["model"] | null; machine?: keyof typeof MACHINES; setup?: string };
// Sessions created before project connections have no scope and use their original account grants.
export type Setup = Pick<Project, "repo" | "branch" | "accountCheckout" | "machine" | "setup"> & { scope?: string; connections: string[]; instructions?: string };
export type NewSession = Partial<Preferences> & { projectId: string | null; branch?: string; connections?: string[]; off?: string[] };

export function runnerFor(model?: string) {
	if (model === "neon") return "gemini";
	if (CODEX_MODELS.some(name => name === model)) return "codex";
}

// The account's enabled private runners.
export type Plans = { gemini?: boolean; codex?: boolean };
export function plansFor(env: Env, user: string) {
	const owners = env as { GEMINI_USER_ID?: string; CODEX_USER_ID?: string };
	return { gemini: user === owners.GEMINI_USER_ID, codex: user === owners.CODEX_USER_ID };
}

export function preferences(input: unknown, plans: Plans = {}): input is Preferences {
	const choice = input as Preferences | null;
	if (!choice || !EFFORTS.includes(choice.effort)) return false;
	const runner = runnerFor(choice.model);
	if (runner) return !!plans[runner] && !(runner === "gemini" && choice.effort === "max");
	return MODELS.some(name => name === choice.model);
}

// Messages and agent-started threads stay on the plan the person chose for the session.
export function sessionPreferences(input: unknown, model?: Preferences["model"]): input is Preferences {
	const runner = runnerFor(model);
	return preferences(input, { gemini: runner === "gemini", codex: runner === "codex" }) && runnerFor(input.model) === runner;
}

export function serverNames(names: unknown): names is string[] {
	return Array.isArray(names) && names.length <= 100 && names.every((name) => typeof name === "string" && validName(name));
}

export function validBranch(branch: unknown): branch is string {
	return typeof branch === "string" && branch.length <= 200 && branch !== "HEAD" && branch !== "@" && !/^[\/-]|[\s\p{Cc}~^:?*\[\\]|\.\.|@\{|\.$/u.test(branch)
		&& branch.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock"));
}

export function parseProject(input: unknown, plans: Plans = {}): Omit<Project, "id"> | { error: string } {
	const { name, repo = "", branch = "main", archived = false, accountCheckout = false, defaultModel, machine, setup } = (input ?? {}) as Partial<Project>;
	const title = typeof name === "string" ? name.trim() : "";
	if (!title || title.length > 64 || /\p{Cc}/u.test(title) || title.toLowerCase() === "no project") return { error: "Choose a project name of 1 to 64 characters other than “No project”." };
	if (typeof repo !== "string" || (repo && (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[\w.-]{1,100}$/.test(repo) || /\/\.{1,2}$/.test(repo)))) return { error: "Use a GitHub repository like owner/repo." };
	if (!validBranch(branch)) return { error: "Enter a valid branch name." };
	if (typeof archived !== "boolean" || typeof accountCheckout !== "boolean") return { error: "Check the project settings and try again." };
	if (defaultModel != null && !preferences({ model: defaultModel, effort: "high" }, plans)) return { error: "Choose an available default model." };
	if (machine !== undefined && (typeof machine !== "string" || !Object.hasOwn(MACHINES, machine))) return { error: "Choose a machine size." };
	if (setup !== undefined && (typeof setup !== "string" || setup.length > 8000 || setup.includes("\0"))) return { error: "Use up to 8,000 characters for setup." };
	return { name: title, repo, branch, archived, accountCheckout: !!repo && accountCheckout, ...(defaultModel !== undefined && { defaultModel }), ...(machine && { machine }), ...(setup !== undefined && { setup }) };
}

export function parseSession(input: unknown, plans: Plans = {}): NewSession | undefined {
	if (!input || typeof input !== "object" || Array.isArray(input)) return;
	const { projectId = null, model, effort, branch, connections, off } = input as NewSession;
	if (projectId !== null && (typeof projectId !== "string" || !projectId)) return;
	if ((model !== undefined || effort !== undefined) && !preferences(input, plans)) return;
	if (branch !== undefined && (!projectId || !validBranch(branch))) return;
	if (connections !== undefined && (!projectId || !serverNames(connections))) return;
	if (off !== undefined && (projectId || !serverNames(off))) return;
	return { projectId, model, effort, branch, connections, off };
}

// Moving a session changes its filing, never which project's connections its machine can use.
export function startingPoint(project: Project, options: NewSession): Setup {
	return {
		scope: project.id,
		repo: project.repo,
		branch: options.branch ?? project.branch,
		accountCheckout: project.accountCheckout,
		...(project.machine && { machine: project.machine }),
		...(project.setup && { setup: project.setup }),
		connections: [...new Set(options.connections)],
	};
}

export function connectionRegistry(user: string, scope?: string) {
	return scope ? `${user}:${scope}` : user;
}
