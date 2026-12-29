// Schedules that something on GitHub starts, instead of a time. The harness adds a webhook to the repository with the
// person's own GitHub connection. Each delivery is checked here, put in words and handed to the account's registry,
// which starts the run. Only people who can write to the repository set one off: anybody can open an issue in a public
// one, and the run acts with its owner's connections and secrets.
import { openSignedLink, signedLink } from "./chart.ts";
import { githubToken } from "./checkout.ts";
import type { GitHubRule } from "./schedules.ts";

const PURPOSE = "trigger/v1";
// What GitHub calls the events behind each rule.
const EVENTS: Record<GitHubRule["event"], string> = { workflow_failed: "workflow_run", issue_opened: "issues", issue_labeled: "issues", pull_request_opened: "pull_request" };
// GitHub sends up to 25 MB, and the ones used here are far smaller.
const MAX_BODY = 5_000_000;

// The webhook a schedule has on GitHub, kept so that it can be removed.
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
type Item = { number: number; title: string; html_url: string; user: { login: string } | null };
type Payload = {
	action?: string; sender?: { login: string }; repository?: { full_name: string }; label?: { name: string }; issue?: Item & { pull_request?: unknown }; pull_request?: Item;
	workflow_run?: { name: string; display_title: string; html_url: string; conclusion: string | null; event: string; head_branch: string | null; head_sha: string; head_repository: { full_name: string } | null; triggering_actor: { login: string } | null };
};

// Text from GitHub on one line, so that it can't pass for more than a title.
const line = (text: string) => text.replace(/[\s\p{Cc}]+/gu, " ").trim().slice(0, 200);
const same = (one: string | undefined, other: string | undefined) => one?.toLowerCase() === other?.toLowerCase();
// Only people who can write to a repository start its workflows these ways.
const WRITERS_ONLY = ["push", "schedule", "workflow_dispatch", "repository_dispatch", "merge_group", "release"];

// What happened, in words, if it is what the rule waits for. `by` is who must be able to write to the repository,
// and is left out where GitHub already required that.
export function happened(rule: GitHubRule, name: string, payload: Payload): { text: string; by?: string } | undefined {
	if (name !== EVENTS[rule.event]) return;
	const { action, workflow_run: run, issue, pull_request: pull } = payload;
	const by = payload.sender?.login ?? "";
	const described = (kind: string, item: Item) => `${kind} #${item.number}, “${line(item.title)}” by ${item.user?.login ?? "someone"}: ${item.html_url}`;
	switch (rule.event) {
		case "workflow_failed": {
			if (action !== "completed" || !run || !["failure", "timed_out", "startup_failure"].includes(run.conclusion ?? "")) return;
			// A fork can call its branch main too.
			if (!same(run.head_repository?.full_name, payload.repository?.full_name)) return;
			if ((rule.workflow && !same(run.name, rule.workflow)) || (rule.branch && run.head_branch !== rule.branch)) return;
			const text = `The workflow “${line(run.name)}” failed on ${line(run.head_branch ?? "no branch")} at commit ${run.head_sha.slice(0, 12)}, “${line(run.display_title)}”: ${run.html_url}`;
			return WRITERS_ONLY.includes(run.event) ? { text } : { text, by: run.triggering_actor?.login ?? by };
		}
		case "issue_opened": return action === "opened" && issue ? { by, text: `${by} opened ${described("issue", issue)}` } : undefined;
		case "issue_labeled": return action === "labeled" && issue && same(payload.label?.name, rule.label) ? { by, text: `${by} put the label “${line(rule.label)}” on ${described("issue", issue)}` } : undefined;
		case "pull_request_opened": return action === "opened" && pull ? { by, text: `${by} opened ${described("pull request", pull)}` } : undefined;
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
	if (!waiting || String(waiting.hook) !== request.headers.get("x-github-hook-id") || !delivery) return say("This schedule is off or gone.");
	const payload = JSON.parse(new TextDecoder().decode(body)) as Payload;
	const found = happened(waiting.rule, name, payload);
	if (!found) return say("Not what this schedule waits for.");
	if (found.by !== undefined) {
		const token = await githubToken(env, user, waiting.project ?? undefined);
		const allowed = token && await canWrite(token, payload.repository!.full_name, found.by);
		if (allowed === false) return say("Only people who can write to the repository start runs.");
		if (!allowed) return say("Couldn’t check who did this. Redeliver it to try again.", 503);
	}
	return await registry.triggered(schedule, delivery, found.text) ? say("Run started, or waiting for the one before it.", 202) : say("This schedule is off or gone.");
}
