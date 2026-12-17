#!/usr/bin/env node
// One Slack bot for the deployment. This does not touch the optional Slack MCP client.
import { spawnSync } from "node:child_process";
import { manifest } from "../src/slackApp.ts";
import { ask } from "./ask.mjs";

try {
	const site = new URL(await ask("Your deployed tiny-harness address (https://…): "));
	if (site.protocol !== "https:") throw new Error("Slack needs a public HTTPS address.");
	const link = new URL("https://api.slack.com/apps");
	link.searchParams.set("new_app", "1");
	link.searchParams.set("manifest_json", JSON.stringify(manifest(site.origin)));
	console.log(`\n1. Open this link to create Tiny with the settings filled in:\n\n${link}\n`);
	console.log("2. Choose the workspace and create the app. Open Basic Information → App Credentials.");
	console.log("3. Copy the three values below. The secrets go straight to your Worker.\n");
	const secrets = {
		SLACK_CLIENT_ID: await ask("Client ID: "),
		SLACK_CLIENT_SECRET: await ask("Client secret (hidden): ", true),
		SLACK_SIGNING_SECRET: await ask("Signing secret (hidden): ", true),
	};
	if (!Object.values(secrets).every(value => value && !/\s/.test(value))) throw new Error("All three values are required. Nothing was stored.");
	const stored = spawnSync("npx", ["wrangler", "secret", "bulk"], { input: JSON.stringify(secrets), stdio: ["pipe", "inherit", "inherit"] });
	if (stored.status !== 0) throw new Error("Wrangler could not save the Slack app settings.");
	console.log(`\nIn Slack → Event Subscriptions, verify ${site.origin}/slack/events and save if needed.`);
	console.log("Open a project → Channels → Add to Slack. For other workspaces, enable distribution in Slack first.");
} catch (error) {
	console.error(error.message);
	process.exitCode = 1;
}
