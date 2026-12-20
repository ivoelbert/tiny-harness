// Run from a reviewed checkout with the repository owner's gh login. Never runs in Actions.
import { execFileSync } from "node:child_process";

const repo = "repos/ivoelbert/tiny-harness";
const environments = { production: ["CLOUDFLARE_API_TOKEN"], testflight: ["ASC_KEY_ID", "ASC_ISSUER_ID", "ASC_PRIVATE_KEY"] };

function api(path, method = "GET", body) {
	const args = ["api", repo + path, "-X", method];
	if (body) args.push("--input", "-");
	return JSON.parse(execFileSync("gh", args, { input: JSON.stringify(body), encoding: "utf8" }));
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

function protect(pr) {
	const { head, base, state } = api(`/pulls/${pr}`);
	if (state !== "open" || base.ref !== "main" || head.sha !== execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()) {
		throw new Error("Check out the latest commit of the open setup PR to main");
	}
	const { workflow_runs } = api(`/actions/runs?event=pull_request&head_sha=${head.sha}`);
	const run = workflow_runs.find(run => run.path === ".github/workflows/ci.yml");
	if (run?.conclusion !== "success" || !api(`/actions/runs/${run.id}/jobs`).jobs.some(job => job.name === "Ready to merge" && job.conclusion === "success")) {
		throw new Error("Wait for Ready to merge to pass on the setup PR");
	}
	const existing = api("/rulesets?includes_parents=false");
	function ruleset(name, rules, bypass_actors = []) {
		const found = existing.find(rule => rule.name === name);
		api(found ? `/rulesets/${found.id}` : "/rulesets", found ? "PUT" : "POST", {
			name, target: "branch", enforcement: "active", bypass_actors, rules,
			conditions: { ref_name: { include: ["refs/heads/main"], exclude: [] } },
		});
	}
	const pullRequest = {
		required_approving_review_count: 0, require_code_owner_review: false, dismiss_stale_reviews_on_push: true,
		require_last_push_approval: false, required_review_thread_resolution: false, allowed_merge_methods: ["squash"],
	};
	ruleset("Main checks", [
		{ type: "deletion" }, { type: "non_fast_forward" }, { type: "pull_request", parameters: pullRequest },
		{ type: "required_status_checks", parameters: {
			strict_required_status_checks_policy: true, required_status_checks: [{ context: "Ready to merge", integration_id: 15368 }],
		} },
	]);
	// The sole owner cannot approve their own PR. This exception cannot waive checks or authorize a push.
	ruleset("Release owners", [{ type: "pull_request", parameters: { ...pullRequest, require_code_owner_review: true } }],
		[{ actor_type: "RepositoryRole", actor_id: 5, bypass_mode: "pull_request" }]);
	api("", "PATCH", { allow_squash_merge: true, allow_auto_merge: true, allow_update_branch: true, squash_merge_commit_title: "PR_TITLE" });
}

const [, , command, pr] = process.argv;
if (command !== "prepare" && !(command === "protect" && /^\d+$/.test(pr))) throw new Error("Use prepare or protect <PR number>");
for (const name of Object.keys(environments)) checkEnvironment(name, command === "prepare");
if (command === "protect") protect(pr);
console.log(command === "prepare" ? "Both environments accept only main. Add their secrets before enabling protection." : "Main requires a checked squash PR.");
