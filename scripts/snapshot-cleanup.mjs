#!/usr/bin/env node
// Lets tiny-harness delete the saved container disks (snapshots) that no session needs any more.
// Whoever deploys tiny-harness runs this once. Without it, old snapshots stay for 30 days.
//
//   npm run snapshot-cleanup          asks for a Cloudflare API token and the account ID, and stores them
//   npm run snapshot-cleanup remove   deletes them
//
// A Worker cannot delete a snapshot itself, only the Cloudflare API can, so the Worker needs a token.
// The token is not shown while it is typed or pasted, and it reaches Wrangler on standard input, so it is
// never in a file, in the shell's history, or in the list of running processes.
import { spawnSync } from "node:child_process";
import { ask } from "./ask.mjs";

const [action, extra] = process.argv.slice(2);
if (extra !== undefined || (action !== undefined && action !== "remove")) {
	console.error("Usage: npm run snapshot-cleanup [remove]");
	process.exit(2);
}

let secrets;
if (action === "remove") {
	secrets = { SNAPSHOT_API_TOKEN: null, SNAPSHOT_ACCOUNT_ID: null };
} else {
	console.log(
		[
			"tiny-harness saves a session's disk after every turn. To delete the saves no session needs any more,",
			"it needs a Cloudflare API token of its own:",
			"",
			"  1. Open https://dash.cloudflare.com/profile/api-tokens and choose Create Token, then Custom token.",
			"  2. Give it one permission: Account, Containers, Edit. Limit it to the account tiny-harness runs in.",
			"  3. Create it and copy the token.",
			"",
			"Your account ID is on the account's overview page in the dashboard.",
			"",
		].join("\n"),
	);
	try {
		const known = process.env.CLOUDFLARE_ACCOUNT_ID ?? "";
		const accountId = (await ask(known ? "Account ID (Enter to use CLOUDFLARE_ACCOUNT_ID): " : "Account ID: ")) || known;
		const token = await ask("API token (not shown): ", true);
		if (!/^[0-9a-f]{32}$/.test(accountId)) throw new Error("An account ID is 32 characters, 0-9 and a-f. Nothing was stored.");
		if (!token || /\s/.test(token)) throw new Error("A token without spaces is needed. Nothing was stored.");
		// Reading the list proves the token works for this account. Only a deletion would prove it may delete.
		const listed = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/containers/snapshots?per_page=1`, { headers: { authorization: `Bearer ${token}` } });
		if (!listed.ok) throw new Error(`Cloudflare did not accept the token for this account (HTTP ${listed.status}). It needs the Containers Edit permission. Nothing was stored.`);
		secrets = { SNAPSHOT_API_TOKEN: token, SNAPSHOT_ACCOUNT_ID: accountId };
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
console.log(action === "remove" ? "\ntiny-harness no longer deletes old snapshots. They expire after 30 days." : "\nDone. tiny-harness now deletes old snapshots every 30 minutes.");
