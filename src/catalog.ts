// The MCP servers this harness offers with one Connect button. A user never enters anything for them.
//
// Some providers, such as GitHub, only sign in clients that were registered with them by hand. Whoever
// deploys the harness registers one OAuth app with such a provider, once, and stores it in two Worker
// secrets with `npm run oauth-app <name>`. Every sign-in of the deployment then goes through that app.

export type CatalogEntry = {
	name: string;
	title: string;
	// The app's secret is sent to the authorization server this address names, so only the harness chooses it.
	url: string;
	// The scopes to ask for. Without it, the harness asks for what the server says it needs.
	scope?: string;
	// Set when the provider needs an OAuth app of the deployment. `registerAt` is where to create one.
	app?: { registerAt: string };
};

export const CATALOG: readonly CatalogEntry[] = [
	{ name: "github", title: "GitHub", url: "https://api.githubcopilot.com/mcp/", scope: "repo", app: { registerAt: "https://github.com/settings/applications/new" } },
	{ name: "linear", title: "Linear", url: "https://mcp.linear.app/mcp" },
	{ name: "notion", title: "Notion", url: "https://mcp.notion.com/mcp" },
	{ name: "sentry", title: "Sentry", url: "https://mcp.sentry.dev/mcp" },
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
