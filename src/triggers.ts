// Workflows that something on GitHub starts, instead of a time. The harness adds a webhook to the repository with the
// person's own GitHub connection. Each delivery is checked here, put in words and handed to the account's registry,
// which starts the run. Only people who can write to the repository set one off: anybody can open an issue in a public
// one, and the run acts with its owner's connections and secrets.
import { openSignedLink, signedLink } from "./chart.ts";
import { githubToken } from "./checkout.ts";
import type { GitHubRule } from "./schedules.ts";

const PURPOSE = "trigger/v1";
// What GitHub calls the events behind each rule.
const EVENTS: Record<GitHubRule["event"], string> = { workflow_failed: "workflow_run", issue_opened: "issues", issue_labeled: "issues", pull_request_opened: "pull_request", pull_request_merged: "pull_request" };
// GitHub sends up to 25 MB, and the ones used here are far smaller.
const MAX_BODY = 5_000_000;

// What happened: in words for the agent, as the run's name, and in parts for its commands.
export type Happened = { text: string; title: string; vars: Record<string, string> };
// The webhook a workflow has on GitHub, kept so that it can be removed.
export type Hook = { repo: string; id: number; event: string };

const bytes = new TextEncoder();
const signingKey = (secret: string, use: "sign" | "verify") => crypto.subtle.importKey("raw", bytes.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [use]);

// GitHub signs with this. It follows from the deployment's key, so it is stored nowhere here.
async function hookSecret(env: Env, schedule: string) {
	const signed = await crypto.subtle.sign("HMAC", await signingKey(env.MCP_KEY, "sign"), bytes.encode(`tiny-harness/trigger-secret/v1:${schedule}`));
	return Array.from(new Uint8Array(signed), byte => byte.toString(16).padStart(2, "0")).join("");
}

const github = (token: string, path: string, method = "GET", body?: unknown) => fetch(`https://api.github.com/${path}`, {
	method, redirect: "follow", cache: "no-store", signal: AbortSignal.timeout(10_000), body: body === undefined ? undefined : JSON.stringify(body),
	headers: { authorization: `Bearer ${token}`, "user-agent": "tiny-harness", accept: "application/vnd.github+json", ...(body !== undefined && { "content-type": "application/json" }) },
});

export const hooked = (hook: Hook | undefined, rule: GitHubRule) => hook?.repo === rule.repo && hook.event === EVENTS[rule.event];

// Adds the webhook, or finds the one an interrupted attempt left.
export async function addHook(env: Env, user: string, project: string | null, schedule: string, rule: GitHubRule, origin: string): Promise<Hook | { error: string }> {
	const { repo } = rule, event = EVENTS[rule.event];
	try {
		const token = await githubToken(env, user, project ?? undefined);
		if (!token) return { error: `Connect GitHub${project ? ", and leave it on in this project," : ""} to start runs from what happens there.` };
		const url = `${origin}/hooks/${await signedLink(env.MCP_KEY, PURPOSE, user, schedule)}`;
		const added = await github(token, `repos/${repo}/hooks`, "POST", { name: "web", active: true, events: [event], config: { url, content_type: "json", secret: await hookSecret(env, schedule) } });
		if (added.ok) return { repo, event, id: (await added.json<{ id: number }>()).id };
		if (added.status === 401) return { error: "Reconnect GitHub in Settings, under Connections." };
		if (added.status === 422) {
			const listed = await github(token, `repos/${repo}/hooks?per_page=100`);
			const hook = listed.ok && (await listed.json<{ id: number; events: string[]; config: { url?: string } }[]>()).find(other => other.config.url === url && other.events.includes(event));
			if (hook) return { repo, event, id: hook.id };
			return { error: `GitHub couldn’t add a webhook to ${repo}. It may have too many already.` };
		}
		if (added.status === 403 || added.status === 404) return { error: `GitHub didn’t allow a webhook on ${repo}. Check its name, and that you are an admin of it.` };
	} catch (error) {
		console.error(JSON.stringify({ triggers: "adding a webhook failed", error: String(error) }));
	}
	return { error: "Couldn’t reach GitHub. Try again." };
}

// A webhook that stays behind does no harm: its deliveries name a schedule that is gone.
export async function removeHook(env: Env, user: string, project: string | null, hook: Hook): Promise<void> {
	try {
		const token = await githubToken(env, user, project ?? undefined);
		const removed = token && await github(token, `repos/${hook.repo}/hooks/${hook.id}`, "DELETE");
		if (!removed || (!removed.ok && removed.status !== 404)) throw new Error(removed ? `GitHub answered ${removed.status}.` : "GitHub is not connected.");
	} catch (error) {
		console.error(JSON.stringify({ triggers: "a webhook stayed behind", error: String(error) }));
	}
}

// The parts of GitHub's payloads that are read here.
type Item = { number: number; title: string; html_url: string; user: { login: string } | null; head?: { ref: string; sha: string }; merged?: boolean; merged_at?: string | null; pull_request?: unknown };
type Payload = {
	action?: string; sender?: { login: string }; repository?: { full_name: string }; label?: { name: string }; issue?: Item; pull_request?: Item;
	workflow_run?: Failed;
};
type Failed = { id: number; name: string; display_title: string; html_url: string; conclusion: string | null; event: string; head_branch: string | null; head_sha: string; head_repository: { full_name: string } | null; triggering_actor: { login: string } | null };

// Text from GitHub on one line, so that it can't pass for more than a title.
const line = (text: string) => text.replace(/[\s\p{Cc}]+/gu, " ").trim().slice(0, 200);
const same = (one: string | undefined, other: string | undefined) => one?.toLowerCase() === other?.toLowerCase();
// Only people who can write to a repository start its workflows these ways.
const WRITERS_ONLY = ["push", "schedule", "workflow_dispatch", "repository_dispatch", "merge_group", "release"];

const item = (kind: string, { number, title, html_url: url, user, head }: Item, did = ""): Happened => ({
	text: `${did}${kind} #${number}, “${line(title)}” by ${user?.login ?? "someone"}: ${url}`, title: line(title).slice(0, 80) || `#${number}`,
	vars: { EVENT_NUMBER: String(number), EVENT_TITLE: line(title), EVENT_URL: url, EVENT_AUTHOR: user?.login ?? "", ...(head && { EVENT_BRANCH: head.ref, EVENT_SHA: head.sha }) },
});
const failed = (run: Failed): Happened => ({
	text: `The workflow “${line(run.name)}” failed on ${line(run.head_branch ?? "no branch")} at commit ${run.head_sha.slice(0, 12)}, “${line(run.display_title)}”: ${run.html_url}`, title: line(run.display_title).slice(0, 80) || line(run.name),
	vars: { EVENT_RUN: String(run.id), EVENT_TITLE: line(run.display_title), EVENT_URL: run.html_url, EVENT_AUTHOR: run.triggering_actor?.login ?? "", EVENT_BRANCH: run.head_branch ?? "", EVENT_SHA: run.head_sha },
});
const failure = ["failure", "timed_out", "startup_failure"];
const wanted = (rule: GitHubRule & { event: "workflow_failed" }, run: Failed) =>
	// A fork can call its branch main too.
	same(run.head_repository?.full_name, rule.repo) && (!rule.workflow || same(run.name, rule.workflow)) && (!rule.branch || run.head_branch === rule.branch);

// What happened, if it is what the rule waits for. `by` is who must be able to write to the repository, and is left
// out where GitHub already required that.
export function happened(rule: GitHubRule, name: string, payload: Payload): (Happened & { by?: string }) | undefined {
	if (name !== EVENTS[rule.event] || !same(payload.repository?.full_name, rule.repo)) return;
	const { action, workflow_run: run, issue, pull_request: pull } = payload;
	const by = payload.sender?.login ?? "";
	switch (rule.event) {
		case "workflow_failed":
			if (action !== "completed" || !run || !failure.includes(run.conclusion ?? "") || !wanted(rule, run)) return;
			return { ...failed(run), ...(!WRITERS_ONLY.includes(run.event) && { by: run.triggering_actor?.login ?? by }) };
		case "issue_opened": return action === "opened" && issue ? { by, ...item("issue", issue, `${by} opened `) } : undefined;
		case "issue_labeled": return action === "labeled" && issue && !issue.pull_request && same(payload.label?.name, rule.label) ? { by, ...item("issue", issue, `${by} put the label “${line(rule.label)}” on `) } : undefined;
		case "pull_request_opened": return action === "opened" && pull ? { by, ...item("pull request", pull, `${by} opened `) } : undefined;
		// Only someone who can write to the repository merges into it.
		case "pull_request_merged": return action === "closed" && pull?.merged ? item("pull request", pull, `${by} merged `) : undefined;
	}
}

// The last time it happened, for a run the person starts to try the workflow.
export async function lastTime(env: Env, user: string, project: string | null, rule: GitHubRule): Promise<Happened | { error: string }> {
	try {
		const token = await githubToken(env, user, project ?? undefined);
		if (!token) return { error: "Connect GitHub to try this workflow." };
		const { repo } = rule;
		const read = async <T>(path: string) => {
			const answer = await github(token, `repos/${repo}/${path}`);
			if (!answer.ok) throw new Error(`GitHub answered ${answer.status}.`);
			return answer.json<T>();
		};
		if (rule.event === "workflow_failed") {
			const { workflow_runs: runs } = await read<{ workflow_runs: Failed[] }>(`actions/runs?status=failure&per_page=50${rule.branch ? `&branch=${encodeURIComponent(rule.branch)}` : ""}`);
			const run = runs.find(found => wanted(rule, found));
			return run ? failed(run) : { error: "Nothing has failed there yet, so there is nothing to try this on." };
		}
		if (rule.event === "pull_request_opened" || rule.event === "pull_request_merged") {
			const merged = rule.event === "pull_request_merged";
			const pull = (await read<Item[]>(`pulls?state=${merged ? "closed&sort=updated&direction=desc" : "all&sort=created&direction=desc"}&per_page=30`)).find(found => !merged || found.merged_at);
			return pull ? item("pull request", pull, "Tried on ") : { error: "There is no pull request to try this on yet." };
		}
		const issue = (await read<Item[]>(`issues?state=all&sort=created&direction=desc&per_page=50${rule.event === "issue_labeled" ? `&labels=${encodeURIComponent(rule.label)}` : ""}`)).find(found => !found.pull_request);
		return issue ? item("issue", issue, "Tried on ") : { error: "There is no issue to try this on yet." };
	} catch (error) {
		console.error(JSON.stringify({ triggers: "reading the last event failed", error: String(error) }));
		return { error: "Couldn’t reach GitHub. Try again." };
	}
}

// Undefined when GitHub doesn't say.
async function canWrite(token: string, repo: string, login: string): Promise<boolean | undefined> {
	const answer = await github(token, `repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`);
	if (answer.status === 404) return false;
	return answer.ok ? ["admin", "write"].includes((await answer.json<{ permission: string }>()).permission) : undefined;
}

// GitHub shows these answers to the repository's admins, beside each delivery.
export async function githubWebhook(request: Request, env: Env, link: string): Promise<Response> {
	const say = (text: string, status = 200) => new Response(`${text}\n`, { status });
	const [user, schedule] = await openSignedLink(env.MCP_KEY, PURPOSE, link) ?? [];
	if (!user || !schedule || Number(request.headers.get("content-length")) > MAX_BODY) return say("Not found", 404);
	const hex = /^sha256=([a-f0-9]{64})$/.exec(request.headers.get("x-hub-signature-256") ?? "")?.[1];
	const body = await request.arrayBuffer();
	const signature = hex && Uint8Array.from(hex.match(/../g)!, pair => parseInt(pair, 16));
	if (!signature || !await crypto.subtle.verify("HMAC", await signingKey(await hookSecret(env, schedule), "verify"), signature, body)) return say("Wrong signature", 401);

	const name = request.headers.get("x-github-event") ?? "", delivery = request.headers.get("x-github-delivery");
	if (name === "ping") return say("Ready");
	const registry = env.REGISTRY.getByName(user);
	const waiting = await registry.trigger(schedule);
	if (!waiting || String(waiting.hook) !== request.headers.get("x-github-hook-id") || !delivery) return say("This workflow is off or gone.");
	const payload = JSON.parse(new TextDecoder().decode(body)) as Payload;
	const found = happened(waiting.rule, name, payload);
	if (!found) return say("Not what this workflow waits for.");
	if (found.by !== undefined) {
		const token = await githubToken(env, user, waiting.project ?? undefined);
		const allowed = token && await canWrite(token, payload.repository!.full_name, found.by);
		if (allowed === false) return say("Only people who can write to the repository start runs.");
		if (!allowed) return say("Couldn’t check who did this. Redeliver it to try again.", 503);
	}
	return await registry.triggered(schedule, delivery, found) ? say("Run started, or waiting for others to finish.", 202) : say("This workflow is off or gone.");
}
