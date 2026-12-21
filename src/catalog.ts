// Only GitHub uses a deployment OAuth app. Its fixed URL is for authentication.
// The workspace reaches GitHub through gh and git, independently of MCP.
export type CatalogEntry = {
	name: string;
	title: string;
	url: string;
	scope?: string;
	app?: { registerAt: string };
	mcp?: false;
};

export const CATALOG: readonly CatalogEntry[] = [
	{ name: "github", title: "GitHub", url: "https://api.githubcopilot.com/mcp/", scope: "repo read:org gist workflow", app: { registerAt: "https://github.com/settings/applications/new" }, mcp: false },
];

export const catalogEntry = (name: string) => CATALOG.find((entry) => entry.name === name);

// The Worker secrets that hold the OAuth app of the entry called `name`.
export function appSecretNames(name: string): { clientId: string; clientSecret: string } {
	const key = name.toUpperCase().replace(/-/g, "_");
	return { clientId: `OAUTH_${key}_CLIENT_ID`, clientSecret: `OAUTH_${key}_CLIENT_SECRET` };
}

export type OAuthApp = { clientId: string; clientSecret: string };
// The deployment's OAuth apps, by server name.
export type OAuthApps = Record<string, OAuthApp>;

// Reads the OAuth apps from the Worker's secrets. The Worker does this on each request and hands the result
// to the Registry, because a Durable Object that is in use keeps the secrets it started with for up to five
// minutes after they change. An entry that needs no app never gets one, whatever the secrets say.
export function appsOf(env: object): OAuthApps {
	const secrets = env as Record<string, unknown>;
	const apps: OAuthApps = {};
	for (const entry of CATALOG) {
		if (!entry.app) continue;
		const names = appSecretNames(entry.name);
		const clientId = secrets[names.clientId];
		const clientSecret = secrets[names.clientSecret];
		if (typeof clientId === "string" && clientId && typeof clientSecret === "string" && clientSecret) apps[entry.name] = { clientId, clientSecret };
	}
	return apps;
}

// True when a user can connect the entry: it needs no app, or the deployment has one.
export const ready = (entry: CatalogEntry, apps: OAuthApps) => !entry.app || apps[entry.name] !== undefined;
