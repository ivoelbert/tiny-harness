#!/usr/bin/env node
// Configure Cloudflare reporting. Spending controls use the administrator role separately.
import { spawnSync } from "node:child_process";
import { readBilling } from "../src/billing.ts";
import { ask } from "./ask.mjs";

const [action, extra] = process.argv.slice(2);
if (extra !== undefined || (action !== undefined && action !== "remove")) {
	console.error("Usage: npm run billing [remove]");
	process.exit(2);
}

let secrets;
if (action === "remove") {
	secrets = { BILLING_ACCOUNT_ID: null, BILLING_USER_ID: null, BILLING_API_TOKEN: null };
} else {
	console.log("Create a custom token at https://dash.cloudflare.com/profile/api-tokens with only Account → Billing → Read for this account.");
	try {
		const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || await ask("Cloudflare account ID: ");
		const user = await ask("Cloudflare report viewer’s tiny-harness account ID (account.id from /ops/sessions): ");
		if (!/^[0-9a-f]{32}$/.test(accountId)) throw new Error("Check the Cloudflare account ID.");
		if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(user)) throw new Error("Check the tiny-harness account ID.");
		const token = await ask("Billing token (not shown): ", true);
		if (!token || /\s/.test(token)) throw new Error("Enter a token without spaces.");
		const bill = await readBilling({ accountId, token });
		console.log(`Cloudflare billing cycle: ${bill.start} to ${bill.end}.`, bill.latest ? `Usage through ${bill.latest}.` : "No usage reported yet.");
		secrets = { BILLING_ACCOUNT_ID: accountId, BILLING_USER_ID: user, BILLING_API_TOKEN: token };
	} catch (error) {
		console.error(error.message, "Nothing was stored.");
		process.exit(1);
	}
}

const stored = spawnSync("npx", ["wrangler", "secret", "bulk"], { input: JSON.stringify(secrets), stdio: ["pipe", "inherit", "inherit"] });
if (stored.status !== 0) process.exit(stored.status ?? 1);
console.log(action === "remove" ? "Billing credentials removed. Any saved spending limit remains in force." : "Reload tiny-harness and open Spending in the account menu.");
