import { projectKey, seal, unseal } from "./vault.ts";

export type SecretInfo = { name: string; version: string };
export type StoredSecret = SecretInfo & { sealed: string };
export type SecretProposal = { name: string; reason: string; remove: boolean };
export type SecretChange = {
	name: string; version: string | null; request?: string; session?: string;
} & ({ action: "save"; secret: StoredSecret } | { action: "delete" | "dismiss" });

// These control the shell, loaders, credential routing or the harness itself. Never let a
// suggested name turn the value a person enters into a startup command or a proxy address.
const reserved = /^(?:_|PATH|HOME|USER|LOGNAME|SHELL|ENV|IFS|CDPATH|PWD|OLDPWD|SHLVL|SHELLOPTS|PROMPT_COMMAND|PS[0-4]|LANG|TMPDIR|IS_SANDBOX|JOB_TIMEOUT|(?:ALL|HTTP|HTTPS|NO)_PROXY|SSL_CERT_FILE|SSL_CERT_DIR|CURL_CA_BUNDLE|GH_TOKEN|GITHUB_TOKEN)$|^(?:BASH|LD_|DYLD_|LC_|NODE_|PYTHON|PERL|RUBY|GIT_|CLAUDE_|ANTHROPIC_|TINY_INTERNAL_)/;

function validName(name: unknown): name is string {
	return typeof name === "string" && /^[A-Z_][A-Z0-9_]{0,63}$/.test(name) && !reserved.test(name);
}
const invalidName = { error: "Use up to 64 uppercase letters, digits or underscores. Don’t start with a digit or use a reserved environment name." };

// The machine can ask, but it cannot supply a value, choose a project, or answer a card.
export function parseSecretProposal(body: unknown): SecretProposal | { error: string } {
	const { name, reason, remove = false } = (body ?? {}) as Record<string, unknown>;
	if (!validName(name)) return invalidName;
	if (typeof remove !== "boolean" || typeof reason !== "string" || !reason.trim() || reason.length > 300 || /[\p{Cc}\p{Cf}]/u.test(reason)
		|| Object.keys(body as object).some(key => !["name", "reason", "remove"].includes(key))) {
		return { error: "Send only a name, a one-line reason (up to 300 characters) and optionally remove: true." };
	}
	return { name, reason: reason.trim(), remove };
}

// Seal before crossing the Registry RPC boundary. Neither the change nor the response
// contains the cleartext, even if the write conflicts with another device.
export async function secretChange(root: string, user: string, project: string, body: unknown): Promise<SecretChange | { error: string }> {
	const { name, version = null, action, value, request, session } = (body ?? {}) as Record<string, unknown>;
	if (!validName(name)) return invalidName;
	const id = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9-]{36}$/.test(v);
	if (version !== null && !id(version)) return { error: "Check the secret version." };
	const card = id(request) && id(session) ? { request, session } : undefined;
	if (!card && (request !== undefined || session !== undefined || action === "dismiss")) return { error: "Check the secret request." };
	if (action === "dismiss" || (action === "delete" && version)) return { ...card, name, version, action };
	if (action !== "save" || typeof value !== "string" || !value.trim() || /[\0\r\n\p{Cs}]/u.test(value) || new TextEncoder().encode(value).length > 4096) {
		return { error: "Enter a single-line value of 1 to 4096 bytes." };
	}
	const next = crypto.randomUUID();
	const sealed = await seal(await projectKey(root, user, project), `${name}:${next}`, value);
	return { ...card, name, version, action, secret: { name, version: next, sealed } };
}

export async function secretEnvironment(root: string, user: string, project: string, records: StoredSecret[]) {
	const key = await projectKey(root, user, project);
	const env: Record<string, string> = {};
	for (const { name, version, sealed } of records) {
		env[name] = await unseal(key, `${name}:${version}`, sealed);
	}
	return env;
}

// JSON can expand a byte into a six-character escape. Read ahead but never display that extra text.
export const SECRET_LOOKAHEAD = 6 * 4096;

export function scrubOutput(text: string, env: Record<string, string>, limit = text.length) {
	text = text.slice(0, limit + SECRET_LOOKAHEAD);
	const forms = Object.values(env).flatMap(value => [value, JSON.stringify(value).slice(1, -1)]);
	// Mark the original ranges, including overlaps. Never search the replacement text:
	// even a one-letter value like 'e' could otherwise multiply the output at each pass.
	let mask: Uint8Array | undefined;
	for (const value of new Set(forms)) {
		for (let i = text.indexOf(value); i !== -1 && i < limit; i = text.indexOf(value, i + value.length)) {
			mask ??= new Uint8Array(Math.min(text.length, limit));
			mask.fill(1, i, i + value.length);
		}
	}
	text = text.slice(0, limit);
	if (!mask) return text;
	let out = "", start = 0;
	for (let i = mask.indexOf(1); i !== -1; i = mask.indexOf(1, start)) {
		out += text.slice(start, i) + "[redacted]";
		start = mask.indexOf(0, i);
		if (start === -1) return out;
	}
	return out + text.slice(start);
}
