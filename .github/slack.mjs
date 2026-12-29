// Follows one release and has Tiny tell Slack about it (.github/workflows/slack.yml, src/releases.ts).
import { execFileSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { changes } from "./changes.mjs";

const site = "https://tiny-harness.ivo-elbert1.workers.dev";
const minute = 60_000;
const escape = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const link = (url, text) => `<${url}|${escape(text)}>`;
const list = names => new Intl.ListFormat("en-GB").format(names);
const surfaces = {
	web: { name: "web", job: "deploy / deploy", still: "It still runs the previous version." },
	mac: { name: "Mac", job: "release-mac / release", still: "The app stays on the previous version." },
	phone: { name: "iPhone", before: "testflight / upload", job: "testflight / release", still: "TestFlight stays on the previous version." },
};
const manual = { "deploy.yml": "web", "mac.yml": "mac", "phone.yml": "phone" };

const failed = job => job.status === "completed" && !["success", "skipped"].includes(job.conclusion) && !replaced(job);
// GitHub cancels a waiting release when a newer one queues up behind it. It never got a runner.
const replaced = job => job.conclusion === "cancelled" && !job.runner_id;
const did = (job, step) => job?.steps?.find(({ name }) => name === step)?.conclusion === "success";

// What to say now: one message about what is live, and one for each problem.
export function report({ run, jobs, shipping, commit, revert }) {
	const post = (icon, title, ...lines) => [`${icon} *${title}* (${link(commit.url, commit.name)})`, `• ${escape(commit.title)}`, ...lines].join("\n");
	const problems = [];
	const problem = (id, title, ...what) => problems.push({ id: `${run.id}.${run.run_attempt}:${id}`, text: post("⚠️", title, `${what.join(" ")} ${link(run.html_url, "See what failed")}`) });
	// A workflow started by hand names its jobs without the caller's.
	const named = name => jobs.find(job => job.name === (run.path.endsWith("/ci.yml") ? name : name.split(" / ")[1]));
	const jobOf = key => {
		const { before, job } = surfaces[key], first = before && named(before);
		return first?.status === "completed" && first.conclusion !== "success" ? first : named(job);
	};
	const undo = name => revert ? `${link(revert, "Merge the revert")} or merge a fix.`
		: jobs.some(job => job.name.endsWith(name) && job.status !== "completed") || run.status !== "completed" ? "A revert PR is on its way."
		: "GitHub couldn’t open a revert PR, so this needs a fix or a revert by hand.";

	const live = [], coming = [], later = [];
	for (const key of shipping) {
		const { name, still } = surfaces[key], job = jobOf(key);
		if (job?.status !== "completed") {
			if (run.status !== "completed") coming.push(name);
		} else if (job.conclusion === "success") live.push(name);
		else if (replaced(job)) later.push(name);
		// Skipped, because what it needed failed. That is a problem of its own below.
		else if (job.conclusion === "skipped") continue;
		else if (key === "web" && did(job, "Deploy")) {
			const step = job.steps.find(step => step.conclusion === "failure")?.name ?? "the release";
			const why = step.startsWith("Rehearse") ? "This is a rehearsal." : `It failed at “${escape(step)}” after going live.`;
			if (did(job, "Roll back")) problem(key, "Web rolled back", why, "The previous version is back.", undo("revert"));
			else problem(key, "Web is broken", why, "The rollback failed too, so *the broken version is still live*.", undo("revert"));
		} else problem(key, `${name === "web" ? "Web" : name} release failed`, still);
	}
	const releases = shipping.map(jobOf);
	for (const job of jobs.filter(job => failed(job) && !releases.includes(job))) {
		if (job.name === "core") problem("core", "Mac and iPhone tests failed", "The new version may already be out on both.", undo("revert-core"));
		else if (job.name === "web") problem("web", "Web tests fail on main", "Nothing was deployed, but the next deploy will be rolled back.");
		// Said above, by the release it belongs to.
		else if (!/revert(-core)?$/.test(job.name)) problem(job.name, `${escape(job.name)} failed`);
	}
	if (run.status === "completed" && !jobs.length) problem("start", "Release didn’t start", "Nothing shipped.");

	const next = [coming.length && `${list(coming)} to follow`, later.length && `${list(later)} with the next release`].filter(Boolean).join(", ");
	const news = live.length ? [post("🚀", `Deployed to ${list(live)}`, ...(next ? [`_${next.replace(/^web/, "Web")}_`] : []))]
		: later.length && !coming.length ? [post("🚀", `Deploying to ${list(later)} with the next release`)] : [];
	return [...news.map(text => ({ id: String(run.id), text })), ...problems];
}

async function github(path) {
	const response = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/${path}`, {
		headers: { authorization: `Bearer ${process.env.GH_TOKEN}` }, signal: AbortSignal.timeout(15_000),
	});
	if (!response.ok) throw new Error(`GitHub ${path}: ${response.status}`);
	return response.json();
}

async function tell(news) {
	const identity = await fetch(`${process.env.ACTIONS_ID_TOKEN_REQUEST_URL}&audience=${encodeURIComponent(site)}`, {
		headers: { authorization: `Bearer ${process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` }, signal: AbortSignal.timeout(15_000),
	});
	const { value } = await identity.json();
	const response = await fetch(`${site}/releases`, {
		method: "POST", headers: { authorization: `Bearer ${value}`, "content-type": "application/json" }, body: JSON.stringify(news), signal: AbortSignal.timeout(30_000),
	});
	if (!response.ok) throw new Error(`Tiny answered ${response.status}`);
}

async function follow() {
	const { SHA: sha, GITHUB_REPOSITORY: repo } = process.env;
	const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
	const [, title, pr] = /^(.*?)(?: \(#(\d+)\))?$/.exec(git("log", "-1", "--format=%s", sha).trim());
	const commit = { title, name: pr ? `#${pr}` : sha.slice(0, 7), url: `https://github.com/${repo}/${pr ? `pull/${pr}` : `commit/${sha}`}` };
	const changed = changes(git("diff", "--no-renames", "--name-only", "-z", `${sha}^`, sha, "--").split("\0"));

	const said = new Map();
	let id = process.env.RUN, over;
	for (const started = Date.now();; await wait(Date.now() - started < 5 * minute ? 5000 : 15_000)) {
		let waiting = false;
		try {
			id ||= (await github(`actions/workflows/ci.yml/runs?event=push&head_sha=${sha}`)).workflow_runs[0]?.id;
			if (!id) {
				if (Date.now() - started > 5 * minute) throw new Error(`GitHub never started a release of ${sha}`);
				continue;
			}
			const run = await github(`actions/runs/${id}`);
			const { jobs } = await github(`actions/runs/${id}/jobs?per_page=100`);
			const only = manual[run.path.split("/").at(-1)];
			const shipping = only ? [only] : Object.keys(surfaces).filter(key => changed[key]);
			const revert = jobs.some(failed) && (await github("pulls?state=open&per_page=100")).find(({ head }) => head.ref.startsWith("revert-"))?.html_url;
			if (run.status === "completed") over ??= Date.now();
			for (const news of report({ run, jobs, shipping, commit, revert })) {
				if (said.get(news.id) === news.text) continue;
				waiting = true;
				await tell(news);
				said.set(news.id, news.text);
				console.log(news.text);
				waiting = false;
			}
		} catch (error) {
			// Tiny doesn't answer while the site is broken, and may again after the rollback.
			console.log(String(error));
			waiting = true;
			if (Date.now() - (over ?? started) > (over ? 10 : 110) * minute || (!id && Date.now() - started > 5 * minute)) throw error;
		}
		if (over && !waiting) return;
	}
}

if (import.meta.main) await follow();
