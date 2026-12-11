#!/usr/bin/env node
// Stores the OAuth app people sign in to tiny-harness with, as two secrets of the Worker. Whoever deploys
// tiny-harness runs this once per provider. A provider without an app is not offered on the sign-in page.
//
//   npm run sign-in google          asks for the app's client ID and secret, and stores them
//   npm run sign-in github remove   deletes them
//
// The secret is not shown while it is typed or pasted, and it reaches Wrangler on standard input.
import { spawnSync } from "node:child_process";
import { PROVIDERS, secretNames } from "../src/signin.ts";
import { ask } from "./ask.mjs";

const [provider, action] = process.argv.slice(2);
const info = PROVIDERS[provider];
if (!info || (action !== undefined && action !== "remove")) {
	console.error(`Usage: npm run sign-in <provider> [remove]\nProviders: ${Object.keys(PROVIDERS).join(", ")}`);
	process.exit(2);
}

const names = secretNames(provider);
let secrets;
if (action === "remove") {
	secrets = { [names.clientId]: null, [names.clientSecret]: null };
} else {
	const steps =
		provider === "google"
			? ["Create an OAuth client of type \"Web application\".", "Under Authorized redirect URIs, add your tiny-harness's address followed by /auth/google/callback"]
			: ["Register a new OAuth app. This is a different app from the one GitHub's MCP server uses.", "As the Authorization callback URL, enter your tiny-harness's address followed by /auth/github/callback", "Create a client secret for it."];
	console.log([`People sign in with ${info.title} through an app registered for this tiny-harness. Register one, once:`, "", `  1. Open ${info.registerAt}`, ...steps.map((step, i) => `  ${i + 2}. ${step}`), ""].join("\n"));
	try {
		const clientId = await ask("Client ID: ");
		const clientSecret = await ask("Client secret (not shown): ", true);
		if (!clientId || !clientSecret || /\s/.test(clientId + clientSecret)) throw new Error("A client ID and a client secret are both needed, each without spaces. Nothing was stored.");
		secrets = { [names.clientId]: clientId, [names.clientSecret]: clientSecret };
	} catch (error) {
		console.error(error.message);
		process.exit(1);
	}
}

const stored = spawnSync("npx", ["wrangler", "secret", "bulk"], { input: JSON.stringify(secrets), stdio: ["pipe", "inherit", "inherit"] });
if (stored.status !== 0) {
	console.error("Wrangler could not change the Worker's secrets. Nothing else was changed.");
	process.exit(stored.status ?? 1);
}
console.log(action === "remove" ? `\n${info.title} is no longer offered on the sign-in page.` : `\nDone. The sign-in page now offers ${info.title}.`);
