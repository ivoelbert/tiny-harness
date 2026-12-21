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

// The page includes scheduled runs so their sessions open like any other.
export const SESSIONS = "/sessions?runs=1";

// Finish the whole batch before allowing another attempt. Even an optional request can end
// the sign-in. A missing list stays distinct from a successful, empty one.
export async function startup({ me, sessions, projects, servers, schedules } = {}) {
	const signal = AbortSignal.timeout(15_000);
	const get = (path) => api("GET", path, undefined, signal);
	const results = await Promise.allSettled([
		me ?? get("/me"), sessions ?? get(SESSIONS), projects ?? get("/projects"),
		servers ?? get("/mcp"), schedules ?? get("/schedules"),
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
