// The workspace can name a capability, never an account, project, URL or credential.
import { appsOf, catalogEntry } from "./catalog";
import { validName, toKey } from "./mcp";
import { connectionRegistry } from "./projects";
import { plansFor } from "./providers";
import type { Connections } from "./session";

export type Target = { kind: "provider" | "github" | "mcp"; name: string };
export type ConnectionRequest = Target & { request: string; turn: number; projectId?: string; projectName?: string; title: string };

export function targetOf(input: unknown): Target | undefined {
	if (!input || typeof input !== "object" || Object.keys(input).length !== 2) return;
	const { kind, name } = input as Record<string, unknown>;
	if (typeof name !== "string" || !validName(name) || toKey(name) !== name) return;
	if ((kind === "github" && name === "github") || kind === "provider" || (kind === "mcp" && name !== "github")) return { kind, name };
}

// Return only public names and status. A custom server can be usable without OAuth.
export async function capabilities(env: Env, user: string, scope: string | undefined, choice: Connections) {
	const [plans, servers] = await Promise.all([
		env.REGISTRY.getByName(user).planStates(user),
		env.REGISTRY.getByName(connectionRegistry(user, scope)).mcpList(appsOf(env)),
	]);
	return [
		...plansFor(env, user).map(({ id, name }) => ({
			kind: "provider" as const, name: id, title: name, state: plans[id]?.state ?? "disconnected",
		})),
		...servers.filter(s => !s.builtin || s.builtin.ready || s.oauth.signedIn).map(s => ({
			kind: s.name === "github" ? "github" as const : "mcp" as const, name: s.name,
			title: s.builtin?.title ?? s.name,
			state: s.oauth.signedIn ? "connected" : s.builtin || s.requiresOAuth ? "disconnected" : "configured",
			enabled: ("on" in choice ? choice.on.includes(s.name) : !choice.off.includes(s.name)) && ((!s.builtin && !s.requiresOAuth) || s.oauth.signedIn),
		})),
	];
}

export function connectionTarget(target: Target, available: Awaited<ReturnType<typeof capabilities>>) {
	const found = available.find(s => s.kind === target.kind && s.name === target.name);
	if (found) return found;
	if (target.kind === "mcp" && !catalogEntry(target.name)) return { ...target, title: target.name, state: "missing" };
}
