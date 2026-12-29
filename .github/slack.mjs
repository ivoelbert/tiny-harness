// Follows one release and has Tiny tell Slack about it (.github/workflows/slack.yml, src/releases.ts).
import { execFileSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { changes } from "./changes.mjs";

const site = "https://tiny-harness.ivo-elbert1.workers.dev";
const minute = 60_000;
const escape = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const link = (url, text) => `<${url}|${escape(text)}>`;
const surfaces = {
	web: { name: "Web", job: "deploy", live: "is live", to: "the web", still: "It still runs the previous version." },
	mac: { name: "Mac", job: "release-mac", live: "is live", to: "Mac", still: "The app stays on the previous version." },
	phone: { name: "iPhone", job: "testflight", live: "is on TestFlight", to: "iPhone", still: "TestFlight stays on the previous version." },
};
const manual = { "deploy.yml": "web", "mac.yml": "mac", "phone.yml": "phone" };

const failed = job => job.status === "completed" && !["success", "skipped"].includes(job.conclusion) && !replaced(job);
// GitHub cancels a waiting release when a newer one queues up behind it. It never got a runner.
const replaced = job => job.conclusion === "cancelled" && !job.runner_id;
const did = (job, step) => job?.steps?.find(({ name }) => name === step)?.conclusion === "success";

// What to say now: one message about the release, and one for each problem.
export function report({ run, jobs, shipping, commit, revert }) {
	const what = `*${link(commit.url, commit.title)}*`, details = link(run.html_url, "See what failed");
	const jobOf = key => jobs.find(job => run.path.endsWith("/ci.yml") ? job.name.startsWith(`${surfaces[key].job} / `) && !job.name.endsWith("/ revert") : job.name !== "revert");
	const problems = [], problem = (id, text) => problems.push({ id: `${run.id}.${run.run_attempt}:${id}`, text: `🔴 ${text}\n${details}` });
	const undo = name => revert ? `${link(revert, "Merge the revert")} or merge a fix.`
		: jobs.some(job => job.name.endsWith(name) && job.status !== "completed") || run.status !== "completed" ? "A revert PR is on its way."
		: "GitHub couldn’t open a revert PR, so this needs a fix or a revert by hand.";

	const lines = shipping.map(key => {
		const { name, live, to, still } = surfaces[key], job = jobOf(key);
		if (!job || job.status !== "completed") {
			if (key === "web" && did(job, "Deploy")) return job.steps.some(step => step.conclusion === "failure") ? "🔴 Web failed its tests, rolling back" : "🟡 Web is live, running the tests";
			return run.status === "completed" ? `🔴 ${name} didn’t ship` : `🟡 ${name} is on its way`;
		}
		if (job.conclusion === "success") return `🟢 ${name} ${live}`;
		// What it needed failed, which is a problem of its own below.
		if (job.conclusion === "skipped") return `🔴 ${name} didn’t ship`;
		if (replaced(job)) return `⚪ ${name} ships with a newer release`;
		if (key === "web" && did(job, "Deploy")) {
			const step = job.steps.find(step => step.conclusion === "failure")?.name ?? "the release";
			const why = step.startsWith("Rehearse") ? `This is a rehearsal. ${what} pretended to fail` : `${what} went live and failed at “${escape(step)}”`;
			if (did(job, "Roll back")) {
				problem(key, `${why}. The web is back on the previous version. ${undo("revert")}`);
				return "🔴 Web was rolled back";
			}
			problem(key, `${why}, and the rollback failed too. *The web still runs the broken version.* ${undo("revert")}`);
			return "🔴 Web is broken";
		}
		problem(key, `${what} didn’t ship to ${to}. ${still}`);
		return `🔴 ${name} didn’t ship`;
	});
	const releases = shipping.map(jobOf);
	for (const job of jobs.filter(job => failed(job) && !releases.includes(job))) {
		if (job.name === "core") problem("core", `${what} failed the tests that Mac and iPhone share, and may already be out on both. ${undo("revert-core")}`);
		else if (job.name === "web") problem("web", `The web tests fail on main since ${what}. Nothing was deployed, but the next deploy will be rolled back.`);
		// Said above, by the release it belongs to.
		else if (!/revert(-core)?$/.test(job.name)) problem(job.name, `${escape(job.name)} failed for ${what}.`);
	}
	if (run.status === "completed" && !jobs.length) problem("start", `The release of ${what} didn’t start. Nothing shipped.`);

	const web = shipping.includes("web") && jobOf("web")?.status !== "completed" && run.status !== "completed";
	const news = lines.length ? [{
		id: String(run.id), text: `${what} by ${escape(commit.author)}\n${lines.join("   ")}`,
		...(web && { silence: `🔴 The release of ${what} has said nothing for 5 minutes. *The site may be down.* ${link(run.html_url, "See the release")}` }),
	}] : [];
	return [...news, ...problems];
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
	const [subject, author] = git("log", "-1", "--format=%s%n%an", sha).split("\n");
	const [, title, pr] = /^(.*?)(?: \(#(\d+)\))?$/.exec(subject);
	const commit = { title, author, url: `https://github.com/${repo}/${pr ? `pull/${pr}` : `commit/${sha}`}` };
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
				const last = said.get(news.id);
				// Silence for five minutes sounds the alarm, so repeat what is still true.
				if (last?.text === news.text && last.silence === news.silence && !(news.silence && Date.now() - last.at > 2 * minute)) continue;
				waiting = true;
				await tell(news);
				said.set(news.id, { ...news, at: Date.now() });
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
