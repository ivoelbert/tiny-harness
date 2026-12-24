// The services with one Connect button. Each only signs in apps registered with it by hand, so whoever deploys the
// harness registers one app, once, with `npm run oauth-app <name>`. Services that let the harness introduce itself
// need no entry: people add them by address.
export type CatalogEntry = {
	name: string;
	title: string;
	url: string;
	scope?: string;
	// `manifest`, when the provider takes one, is the app's whole setup for this tiny-harness's address.
	app?: { registerAt: string; manifest?: (origin: string) => unknown };
	// False when the address is only for signing in. The workspace reaches GitHub through gh and git instead.
	mcp?: false;
};

// Slack refuses a sign-in that asks for a scope its app lacks, so the app's manifest lists exactly these. Adding one
// here breaks every sign-in until the deployment's Slack app has it too.
const SLACK_SCOPES = [
	"canvases:read", "canvases:write", "channels:history", "channels:read", "channels:write", "chat:write", "emoji:read",
	"files:read", "files:write", "groups:history", "groups:read", "groups:write", "im:history", "im:read", "im:write",
	"lists:read", "lists:write", "mpim:history", "mpim:read", "mpim:write", "reactions:read", "reactions:write",
	"search:read.files", "search:read.im", "search:read.mpim", "search:read.private", "search:read.public", "search:read.users",
	"todos:read", "todos:write", "users:read", "users:read.email",
];

export const CATALOG: readonly CatalogEntry[] = [
	{ name: "github", title: "GitHub", url: "https://api.githubcopilot.com/mcp/", scope: "repo read:org gist workflow", app: { registerAt: "https://github.com/settings/applications/new" }, mcp: false },
	{
		name: "slack",
		title: "Slack",
		url: "https://mcp.slack.com/mcp",
		scope: SLACK_SCOPES.join(" "),
		// Slack lets only internal and Marketplace apps use its MCP server, so the app stays in one workspace.
		app: {
			registerAt: "https://api.slack.com/apps",
			manifest: (origin) => ({
				display_information: { name: "tiny-harness", description: "Lets tiny-harness sessions read and write Slack as you." },
				oauth_config: { redirect_urls: [`${origin}/oauth/callback`], scopes: { user: SLACK_SCOPES } },
				settings: { is_mcp_enabled: true, org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false },
			}),
		},
	},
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
