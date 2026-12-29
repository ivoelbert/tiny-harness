// Run from a trusted checkout with the repository owner's gh login. Never runs in Actions.
import { execFileSync } from "node:child_process";

const repo = "repos/ivoelbert/tiny-harness";
const environments = { production: ["CLOUDFLARE_API_TOKEN"], testflight: ["ASC_KEY_ID", "ASC_ISSUER_ID", "ASC_PRIVATE_KEY", "MAC_SIGNING_KEY"] };

function api(path, method = "GET", body) {
	const args = ["api", repo + path, "-X", method];
	if (body) args.push("--input", "-");
	return JSON.parse(execFileSync("gh", args, { input: JSON.stringify(body), encoding: "utf8" }) || "null");
}

function checkEnvironment(name, create) {
	const path = `/environments/${name}`;
	const existing = api("/environments").environments.find(env => env.name === name);
	if (!existing && create) {
		api(path, "PUT", { deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } });
	} else if (!existing?.deployment_branch_policy?.custom_branch_policies) {
		throw new Error(`Configure ${name} for selected branches only`);
	}
	const policies = `${path}/deployment-branch-policies`;
	if (create && api(policies).total_count === 0) api(policies, "POST", { name: "main", type: "branch" });
	const { total_count, branch_policies: [policy] } = api(policies);
	if (total_count !== 1 || policy.name !== "main" || policy.type !== "branch") throw new Error(`Restrict ${name} to the main branch`);
	if (!create) {
		const { secrets } = api(`${path}/secrets`);
		for (const key of environments[name]) {
			if (!secrets.some(secret => secret.name === key)) throw new Error(`Missing ${name} secret ${key}`);
		}
	}
}

function protect() {
	const existing = api("/rulesets?includes_parents=false");
	const main = existing.find(rule => rule.name === "Main checks");
	const pullRequest = {
		required_approving_review_count: 0, require_code_owner_review: false, dismiss_stale_reviews_on_push: true,
		require_last_push_approval: false, required_review_thread_resolution: false, allowed_merge_methods: ["squash"],
	};
	api(main ? `/rulesets/${main.id}` : "/rulesets", main ? "PUT" : "POST", {
		name: "Main checks", target: "branch", enforcement: "active", bypass_actors: [],
		conditions: { ref_name: { include: ["refs/heads/main"], exclude: [] } },
		rules: [
			{ type: "deletion" }, { type: "non_fast_forward" }, { type: "pull_request", parameters: pullRequest },
		],
	});
	// Lets a release whose tests fail open the PR that reverts it.
	api("/actions/permissions/workflow", "PUT", { default_workflow_permissions: "read", can_approve_pull_request_reviews: true });
	api("", "PATCH", { allow_squash_merge: true, squash_merge_commit_title: "PR_TITLE" });
}

const command = process.argv[2];
if (command !== "prepare" && command !== "protect") throw new Error("Use prepare or protect");
for (const name of Object.keys(environments)) checkEnvironment(name, command === "prepare");
if (command === "protect") protect();
console.log(command === "prepare" ? "Both environments accept only main. Add their secrets before protecting it." : "Main takes only squashed PRs, and nothing has to pass first.");
