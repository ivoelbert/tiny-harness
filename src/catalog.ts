// The services with one Connect button. Each only signs in apps registered with it by hand, so whoever deploys the
// harness registers one app, once, with `npm run oauth-app <name>`. Services that let the harness introduce itself
// need no entry: people add them by address.
export type CatalogEntry = {
	name: string;
	title: string;
	url: string;
	scope?: string;
	// What connecting it lets the agent do, in a few words.
	about?: string;
	// `manifest`, when the provider takes one, is the app's whole setup for this tiny-harness's address. Entries with the
	// same `name` here share one app, and `steps` says how to register it when it isn't the usual way.
	app?: { registerAt: string; manifest?: (origin: string) => unknown; name?: string; title?: string; steps?: string[] };
	// More servers that the same sign-in reaches. The agent finds all their tools under this entry's name.
	also?: string[];
	// What the provider's sign-in page needs to be asked besides the standard parameters.
	authorize?: Record<string, string>;
	// True when the server asks the person before some calls, which the conversation then shows as a card.
	asks?: true;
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

// Google runs a server for each product, and one app signs in to all of them. Each entry asks for the least its tools
// work with: Drive can read every file and change Docs, Sheets, Slides and what it made itself, and nothing else there.
const google = (product: string) => `https://${product}mcp.googleapis.com/mcp/v1`;
const googleScopes = (...names: string[]) => names.map((name) => `https://www.googleapis.com/auth/${name}`).join(" ");
const GOOGLE = {
	// Without these, Google ends the sign-in after an hour.
	authorize: { access_type: "offline", prompt: "consent" },
	asks: true as const,
	app: {
		name: "google",
		title: "Google",
		registerAt: "https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=web&isAgent=true",
		steps: [
			"That page makes an app for your own Google Account alone, which needs no review. For more people, see “Google” in the README.",
			"Create a project, and keep “Web application” and “Use this client for an AI-powered agent”.",
			"Under Authorized redirect URIs, add your tiny-harness's address followed by /oauth/callback",
		],
	},
};

export const CATALOG: readonly CatalogEntry[] = [
	{ name: "github", title: "GitHub", url: "https://api.githubcopilot.com/mcp/", scope: "repo read:org gist workflow", app: { registerAt: "https://github.com/settings/applications/new" }, mcp: false },
	{
		name: "slack",
		title: "Slack",
		about: "Read and write Slack as you",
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
	{ name: "gmail", title: "Gmail", about: "Read, sort and send email as you", url: google("gmail"), scope: googleScopes("gmail.modify"), ...GOOGLE },
	{
		name: "google-drive",
		title: "Google Drive",
		about: "Read your files, and edit Docs, Sheets and Slides",
		url: google("drive"),
		also: [google("docs"), google("sheets"), google("slides")],
		scope: googleScopes("drive.readonly", "drive.file", "documents", "spreadsheets", "presentations"),
		...GOOGLE,
	},
	{ name: "google-calendar", title: "Google Calendar", about: "See and change your events", url: google("calendar"), scope: googleScopes("calendar.calendarlist.readonly", "calendar.events", "calendar.events.freebusy"), ...GOOGLE },
];

export const catalogEntry = (name: string) => CATALOG.find((entry) => entry.name === name);

// The name its OAuth app goes by, which several entries can share.
export const appName = (entry: CatalogEntry) => entry.app?.name ?? entry.name;

// The Worker secrets that hold the OAuth app called `name`.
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
		const names = appSecretNames(appName(entry));
		const clientId = secrets[names.clientId];
		const clientSecret = secrets[names.clientSecret];
		if (typeof clientId === "string" && clientId && typeof clientSecret === "string" && clientSecret) apps[entry.name] = { clientId, clientSecret };
	}
	return apps;
}

// True when a user can connect the entry: it needs no app, or the deployment has one.
export const ready = (entry: CatalogEntry, apps: OAuthApps) => !entry.app || apps[entry.name] !== undefined;
