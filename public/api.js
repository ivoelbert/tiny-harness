// Talking to the Worker. A request the Worker refuses for want of a sign-in calls the handler set with onSignedOut.

let signedOut = () => {};
export const onSignedOut = (handler) => {
	signedOut = handler;
};
export const signedOutNow = () => signedOut();

export async function api(method, path, body) {
	const response = await fetch(`/api${path}`, {
		method,
		headers: body === undefined ? {} : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	if (response.status === 401) {
		signedOut();
		throw new Error("Sign in to continue.");
	}
	const data = await response.json().catch(() => ({}));
	if (!response.ok) throw Object.assign(new Error(data.error ?? `The request failed (${response.status}).`), { code: data.code });
	return data;
}
