// The App Store Connect API, signed with the Team Key from the testflight environment. Both app releases use it.
import { createPrivateKey, sign } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

export const team = "MHPUSV6BZN";
export const { ASC_PRIVATE_KEY: privateKey } = process.env;
// Child processes get the key only when a release passes it to them.
delete process.env.ASC_PRIVATE_KEY;
export const kid = process.env.ASC_KEY_ID?.trim();
export const iss = process.env.ASC_ISSUER_ID?.trim();
if (!kid || !iss || !privateKey) throw new Error("Set ASC_KEY_ID, ASC_ISSUER_ID and ASC_PRIVATE_KEY in the testflight environment");
if (!/^[A-Z0-9]{10}$/.test(kid)) throw new Error("ASC_KEY_ID must be the 10-character key ID from App Store Connect");
if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(iss)) throw new Error("ASC_ISSUER_ID must be the issuer UUID from App Store Connect Team Keys");
const key = createPrivateKey(privateKey);
if (key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error("ASC_PRIVATE_KEY must be the P-256 private key from Apple's .p8 file");

// Processing can outlast a token. Sign each request separately.
// A read that can't reach Apple gets one more try. A write doesn't, because Apple may have received the first one.
export async function apple(path, method = "GET", data, retry = method === "GET") {
	const iat = Math.floor(Date.now() / 1000) - 30; // Allow for a small difference between the runner and Apple clocks.
	const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
	const token = `${encode({ alg: "ES256", kid, typ: "JWT" })}.${encode({ iss, iat, exp: iat + 300, aud: "appstoreconnect-v1" })}`;
	const signature = sign("sha256", Buffer.from(token), { key, dsaEncoding: "ieee-p1363" });
	const response = await fetch(`https://api.appstoreconnect.apple.com/v1/${path}`, {
		method, body: data && JSON.stringify({ data }),
		headers: { Authorization: `Bearer ${token}.${signature.toString("base64url")}`, "Content-Type": "application/json" },
	}).catch(error => {
		if (!retry) throw error;
		console.log(`Couldn't reach App Store Connect (${error.cause?.code ?? error.message}). Trying once more.`);
	});
	if (!response) {
		await wait(5_000);
		return apple(path, method, data, false);
	}
	if (response.status === 401) throw new Error("App Store Connect rejected the token (401). Check that the testflight issuer ID, key ID and .p8 belong to the same active Team Key.");
	if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
	if (response.status !== 204) return response.json();
}
