// Talking to the Worker. A request the Worker refuses for want of a sign-in calls the handler set with onSignedOut.

let signedOut = () => {};
export const onSignedOut = (handler) => {
	signedOut = handler;
};
export const signedOutNow = () => signedOut();

export async function api(method, path, body, signal) {
	const audio = body instanceof Int16Array;
	const response = await fetch(`/api${path}`, {
		method, signal,
		headers: body === undefined ? {} : { "content-type": audio ? "audio/pcm" : "application/json" },
		body: audio ? body : JSON.stringify(body),
	});
	if (response.status === 401) {
		signedOut();
		throw Object.assign(new Error("Sign in to continue."), { status: 401 });
	}
	const data = await response.json().catch(() => ({}));
	if (!response.ok) throw Object.assign(new Error(data.error ?? `The request failed (${response.status}).`), { code: data.code, status: response.status });
	return data;
}

// Other people's shared sessions, schedules and artifacts come as separate lists, whose rows name their owner.
// The page includes scheduled runs so their sessions open like any other.
async function both(mine, shared, signal, optional) {
	const get = (path) => api("GET", path, undefined, signal);
	const lists = await Promise.all([get(mine), get(shared).catch((error) => {
		if (!optional || error.status === 401) throw error;
		return [];
	})]);
	return lists.every(Array.isArray) ? lists.flat() : null;
}
export const loadSessions = async (signal, optional) => (await both("/sessions?runs=1", "/sessions?shared=1", signal, optional))?.sort((a, b) => b.updatedAt - a.updatedAt);
export const loadSchedules = (signal, optional) => both("/schedules", "/schedules?shared=1", signal, optional);
export const loadWorkflows = () => both("/workflows", "/workflows?shared=1", undefined, true);
export const loadArtifacts = async () => (await both("/artifacts", "/artifacts?shared=1"))?.sort((a, b) => b.updatedAt - a.updatedAt);

// Finish the whole batch before allowing another attempt. Even an optional request can end
// the sign-in. A missing list stays distinct from a successful, empty one.
export async function startup({ me, sessions, projects, servers, schedules } = {}) {
	const signal = AbortSignal.timeout(15_000);
	const get = (path) => api("GET", path, undefined, signal);
	const results = await Promise.allSettled([
		me ?? get("/me"), sessions ?? loadSessions(signal, true), projects ?? get("/projects"),
		servers ?? get("/mcp"), schedules ?? loadSchedules(signal, true),
	]);
	if (results.some(result => result.reason?.status === 401)) return null;
	const [account, index, directory, connections, calendar] = results.map(result => result.value);
	// Session and project links can only be resolved with both indexes.
	if (!Array.isArray(account?.providers)) throw new Error("We couldn’t load your account.");
	if (!Array.isArray(index)) throw new Error("We couldn’t load your sessions.");
	if (!Array.isArray(directory)) throw new Error("We couldn’t load your projects.");
	return {
		me: account, sessions: index, projects: directory,
		servers: Array.isArray(connections) ? connections : null,
		schedules: Array.isArray(calendar) ? calendar : null,
	};
}
