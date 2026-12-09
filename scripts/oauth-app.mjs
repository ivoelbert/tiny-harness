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

const [name, action] = process.argv.slice(2);
const entry = CATALOG.find((candidate) => candidate.app && candidate.name === name);
if (!entry || (action !== undefined && action !== "remove")) {
	const names = CATALOG.filter((candidate) => candidate.app).map((candidate) => candidate.name);
	console.error(`Usage: npm run oauth-app <server> [remove]\nServers whose provider needs an OAuth app: ${names.join(", ")}`);
	process.exit(2);
}

// Input that is not a terminal is read as lines: the client ID, then the secret.
const piped = process.stdin.isTTY ? undefined : (await new Response(process.stdin).text()).split(/\r?\n/);

// Reads one line. A hidden line is not shown.
function ask(question, hidden = false) {
	process.stdout.write(question);
	if (piped) {
		process.stdout.write("\n");
		return Promise.resolve((piped.shift() ?? "").trim());
	}
	return new Promise((resolve, reject) => {
		const { stdin, stdout } = process;
		let line = "";
		const finish = (settle) => {
			stdin.off("data", read);
			stdin.setRawMode(false);
			stdin.pause();
			stdout.write("\n");
			settle();
		};
		const read = (chunk) => {
			// Without the marks some terminals put around pasted text.
			for (const character of chunk.replace(/\x1b\[[0-9;]*[~A-Za-z]/g, "")) {
				if (character === "\r" || character === "\n") return finish(() => resolve(line.trim()));
				if (character === "\x03" || character === "\x04") return finish(() => reject(new Error("Cancelled. Nothing was stored.")));
				if (character === "\x7f" || character === "\b") {
					if (line && !hidden) stdout.write("\b \b");
					line = line.slice(0, -1);
				} else if (character >= " ") {
					line += character;
					if (!hidden) stdout.write(character);
				}
			}
		};
		stdin.setEncoding("utf8");
		stdin.setRawMode(true);
		stdin.resume();
		stdin.on("data", read);
	});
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
