#!/usr/bin/env node
// Stores the OAuth app that a built-in MCP server's provider requires, as two secrets of the Worker.
// Whoever deploys tiny-harness runs this once per provider. Users never see it: they press Connect.
//
//   npm run oauth-app github          asks for the app's client ID and secret, and stores them
//   npm run oauth-app github remove   deletes them
//
// The secret is not shown while it is typed or pasted, and it reaches Wrangler on standard input, so it is
// never in a file, in the shell's history, or in the list of running processes.
import { spawnSync } from "node:child_process";
import { CATALOG, appSecretNames } from "../src/catalog.ts";
import { ask } from "./ask.mjs";

const [name, action] = process.argv.slice(2);
const entry = CATALOG.find((candidate) => candidate.app && candidate.name === name);
if (!entry || (action !== undefined && action !== "remove")) {
	const names = CATALOG.filter((candidate) => candidate.app).map((candidate) => candidate.name);
	console.error(`Usage: npm run oauth-app <server> [remove]\nServers whose provider needs an OAuth app: ${names.join(", ")}`);
	process.exit(2);
}

const secretNames = appSecretNames(entry.name);
let secrets;
if (action === "remove") {
	secrets = { [secretNames.clientId]: null, [secretNames.clientSecret]: null };
} else {
	console.log(
		[
			`${entry.title} only signs in apps that were registered with it. Register one for this tiny-harness, once:`,
			"",
			`  1. Open ${entry.app.registerAt}`,
			"  2. As the callback (redirect) URL, enter the address of your tiny-harness followed by /oauth/callback",
			"  3. Register the app, then create a client secret for it.",
			"",
		].join("\n"),
	);
	try {
		const clientId = await ask("Client ID: ");
		const clientSecret = await ask("Client secret (not shown): ", true);
		if (!clientId || !clientSecret || /\s/.test(clientId + clientSecret)) throw new Error("A client ID and a client secret are both needed, each without spaces. Nothing was stored.");
		secrets = { [secretNames.clientId]: clientId, [secretNames.clientSecret]: clientSecret };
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
console.log(action === "remove" ? `\n${entry.title} can no longer be connected in tiny-harness.` : `\nDone. ${entry.title} now has a Connect button under "MCP servers" in tiny-harness.`);
