// Threads: sessions that a session's agent starts, to work on several things at once. A thread is a session like
// any other, on its own machine with its own conversation, filed under the session that started it. Threads go one
// level deep: a thread cannot start threads. This file has no storage or network code. It checks what the agent
// sent and says what a thread is doing. The account's registry starts threads, and ThreadsEgress is how the agent
// reaches it.

// With its extension, so that Node can load this file in the tests.
import { LEGACY_MODEL, modelChoices, planFor, sessionPreferences, type Preferences } from "./providers.ts";

export const MAX_THREAD_PROMPT_CHARS = 100_000;
// The longest a request waits for threads to finish. Claude Code ends a command after two minutes by default.
export const MAX_WAIT_SECONDS = 100;

export type NewThread = Preferences & { name: string; prompt: string };
export type ThreadMessage = Preferences & { prompt: string };

// How a thread's latest turn went. "idle" is a thread no message has reached yet.
export type ThreadState = "running" | "done" | "failed" | "stopped" | "idle";
// A reply can be available while the CLI is still finishing background work.
// `unreadMessages` counts what the parent sent and the turn cancelled by failing or stopping.
export type ThreadReply = { state: ThreadState; reply: string | null; error: string | null; unreadMessages?: number };

// What a notification says. `text` is Markdown in an answer, and null when there are no words for it.
export type News = { kind: "answer" | "question" | "failed" | "message"; text: string | null };

const PROMPT_HELP = `"prompt" is the thread's first message, up to ${MAX_THREAD_PROMPT_CHARS} characters. Write it for an agent that has not seen this conversation.`;

export function threadChoices(model: Preferences["model"] = LEGACY_MODEL) {
	const plan = planFor(model);
	return plan ? modelChoices([plan]) : "This model is no longer available.";
}

function fields(input: unknown, allowed: string[]): Record<string, unknown> | { error: string } {
	if (typeof input !== "object" || input === null || Array.isArray(input)) return { error: "Send one JSON object in the request body." };
	const unknown = Object.keys(input).filter((key) => !allowed.includes(key));
	if (unknown.length > 0) return { error: `A thread has no ${unknown.map((key) => JSON.stringify(key)).join(", ")}. Its fields are ${allowed.join(", ")}.` };
	return input as Record<string, unknown>;
}

function parsePrompt(body: Record<string, unknown>, defaults: Partial<Preferences>): ThreadMessage | { error: string } {
	const { prompt, model = defaults.model ?? LEGACY_MODEL, effort = defaults.effort ?? "high" } = body;
	if (typeof prompt !== "string" || prompt.trim() === "" || prompt.length > MAX_THREAD_PROMPT_CHARS) return { error: PROMPT_HELP };
	const choice = { model, effort };
	if (!sessionPreferences(choice, defaults.model)) return { error: threadChoices(defaults.model) };
	return { prompt: prompt.trim(), ...choice };
}

// Checks what the agent sent to start a thread. Without a model and effort, a thread uses its session's.
// Each refusal says what to send instead, because the agent reads it.
export function parseThread(input: unknown, defaults: Partial<Preferences>): NewThread | { error: string } {
	const body = fields(input, ["name", "prompt", "model", "effort"]);
	if ("error" in body) return body as { error: string };
	const title = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
	if (!title || title.length > 80 || /\p{Cc}/u.test(title)) return { error: `"name" is what the user sees in their list of sessions: 1 to 80 characters, such as "Fix the flaky login test".` };
	const message = parsePrompt(body, defaults);
	return "error" in message ? message : { name: title, ...message };
}

// Checks a later message to a thread.
export function parseThreadMessage(input: unknown, defaults: Partial<Preferences>): ThreadMessage | { error: string } {
	const body = fields(input, ["prompt", "model", "effort"]);
	return "error" in body ? (body as { error: string }) : parsePrompt(body, defaults);
}

// How long a request waits, from its `wait` query parameter.
export function waitSeconds(value: string | null): number {
	const seconds = Number(value);
	return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, MAX_WAIT_SECONDS) : 0;
}

type Stored = { type?: unknown; result?: unknown; is_error?: unknown; exitCode?: unknown; stopped?: unknown; error?: unknown; unread?: number };

// Newest first. A single CLI invocation can emit several results, including a short postscript about a
// background command. The parent needs the original answer as well as any later corrections.
export function replyOf(events: Iterable<Stored>, { running, started }: { running: boolean; started: boolean }): ThreadReply {
	const answers: string[] = [];
	let end: Stored | undefined;
	for (const event of events) {
		if (event.type === "harness.user") break;
		if (event.type === "harness.turn_end") end ??= event;
		else if (event.type === "result" && typeof event.result === "string" && event.result.trim()) answers.push(event.result);
	}
	const reply = answers.reverse().join("\n\n") || null;
	if (running) return { state: "running", reply, error: null };
	if (!started) return { state: "idle", reply: null, error: null };
	const unread = end?.unread ? { unreadMessages: end.unread } : {};
	if (end?.stopped) return { state: "stopped", reply, error: null, ...unread };
	if (end?.exitCode === 0) return { state: "done", reply, error: null };
	const error = typeof end?.error === "string" ? end.error : end ? `The turn ended with exit code ${String(end.exitCode)}.` : "The turn ended without a reply.";
	return { state: "failed", reply, error, ...unread };
}
