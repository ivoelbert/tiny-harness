// Seals MCP server credentials before they are stored, with AES-256-GCM and a key that exists only as the
// Worker secret MCP_KEY. Someone who can read the Durable Object's storage but not the Worker's secrets
// sees only sealed values.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const toBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

async function importKey(hexKey: string): Promise<CryptoKey> {
	if (!/^[0-9a-f]{64}$/i.test(hexKey)) throw new Error("MCP_KEY must be 64 hexadecimal characters (openssl rand -hex 32)");
	const raw = Uint8Array.from(hexKey.match(/../g) as string[], (pair) => parseInt(pair, 16));
	return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

// `label` names what the value belongs to. A sealed value opens only with the label it was sealed with,
// so a value copied onto another record does not open there.
export async function seal(hexKey: string, label: string, plaintext: string): Promise<string> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(label) }, await importKey(hexKey), encoder.encode(plaintext));
	return `${toBase64(iv)}.${toBase64(new Uint8Array(sealed))}`;
}

export async function unseal(hexKey: string, label: string, sealed: string): Promise<string> {
	const [iv, data] = sealed.split(".").map(fromBase64);
	const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(label) }, await importKey(hexKey), data);
	return decoder.decode(plaintext);
}
