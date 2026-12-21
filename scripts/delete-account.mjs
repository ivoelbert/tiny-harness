// Run on the operator's trusted machine. Keep addresses and confirmations out of shell history.
import { ask } from "./ask.mjs";

const origin = "https://tiny-harness.ivo-elbert1.workers.dev";

async function main() {
	const key = process.env.TINY_HARNESS_OPERATOR_KEY;
	if (!key) throw new Error("Operator access is required.");
	console.log("Account deletion on " + origin);
	const email = (await ask("Verified sign-in email? ")).toLowerCase();
	if (!email) return;

	async function post(action, data) {
		const response = await fetch(origin + "/ops/accounts/" + action, {
			method: "POST", redirect: "error",
			headers: { authorization: "Bearer " + key, "content-type": "application/json" },
			body: JSON.stringify({ email, ...data }),
		});
		const result = await response.json().catch(() => null);
		if (action === "preview" && response.status === 404 && result?.error === "Account not found.") return null;
		if (!response.ok || !result) throw new Error(result?.error ?? "Operator request failed with HTTP " + response.status);
		return result;
	}

	const account = await post("preview");
	if (!account) return console.log("No account found. Check the verified address and any unused invitation.");
	const { user, pending, identities, inventory } = account;
	if (typeof user !== "string" || !user) throw new Error("Missing account ID.");
	console.log({ email, user, pending, identities, inventory });
	console.log("This permanently deletes the account and its saved work. Press Return to cancel.");
	const confirm = await ask("Type DELETE followed by a space and the verified account ID to proceed. ");
	if (confirm !== "DELETE " + user) return console.log("Cancelled. No deletion submitted.");
	const result = await post("delete", { user, confirm });
	if (result.deleted !== true || await post("preview") !== null) throw new Error("Could not verify deletion.");
	console.log("Account deleted. Verified that the directory no longer contains the account.");
}

main().catch(error => {
	console.error(error.message);
	console.error("If deletion was submitted, check the original account ID before retrying.");
	process.exitCode = 1;
});
