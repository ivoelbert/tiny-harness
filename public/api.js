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
		throw new Error("Sign in to continue.");
	}
	const data = await response.json().catch(() => ({}));
	if (!response.ok) throw Object.assign(new Error(data.error ?? `The request failed (${response.status}).`), { code: data.code, status: response.status });
	return data;
}
