// Connecting a person's Claude plan. Anthropic lets a Claude plan sign in only through its own flow, so this
// does not sign in itself: it runs the stock Claude Code CLI's `claude setup-token` in a machine of its own, one
// per account, and relays two things between it and the page. The CLI prints a claude.ai address, which the
// page opens; the person approves there, and claude.ai shows them a code, which the page hands back to the CLI.
// The CLI then prints a token for the plan that lasts a year, which the Worker seals in the account's registry.
//
// The CLI draws a terminal interface, so it runs under `script` for a terminal, reading what the page sends
// from a file and writing everything it shows to another. It runs detached, like a session's turn, so a
// connection survives this object being evicted between the two steps.
import { DurableObject } from "cloudflare:workers";
import { addressIn, outcomeOf } from "./claude";

const DIR = "/tmp/claude-login";
// Wide enough that the address and the token are never wrapped across lines.
const START = `
dir=$1
pkill -f "claude setup-token" 2>/dev/null; pkill -f "tail -f $dir/in" 2>/dev/null
rm -rf "$dir"; mkdir -p "$dir"; : > "$dir/in"
setsid bash -c 'tail -f "$1/in" | script -qfec "stty cols 4000 rows 50; exec claude setup-token" /dev/null > "$1/out" 2>&1' login "$dir" > /dev/null 2>&1 < /dev/null &
`;
const STOP = `pkill -f "claude setup-token" 2>/dev/null; pkill -f "tail -f $1/in" 2>/dev/null; rm -rf "$1"; true`;

const ENV = { HOME: "/root", TERM: "xterm-256color", LANG: "C.UTF-8" };
// An address claude.ai has not been asked for in this long is started again, so the person never opens a stale one.
const FRESH_MS = 8 * 60_000;
const IDLE_MS = 10 * 60_000;

export type LoginStep =
	| { step: "open"; url: string }
	| { step: "connected"; token: string; expiresAt: number }
	// `again` is a fresh address: a code works once, so a refused one needs a new sign-in.
	| { step: "refused"; reason: "code" | "policy" | "on-hold" | "failed"; again?: string };

export class ClaudeLogin extends DurableObject<Env> {
	// When the current address was printed and when the last code was handed over. Stored, so a person who takes
	// a few minutes on claude.ai finds the sign-in still there even if this object was evicted meanwhile.
	private get startedAt(): number {
		return this.ctx.storage.kv.get<number>("startedAt") ?? 0;
	}
	private set startedAt(at: number) {
		this.ctx.storage.kv.put("startedAt", at);
	}
	private get pastedAt(): number {
		return this.ctx.storage.kv.get<number>("pastedAt") ?? 0;
	}
	private set pastedAt(at: number) {
		this.ctx.storage.kv.put("pastedAt", at);
	}

	// Starts a sign-in, or returns the address of the one in progress while it is fresh.
	async open(): Promise<LoginStep> {
		if (this.startedAt && Date.now() - this.startedAt < FRESH_MS && this.container.running) {
			const url = addressIn(await this.output());
			if (url) return { step: "open", url };
		}
		await this.ensureContainer();
		await this.run(START, [DIR]);
		this.startedAt = Date.now();
		this.pastedAt = 0;
		const url = await this.waitFor((text) => addressIn(text), 30_000);
		if (!url) {
			this.startedAt = 0;
			return { step: "refused", reason: "failed" };
		}
		return { step: "open", url };
	}

	// Hands the CLI the code claude.ai showed, and waits for what it makes of it.
	async paste(code: string): Promise<LoginStep> {
		if (!this.startedAt || !this.container.running) return { step: "refused", reason: "code", again: (await this.restart()) ?? undefined };
		const before = (await this.output()).length;
		// The CLI reads a long code as a paste, and an Enter that arrives with a paste is part of it, not a submit.
		// So Enter follows on its own once the CLI shows the code in its field.
		await this.run(`printf '%s' "$2" >> "$1/in"`, [DIR, code]);
		await this.waitFor((text) => (text.length > before ? true : undefined), 5_000);
		await new Promise((resolve) => setTimeout(resolve, 300));
		await this.run(`printf '\\r' >> "$1/in"`, [DIR]);
		this.pastedAt = Date.now();
		const outcome = await this.waitFor((text) => outcomeOf(text.slice(before), Date.now()), 45_000);
		if (outcome && "token" in outcome) {
			await this.finish();
			return { step: "connected", ...outcome };
		}
		const reason = outcome?.refused ?? "failed";
		// The CLI cannot go on after a policy or an account on hold, and needs a new sign-in after anything else.
		if (reason === "policy" || reason === "on-hold") {
			await this.finish();
			return { step: "refused", reason };
		}
		return { step: "refused", reason, again: (await this.restart()) ?? undefined };
	}

	async cancel(): Promise<void> {
		await this.finish();
	}

	async alarm(): Promise<void> {
		if (Date.now() - Math.max(this.startedAt, this.pastedAt) >= IDLE_MS) await this.finish();
		else await this.ctx.storage.setAlarm(Date.now() + IDLE_MS);
	}

	private async restart(): Promise<string | undefined> {
		const step = await this.open();
		return step.step === "open" ? step.url : undefined;
	}

	// Nothing of a sign-in stays: the CLI, its output with the token, and the machine.
	private async finish(): Promise<void> {
		this.startedAt = 0;
		this.pastedAt = 0;
		if (!this.container.running) return;
		await this.run(STOP, [DIR]).catch(() => undefined);
		await this.container.destroy().catch(() => undefined);
	}

	private get container(): Container {
		const container = this.ctx.container;
		if (!container) throw new Error("This Durable Object has no container configured");
		return container;
	}

	private async ensureContainer(): Promise<void> {
		const container = this.container;
		await this.ctx.storage.setAlarm(Date.now() + IDLE_MS);
		if (container.running) return;
		container.start({ image: container.images.login, instance: "lite", enableInternet: true, entrypoint: ["sleep", "infinity"] });
		await this.run("true", [], 120_000);
	}

	private async output(): Promise<string> {
		return (await this.run(`cat "$1/out" 2>/dev/null`, [DIR])).text;
	}

	private async waitFor<T>(read: (text: string) => T | undefined, timeoutMs: number): Promise<T | undefined> {
		const end = Date.now() + timeoutMs;
		while (Date.now() < end) {
			const found = read(await this.output());
			if (found !== undefined) return found;
			await new Promise((resolve) => setTimeout(resolve, 250));
		}
		return undefined;
	}

	private async run(script: string, args: string[], timeoutMs = 20_000): Promise<{ exitCode: number; text: string }> {
		const process = await this.container.exec(["bash", "-c", script, "login", ...args], { cwd: "/", env: ENV, stderr: "combined", signal: AbortSignal.timeout(timeoutMs) });
		const output = await process.output();
		return { exitCode: output.exitCode, text: new TextDecoder().decode(output.stdout) };
	}
}
