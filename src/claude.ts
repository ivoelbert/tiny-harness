// Each account's Claude: a token for the person's own Claude plan, from Claude Code's `claude setup-token`
// (see login.ts). It is sealed in the account's registry and added to requests by the Worker, so no session's
// machine ever holds it. Sessions use the plan the way Claude Code on the person's computer would.

// The account's token, or undefined when it has none or the one it had has ended.
export const claudeFor = (env: Env, user: string): Promise<string | undefined> => env.REGISTRY.getByName(user).claudeToken();

// Claude Code in the container signs in with a placeholder token; the real one replaces it here.
export function authorize(headers: Headers, token: string): void {
	headers.delete("x-api-key");
	headers.set("authorization", `Bearer ${token}`);
}

// A code from claude.ai: letters, digits, and a few separators, such as "abc123#def456".
export const looksLikeCode = (text: string) => /^[A-Za-z0-9_\-.#~]{8,512}$/.test(text);

// ---- Reading `claude setup-token`, which src/login.ts runs ----

// What the CLI shows, without the terminal's colors, cursor moves, and links.
export const plain = (text: string) => text.replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, "").replace(/\x1b\[[0-9;?>]*[A-Za-z]/g, " ").replace(/\x1b[()][A-Za-z0-9]/g, "");

export const addressIn = (text: string) => /https:\/\/claude\.ai\/oauth\/authorize\?[A-Za-z0-9_\-=&%.]+/.exec(plain(text))?.[0];

// What the CLI printed after a code was handed to it, or undefined while it is still finishing.
export function outcomeOf(text: string, now: number): { token: string; expiresAt: number } | { refused: "code" | "policy" | "on-hold" | "failed" } | undefined {
	const shown = plain(text);
	const token = /sk-ant-oat\d\d-[A-Za-z0-9_-]{20,}/.exec(shown)?.[0];
	if (token) {
		const days = /valid for\s+(\d+)\s+days?/i.exec(shown);
		const years = /valid for\s+(\d+)?\s*years?/i.exec(shown);
		const life = days ? Number(days[1]) * 86_400_000 : years ? Number(years[1] ?? 1) * 365 * 86_400_000 : 365 * 86_400_000;
		return { token, expiresAt: now + life };
	}
	if (/policy does not permit/i.test(shown)) return { refused: "policy" };
	if (/on hold/i.test(shown)) return { refused: "on-hold" };
	if (/wasn.t accepted|invalid.{0,20}code/i.test(shown)) return { refused: "code" };
	if (/OAuth error|✘/.test(shown)) return { refused: "failed" };
	return undefined;
}
