import assert from "node:assert/strict";
import { test } from "node:test";
import { PROVIDERS } from "../src/providers.ts";
import { state, beginTurn, familyWork, sessionListing, originOf, readyToSend, planFor, modelsFor, modelText, effortsFor, chosenEffort, startingModel, sessionModel, usageKey, usagePlan, usageWindows, avatarPath, readySteps, serviceConnected } from "../public/state.js";

const claude = PROVIDERS.find(plan => plan.id === "claude")!;
const gemini = PROVIDERS.find(plan => plan.id === "gemini")!;
const codex = PROVIDERS.find(plan => plan.id === "codex")!;
const active = { state: "connected" };
const ended = { state: "ended" };

test("confirming a send keeps the clock from Send, while a new turn starts its own", () => {
	const sent = { text: "Look", previews: ["image"], confirmed: false };
	const session = { ready: true, startedAt: 100, sent };
	assert.equal(beginTurn(session, { text: "Look", previews: ["image"] }), true);
	assert.equal(session.startedAt, 100);
	assert.equal(session.sent, null);
	assert.equal(sent.confirmed, true);

	for (const change of [{ followupId: "next" }, { queuedId: "q" }, { agent: true }, { scheduled: true }, { approved: true }, { text: "Other" }, { previews: [] }]) {
		const next = { ready: true, startedAt: 100, sent: { ...sent, confirmed: false } };
		assert.equal(beginTurn(next, { text: "Look", previews: ["image"], ...change }), false);
		assert.ok(next.startedAt > 100);
	}
	const replay = { ready: false, startedAt: 100 };
	assert.equal(beginTurn(replay, { text: "Look" }), false);
	assert.equal(replay.startedAt, -1);
});

test("each account's photo has its own address, so a browser never shows the last person's", () => {
	const avatar = "https://lh3.googleusercontent.com/a/one=s96-c?x=1&y=2";
	const path = avatarPath({ avatar });
	assert.equal(new URL(path, "https://h.example").searchParams.get("of"), avatar);
	assert.equal(avatarPath({ avatar }), path);
	assert.notEqual(avatarPath({ avatar: "https://lh3.googleusercontent.com/a/two=s96-c" }), path);
});

test("the sidebar keeps projects and sessions in place across replies and refreshes", () => {
	const projects = [{ id: "first" }, { id: "empty" }, { id: "second" }];
	const older = { id: "old", projectId: "second", createdAt: 1, updatedAt: 1 };
	const sessions = [
		{ id: "unfiled", createdAt: 5 },
		{ id: "b", projectId: "second", createdAt: 3 },
		{ id: "a", projectId: "second", createdAt: 3 },
		{ id: "one", projectId: "first", createdAt: 2 },
		older,
	];
	const rows = () => sessionListing(sessions, projects, null, 10).groups.map(group => group.rows.map(row => row.id));
	const expected = [["one"], ["a", "b", "old"], ["unfiled"]];
	assert.deepEqual(rows(), expected);
	older.updatedAt = 10;
	sessions.reverse();
	assert.deepEqual(rows(), expected);
	assert.equal(sessions[0], older);
	sessions.push({ id: "new", projectId: "second", createdAt: 6 });
	assert.deepEqual(rows(), [["one"], ["new", "a", "b", "old"], ["unfiled"]]);
});

test("runs and Slack sessions are listed in their project, and keep their mark and place once kept", () => {
	const projects = [{ id: "work" }];
	const run = { id: "run", projectId: "work", createdAt: 3, scheduleId: "nightly", run: true };
	const slack = { id: "slack", projectId: "work", createdAt: 2, slackThread: "https://app.slack.com/client/T/C", ephemeralUntil: 9 };
	const sessions = [{ id: "new", projectId: "work", createdAt: 4 }, run, slack, { id: "loose", createdAt: 1, scheduleId: "daily", run: true }];
	const rows = () => sessionListing(sessions, projects, null).groups.map(group => group.rows.map(row => [row.id, originOf(row)]));
	const expected = [[["new", null], ["run", "schedule"], ["slack", "slack"]], [["loose", "schedule"]]];
	assert.deepEqual(rows(), expected);
	run.run = false;
	delete slack.ephemeralUntil;
	assert.deepEqual(rows(), expected);
});

test("the sidebar keeps threads with their parent and archived threads separate", () => {
	const projects = [{ id: "hidden", archived: true }];
	const sessions = [
		{ id: "last", parentId: "parent", createdAt: 4 },
		{ id: "archived", parentId: "parent", createdAt: 3, deleteAt: 20 },
		{ id: "first", parentId: "parent", createdAt: 2 },
		{ id: "parent", projectId: "hidden", createdAt: 1 },
	];
	assert.deepEqual(sessionListing(sessions, projects, null).groups, []);
	const { groups, threads, archived } = sessionListing(sessions, projects, "last");
	assert.deepEqual(groups[0].rows.map(row => row.id), ["parent"]);
	assert.deepEqual(threads.get("parent").map(row => row.id), ["first", "last"]);
	assert.deepEqual(archived.map(row => row.id), ["archived"]);
});

test("the web pickers and transcript use the account's catalog in the order sent, including new models", () => {
	const extra = { ...codex, models: [{ value: "new", label: "New model", hint: "New hint" }], efforts: ["low", "high"] };
	state.me = { providers: [extra, gemini], codex: null, gemini: active };
	assert.deepEqual(modelsFor(), [...extra.models, ...gemini.models]);
	assert.equal(planFor("new"), extra);
	assert.equal(modelText({ model: "new", effort: "high" }), "New model · High effort");
	assert.deepEqual(effortsFor("new").map(e => e.value), extra.efforts);
	assert.equal(planFor("opus"), undefined);
	assert.equal(planFor(codex.models[0].value), undefined);
	assert.equal(modelText({ model: "retired" }), "retired");

	state.me = { providers: PROVIDERS, claude: null, gemini: null, codex: null };
	for (const plan of PROVIDERS) {
		for (const { value, label } of plan.models) {
			assert.equal(planFor(value), plan);
			assert.equal(modelText({ model: value }), label);
			assert.deepEqual(effortsFor(value).map(e => e.value), plan.efforts);
			assert.deepEqual(modelsFor({ id: "saved", model: value }), plan.models);
		}
	}
	assert.equal(chosenEffort(effortsFor("neon"), "max").value, "xhigh");
	assert.equal(chosenEffort(effortsFor("neon"), null).value, "high");
});

test("new sessions and schedules prefer a project default, then a connected last choice, then the first connected plan", () => {
	state.me = { providers: [gemini, codex, claude], gemini: ended, codex: active, claude: active };
	assert.equal(startingModel({ defaultModel: "neon" }, "sonnet"), "neon");
	assert.equal(startingModel({ defaultModel: "retired" }, "sonnet"), "sonnet");
	assert.equal(startingModel(null, "neon"), codex.models[0].value);
	assert.equal(startingModel(null, "retired"), codex.models[0].value);
	state.me.codex = state.me.claude = null;
	assert.equal(startingModel(null, "sonnet"), "sonnet");
	assert.equal(startingModel(null, "retired"), "neon");
	state.me = { providers: [] };
	assert.equal(startingModel(null, "opus"), undefined);
});

test("refresh only replaces an automatic choice, not a pick, text, an image being decoded or an in-flight send", () => {
	state.me = { providers: [claude, gemini], claude: null, gemini: active };
	const blank = { id: null, model: "neon", draft: {} };
	assert.equal(sessionModel(blank, null, "sonnet"), "neon");
	state.me = { providers: [claude], claude: active };
	assert.equal(sessionModel(blank, null, "sonnet"), "sonnet");
	for (const draft of [{ model: "neon" }, { text: "unsent" }, { images: [{}] }]) {
		const session = { ...blank, draft };
		assert.equal(sessionModel(session, { defaultModel: "opus" }, "sonnet"), "neon");
		assert.deepEqual(modelsFor(session), claude.models);
	}
	assert.equal(sessionModel({ ...blank, sending: true }, null, "sonnet"), "neon");
});

test("changing projects applies the new default to a draft unless its model was chosen or disconnected", () => {
	state.me = { providers: [claude, gemini], claude: active, gemini: active };
	const session = { id: null, model: "sonnet", effort: "max", draft: { text: "Review the changes" } };
	const project = { defaultModel: "neon" };
	const moved = () => sessionModel(session, project, "fable", { projectChanged: true });
	assert.equal(sessionModel(session, project, "fable"), "sonnet");
	assert.equal(moved(), "neon");
	state.me.claude = ended;
	assert.equal(moved(), "sonnet");
	state.me.claude = active;
	Object.assign(session.draft, { model: "sonnet" });
	assert.equal(moved(), "sonnet");
});

test("only a saved session without a model implies Opus; unknown or ineligible sessions are read-only", () => {
	state.me = { providers: [codex, claude], codex: active, claude: null };
	assert.equal(sessionModel({ id: "old" }), "opus");
	assert.deepEqual(modelsFor({ id: "old" }), claude.models);
	assert.equal(sessionModel({ id: null }), codex.models[0].value);
	assert.equal(planFor(undefined), undefined);
	for (const model of ["retired", "neon"]) {
		const saved = { id: "saved", model };
		assert.equal(sessionModel(saved, { defaultModel: "opus" }, "sonnet"), model);
		assert.equal(planFor(model), undefined);
		assert.deepEqual(modelsFor(saved), []);
		assert.deepEqual(effortsFor(model), []);
	}
});

test("usage belongs to one account and plan; only legacy events infer the plan from the session", () => {
	const plan = { ...codex, usageWindows: { day: "Daily limit", month: "Monthly limit" } };
	state.me = { profile: { email: "one@example.com" }, providers: [claude, gemini, plan], claude: active, gemini: active, codex: active };
	assert.equal(usagePlan({ provider: "codex" }, "opus"), plan);
	assert.equal(usagePlan({ provider: "retired" }, "opus"), undefined);
	assert.equal(usagePlan({}, "neon"), gemini);
	assert.equal(usagePlan({}, "retired"), undefined);
	const info = { unifiedWindows: { day: { utilization: 0.759 }, month: {}, five_hour: { utilization: 0 } } };
	assert.deepEqual(usageWindows(plan, info), [{ label: "Daily limit", percent: 76 }]);
	assert.deepEqual(usageWindows(claude, info), [{ label: "5-hour limit", percent: 0 }, { label: "day", percent: 76 }]);
	assert.deepEqual(usageWindows(gemini, info), []);
	const key = usageKey("codex");
	assert.notEqual(usageKey("claude"), key);
	state.me.profile.email = "two@example.com";
	assert.notEqual(usageKey("codex"), key);
});

test("a pending dictation keeps both typed text and attachments in the draft", () => {
	for (const draft of [{ text: "Keep this" }, { images: [{ data: "jpeg" }] }]) {
		assert.equal(readyToSend({ ...draft, dictating: true }), false);
		assert.equal(readyToSend(draft), true);
	}
});

test("what is left to connect follows the project, the person's GitHub and each service's own way in", () => {
	const server = (name: string, more = {}) => ({ name, oauth: { signedIn: false }, headerNames: [], ...more });
	const github = (signedIn: boolean, ready = true) => [{ ...server("github"), oauth: { signedIn }, builtin: { ready } }];
	const project = { repo: "acme/web", accountCheckout: true, suggested: [{ name: "slack", title: "Slack", url: "https://mcp.slack.com/mcp" }, { name: "docs", title: "Docs", url: "https://docs.example/mcp" }] };
	const steps = (of: unknown, more: object) => readySteps(of as never, { planned: false, account: github(false), servers: [], ...more } as never)
		.map(step => [step.name, step.done, step.required]);

	assert.deepEqual(steps(project, {}), [["plan", false, true], ["github", false, true], ["slack", false, false], ["docs", false, false]]);
	assert.deepEqual(steps(project, { servers: undefined }).slice(2), [["slack", undefined, false], ["docs", undefined, false]], "nothing is called missing before it is known");
	assert.deepEqual(steps(project, { planned: true, account: github(true), servers: [server("slack", { oauth: { signedIn: true } }), server("docs", { headerNames: ["Authorization"] })] })
		.every(([, done]) => done), true);

	assert.deepEqual(steps({ repo: "acme/open", suggested: [] }, {})[1], ["github", false, false], "a public repository only needs GitHub to push");
	assert.deepEqual(steps({ repo: "acme/open", suggested: [] }, { servers: [server("github", { account: "separate" })] })[1], ["github", true, false], "a project that kept its own sign-in is connected");
	assert.equal(steps({ suggested: [] }, {}).length, 1, "a project without a repository does not ask for GitHub");
	assert.equal(steps(null, {}).length, 2, "before the first project, GitHub finds its repository");
	assert.equal(steps(project, { account: github(false, false) }).some(([name]) => name === "github"), false, "a deployment without GitHub never asks for it");
	assert.equal(steps(project, { servers: [server("slack", { builtin: { ready: false } })] }).some(([name]) => name === "slack"), false);

	assert.equal(serviceConnected(server("open", { oauth: { signedIn: false, open: true } })), true);
	assert.equal(serviceConnected(undefined), false);
});

test("a quiet week files a session under Older, and new work or an unread answer brings it back", () => {
	const day = 24 * 3_600_000, now = 30 * day;
	const row = (id: string, updated: number, more = {}) => ({ id, projectId: "work", createdAt: updated * day, updatedAt: updated * day, ...more });
	const filed = (...rows: object[]) => sessionListing(rows, [{ id: "work" }], "old", now).groups.map(group => [group.rows.map(r => r.id), group.older.map(r => r.id)])[0];
	assert.deepEqual(filed(row("new", 29), row("old", 10)), [["new"], ["old"]], "opening a row leaves it where it was chosen");
	assert.deepEqual(filed(row("old", 10, { unread: true }), row("busy", 9, { running: true })), [["old", "busy"], []]);
	assert.deepEqual(filed(row("old", 10, { kept: true })), [["old"], []], "reading it does not move it either");
	assert.deepEqual(filed(row("old", 10), row("thread", 29, { parentId: "old" })), [["old"], []], "a thread keeps its session current");
});

test("a folded session shows an unread answer inside it before work, and otherwise that it works", () => {
	const quiet = {}, working = { running: true }, unread = { unread: true };
	assert.equal(familyWork([working, unread]), "unread");
	assert.equal(familyWork([quiet, working]), "working");
	assert.equal(familyWork([quiet]), "");
	assert.equal(familyWork([{ running: true, unread: true }]), "working", "a new turn covers the last answer");
});
