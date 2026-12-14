// The connections this harness offers with one Connect button, all signed in to like MCP servers. A user never
// enters anything for them.
//
// Some providers, such as GitHub, only sign in clients that were registered with them by hand. Whoever
// deploys the harness registers one OAuth app with such a provider, once, and stores it in two Worker
// secrets with `npm run oauth-app <name>`. Every sign-in of the deployment then goes through that app.

// One region of a provider that runs a server per region, such as Datadog's sites. `host` is the address
// people open the provider at, which is how they know their region.
export type Region = { id: string; title: string; host: string; url: string };

export type CatalogEntry = {
	name: string;
	title: string;
	// The scopes to ask for. Without it, the harness asks for what the server says it needs.
	scope?: string;
	// Set when the provider needs an OAuth app of the deployment. `registerAt` is where to create one, and
	// `manifest`, when the provider takes one, is the app's whole setup for this tiny-harness's address.
	app?: { registerAt: string; manifest?: (origin: string) => unknown };
	// False for a connection that sessions use without its MCP server: mcp.internal does not offer it, and the
	// address is used only to sign in. Sessions reach GitHub with gh and git, through GitHubEgress.
	mcp?: false;
} & (
	// The address. A provider with a server per region lists them instead, and the user picks theirs on Connect.
	// Either way the harness chooses every address, because the deployment's app secret goes where it points.
	{ url: string; regions?: undefined } | { url?: undefined; regions: readonly Region[] }
);

// The user tokens Slack's MCP server takes, one for each of its tools. Slack refuses a sign-in that asks for a
// scope its app lacks, so the app's manifest lists exactly these.
const SLACK_SCOPES = [
	"canvases:read", "canvases:write", "channels:history", "channels:read", "channels:write", "chat:write", "emoji:read",
	"files:read", "files:write", "groups:history", "groups:read", "groups:write", "im:history", "im:read", "im:write",
	"lists:read", "lists:write", "mpim:history", "mpim:read", "mpim:write", "reactions:read", "reactions:write",
	"search:read.files", "search:read.im", "search:read.mpim", "search:read.private", "search:read.public", "search:read.users",
	"todos:read", "todos:write", "users:read", "users:read.email",
];

const datadog = (id: string, host: string, site: string): Region => ({ id, title: id.toUpperCase(), host, url: `https://mcp.${site}/api/unstable/mcp-server/mcp` });

export const CATALOG: readonly CatalogEntry[] = [
	// gh's own minimum (repo, read:org, gist), and workflow so a push may change GitHub Actions workflows.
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
	{
		name: "posthog",
		title: "PostHog",
		regions: [
			{ id: "us", title: "US Cloud", host: "us.posthog.com", url: "https://mcp.posthog.com/mcp" },
			{ id: "eu", title: "EU Cloud", host: "eu.posthog.com", url: "https://mcp-eu.posthog.com/mcp" },
		],
	},
	{
		name: "datadog",
		title: "Datadog",
		regions: [
			datadog("us1", "app.datadoghq.com", "datadoghq.com"),
			datadog("us3", "us3.datadoghq.com", "us3.datadoghq.com"),
			datadog("us5", "us5.datadoghq.com", "us5.datadoghq.com"),
			datadog("eu1", "app.datadoghq.eu", "datadoghq.eu"),
			datadog("ap1", "ap1.datadoghq.com", "ap1.datadoghq.com"),
			datadog("ap2", "ap2.datadoghq.com", "ap2.datadoghq.com"),
		],
	},
];

// Every address the harness may store for the entry.
export const urlsOf = (entry: CatalogEntry): string[] => (entry.regions ? entry.regions.map((region) => region.url) : [entry.url]);

// The address to connect: the chosen region's, or the only one. Undefined for a region the entry does not have.
export const urlFor = (entry: CatalogEntry, region: string | undefined): string | undefined =>
	entry.regions ? entry.regions.find((candidate) => candidate.id === region)?.url : entry.url;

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
