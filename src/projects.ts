import { validName } from "./mcp.ts";

export const MODELS = ["opus", "fable", "sonnet"] as const;
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Preferences = { model: (typeof MODELS)[number]; effort: (typeof EFFORTS)[number] };
export type Setup = { repo: string; branch: string; instructions: string; connections: string[] };
export type Project = Setup & Preferences & { id: string; name: string; archived: boolean; favorite: boolean };
export type NewSession = Partial<Preferences> & { projectId: string | null; branch?: string; connections?: string[]; off?: string[] };

export function preferences(input: unknown): input is Preferences {
	const choice = input as Preferences | null;
	return !!choice && MODELS.includes(choice.model) && EFFORTS.includes(choice.effort);
}

export function serverNames(names: unknown): names is string[] {
	return Array.isArray(names) && names.length <= 100 && names.every((name) => typeof name === "string" && validName(name));
}

export function validBranch(branch: unknown): branch is string {
	return typeof branch === "string" && branch.length <= 200 && branch !== "HEAD" && branch !== "@" && !/^[\/-]|[\s\p{Cc}~^:?*\[\\]|\.\.|@\{|\.$/u.test(branch)
		&& branch.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock"));
}

export function parseProject(input: unknown): Omit<Project, "id"> | { error: string } {
	const { name, repo = "", branch = "main", instructions = "", connections = [], model = "opus", effort = "high", archived = false, favorite = false } = (input ?? {}) as Partial<Project>;
	const title = typeof name === "string" ? name.trim() : "";
	if (!title || title.length > 64 || /\p{Cc}/u.test(title) || title.toLowerCase() === "no project") return { error: "Choose a project name of 1 to 64 characters other than “No project”." };
	if (typeof repo !== "string" || (repo && (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[\w.-]{1,100}$/.test(repo) || /\/\.{1,2}$/.test(repo)))) return { error: "Use a GitHub repository like owner/repo." };
	if (!validBranch(branch)) return { error: "Enter a valid branch name." };
	if (typeof instructions !== "string" || instructions.length > 8000 || instructions.includes("\0")) return { error: "Use up to 8,000 characters for instructions." };
	if (!serverNames(connections) || !preferences({ model, effort }) || typeof archived !== "boolean" || typeof favorite !== "boolean") return { error: "Check the project settings and try again." };
	return { name: title, repo, branch, instructions: instructions.trim(), connections: [...new Set(connections)], model, effort, archived, favorite: favorite && !archived };
}

export function parseSession(input: unknown): NewSession | undefined {
	if (!input || typeof input !== "object" || Array.isArray(input)) return;
	const { projectId = null, model, effort, branch, connections, off } = input as NewSession;
	if (projectId !== null && (typeof projectId !== "string" || !projectId)) return;
	if ((model !== undefined || effort !== undefined) && !preferences(input)) return;
	if (branch !== undefined && (!projectId || !validBranch(branch))) return;
	if (connections !== undefined && (!projectId || !serverNames(connections))) return;
	if (off !== undefined && (projectId || !serverNames(off))) return;
	return { projectId, model, effort, branch, connections, off };
}

// Take a copy at creation. A later edit, archive or move must not change the instructions or grant new access.
export function startingPoint(project: Project, options: NewSession): Setup {
	return {
		repo: project.repo,
		branch: options.branch ?? project.branch,
		instructions: project.instructions,
		connections: [...new Set(options.connections ?? project.connections)],
	};
}
