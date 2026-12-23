import assert from "node:assert/strict";
import { test } from "node:test";
import { loadSessions, onSignedOut, startup } from "../public/api.js";

const account = {
	"/api/me": { providers: [] },
	"/api/sessions?runs=1": [{ id: "saved", projectId: "work" }],
	"/api/projects": [{ id: "work" }],
	"/api/mcp": [{ name: "github" }],
	"/api/schedules": [{ id: "daily" }],
	"/api/sessions?shared=1": [], "/api/schedules?shared=1": [],
};

function fixture(t, responses = account) {
	const failures = new Map();
	const requests = [];
	t.mock.method(globalThis, "fetch", async (path, { method }) => {
		assert.equal(method, "GET");
		requests.push(path);
		const failure = failures.get(path);
		if (failure === "offline") throw new TypeError("Failed to fetch");
		if (failure) return new Response("Unavailable", { status: failure });
		return Response.json(responses[path]);
	});
	return { failures, requests };
}

test("missing schedules and connections can recover separately without reopening a session", async t => {
	const { failures, requests } = fixture(t);
	failures.set("/api/schedules", 503);
	failures.set("/api/mcp", "offline");
	const partial = await startup();
	assert.equal(partial.servers, null);
	assert.equal(partial.schedules, null);
	assert.deepEqual(partial.sessions, account["/api/sessions?runs=1"]);
	assert.deepEqual(partial.projects, account["/api/projects"]);

	requests.length = 0;
	failures.delete("/api/mcp");
	const connected = await startup(partial);
	assert.deepEqual(requests, ["/api/mcp", "/api/schedules", "/api/schedules?shared=1"]);
	assert.deepEqual(connected.servers, account["/api/mcp"]);
	assert.equal(connected.schedules, null);

	requests.length = 0;
	failures.clear();
	const complete = await startup(connected);
	assert.deepEqual(requests, ["/api/schedules", "/api/schedules?shared=1"]);
	assert.deepEqual(complete.schedules, account["/api/schedules"]);
	assert.equal(complete.sessions, partial.sessions);
});

test("offline, server errors and invalid responses never stand in for an empty account", async t => {
	const { failures } = fixture(t);
	for (const path of Object.keys(account)) failures.set(path, "offline");
	await assert.rejects(startup(), /account/);
	failures.clear();
	for (const [path, message] of [["/api/me", /account/], ["/api/sessions?runs=1", /sessions/], ["/api/projects", /projects/]]) {
		for (const status of [503, 200]) {
			failures.set(path, status);
			await assert.rejects(startup(), message);
		}
		failures.clear();
	}
	const recovered = await startup();
	assert.deepEqual(recovered.sessions, account["/api/sessions?runs=1"]);
	assert.deepEqual(recovered.me, account["/api/me"]);
});

test("successful empty lists need no retry", async t => {
	const { requests } = fixture(t, {
		"/api/me": account["/api/me"], "/api/sessions?runs=1": [], "/api/projects": [], "/api/mcp": [], "/api/schedules": [], "/api/sessions?shared=1": [], "/api/schedules?shared=1": [],
	});
	const empty = await startup();
	assert.deepEqual(empty, { me: account["/api/me"], sessions: [], projects: [], servers: [], schedules: [] });
	requests.length = 0;
	await startup(empty);
	assert.deepEqual(requests, []);
});

test("a 401 from any service takes precedence over recovery, even alongside a 503", async t => {
	const { failures } = fixture(t);
	const signedOut = t.mock.fn();
	onSignedOut(signedOut);
	t.after(() => onSignedOut(() => {}));
	for (const path of Object.keys(account)) {
		failures.set("/api/projects", 503);
		failures.set(path, 401);
		assert.equal(await startup(), null);
		failures.clear();
	}
	assert.equal(signedOut.mock.callCount(), Object.keys(account).length);
});

test("coworkers' sessions join the list in order, and an unreachable coworker doesn't block the account", async t => {
	const owner = { id: "ana", name: "Ana" };
	const { failures } = fixture(t, { ...account,
		"/api/sessions?runs=1": [{ id: "new", updatedAt: 3 }, { id: "old", updatedAt: 1 }],
		"/api/sessions?shared=1": [{ id: "theirs", updatedAt: 2, owner }],
	});
	assert.deepEqual((await startup()).sessions.map(s => s.id), ["new", "theirs", "old"]);
	failures.set("/api/sessions?shared=1", 503);
	failures.set("/api/schedules?shared=1", 503);
	const alone = await startup();
	assert.deepEqual(alone.sessions.map(s => s.id), ["new", "old"]);
	assert.deepEqual(alone.schedules, account["/api/schedules"]);
	// A later refresh must fail instead, or it would drop the sessions already listed.
	await assert.rejects(loadSessions());
});
