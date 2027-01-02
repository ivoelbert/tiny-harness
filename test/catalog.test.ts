import assert from "node:assert/strict";
import { test } from "node:test";
import { CATALOG, appSecretNames, appsOf, catalogEntry, ready } from "../src/catalog.ts";
import { publicHttpsProblem, validName, validateServer } from "../src/mcp.ts";
import { NeedsSignIn, StoredProvider } from "../src/oauth.ts";

const github = catalogEntry("github")!;
// A provider that registers clients itself, as Linear does. The catalog has none today, but the code supports them.
const selfRegistering = { name: "linear", title: "Linear", url: "https://mcp.linear.app/mcp" };
const APP = { OAUTH_GITHUB_CLIENT_ID: "Ov23abc", OAUTH_GITHUB_CLIENT_SECRET: "shh" };

test("built-in servers are reserved, public, and the only ones to receive deployment credentials", () => {
	assert.deepEqual(CATALOG.map(entry => entry.name), ["github", "slack", "gmail", "google-drive", "google-calendar"]);
	for (const entry of CATALOG) {
		assert.ok(validName(entry.name));
		assert.equal(publicHttpsProblem(new URL(entry.url)), undefined);
		assert.equal(validateServer(entry.title, { url: "https://example.com/mcp" }).ok, false);
	}
	for (const name of ["PostHog", "Datadog", "Linear"]) {
		assert.equal(validateServer(name, { url: "https://example.com/mcp" }).ok, true);
		const keys = appSecretNames(name);
		assert.deepEqual(appsOf({ [keys.clientId]: "id", [keys.clientSecret]: "secret" }), {});
	}
});

test("the Slack app's manifest grants exactly the scopes a sign-in asks for", () => {
	// Slack refuses a sign-in that asks for a scope the app lacks, and its MCP server refuses apps without MCP.
	const slack = catalogEntry("slack")!;
	const manifest = slack.app!.manifest!("https://harness.example") as { oauth_config: { redirect_urls: string[]; scopes: { user: string[] } }; settings: { is_mcp_enabled: boolean } };
	assert.deepEqual(manifest.oauth_config.scopes.user, slack.scope!.split(" "));
	assert.deepEqual(manifest.oauth_config.redirect_urls, ["https://harness.example/oauth/callback"]);
	assert.equal(manifest.settings.is_mcp_enabled, true);
});

test("a user cannot store a server of their own under a built-in name", () => {
	// Otherwise the deployment's OAuth app could be pointed at an address the user chose.
	const stored = validateServer("github", { url: "https://evil.example/mcp" }) as { ok: boolean; reason?: string };
	assert.equal(stored.ok, false);
	assert.match(stored.reason ?? "", /built-in/);
	// Nor under a spelling of one, since it would be stored under the same key.
	assert.equal((validateServer("GitHub", { url: "https://evil.example/mcp" }) as { ok: boolean }).ok, false);
});

test("a provider's OAuth app is two Worker secrets, and both are needed", () => {
	assert.deepEqual(appSecretNames("github"), { clientId: "OAUTH_GITHUB_CLIENT_ID", clientSecret: "OAUTH_GITHUB_CLIENT_SECRET" });
	assert.deepEqual(appsOf(APP), { github: { clientId: "Ov23abc", clientSecret: "shh" } });
	assert.deepEqual(appsOf({ OAUTH_GITHUB_CLIENT_ID: "Ov23abc" }), {});
	assert.deepEqual(appsOf({ ...APP, OAUTH_GITHUB_CLIENT_SECRET: "" }), {});
	assert.equal(ready(github, {}), false);
	assert.equal(ready(github, appsOf(APP)), true);
	// A provider that registers clients itself needs nothing from the deployment, and never gets its secrets.
	assert.equal(ready(selfRegistering, {}), true);
	assert.deepEqual(appsOf({ OAUTH_LINEAR_CLIENT_ID: "x", OAUTH_LINEAR_CLIENT_SECRET: "y", MCP_KEY: "k" }), {});
});

test("a sign-in uses the deployment's app when there is one, and the client document otherwise", () => {
	const record = { origin: "https://harness.example", clients: { "https://as.example": { client_id: "registered" } } };
	const withApp = new StoredProvider("github", record, { app: appsOf(APP).github, interactive: true });
	assert.deepEqual(withApp.clientInformation({ issuer: "https://as.example" }), { client_id: "Ov23abc", client_secret: "shh", token_endpoint_auth_method: "client_secret_post" });
	assert.equal(withApp.clientMetadataUrl, undefined);

	const without = new StoredProvider("linear", record, { app: undefined, interactive: true });
	assert.equal(without.clientMetadataUrl, "https://harness.example/oauth/client.json");
	assert.deepEqual(without.clientInformation({ issuer: "https://as.example" }), { client_id: "registered" });
	assert.equal(without.clientInformation({ issuer: "https://other.example" }), undefined);
});

test("renewing a token never starts a sign-in", () => {
	const background = new StoredProvider("github", { clients: {} }, { app: undefined, interactive: false });
	assert.throws(() => background.state(), NeedsSignIn);
	assert.throws(() => background.redirectToAuthorization(new URL("https://as.example/authorize")), NeedsSignIn);
});
