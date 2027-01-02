// Calls that wait for the person. Some servers, such as Google's, ask before they send an email or change a shared
// file: the call comes back with a question (MCP's form elicitation) and runs once it is sent again with the answer.
// The conversation shows the question as a card. The call and the server's state stay in the Worker until then, and
// only the owner's own click answers, so nothing in the container can approve what the agent asked for.
import { isInputRequiredResult, type Client } from "@modelcontextprotocol/client";
import { appsOf, catalogEntry } from "./catalog";
import { redact } from "./mcp";
import { connectionTo, refusedSignIn, serverWith, withClient, type Connection } from "./mcpClient";
import { connectionRegistry } from "./projects";

const CALL_TIMEOUT_MS = 110_000;
// What one value of a session's storage takes, with room for the rest of the record.
export const MAX_WAITING_CHARS = 1_000_000;
// Google forgets a question after seven days.
export const WAITS_MS = 7 * 86_400_000;
// An allowed call that has no answer by now was cut off.
export const CUT_OFF_MS = 3 * CALL_TIMEOUT_MS;

export type Choice = { value: string; label: string; allows: boolean };
// What the person is asked, as the server words it. `message` is Markdown.
export type Question = { message: string; title: string; choices: Choice[] };
// `key` and `field` say where the answer goes, and `state` is the server's own, sent back as it came.
type Asked = { key: string; field: string; state?: string; question: Question };
type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
export type WaitingCall = Asked & { server: string; tool: string; args: Record<string, unknown> };
export type Approval = WaitingCall & { request: string; at: number; running?: number };
// What came of it, for tiny mcp result. `text` is the answer the gateway would have given to the call.
export type ApprovalResult = { at: number; server: string; tool: string; declined?: true; ok?: boolean; text?: string };

const text = (value: unknown, limit: number) => typeof value === "string" ? value.slice(0, limit) : "";

// Google ends each line of a preview with two spaces. The apps draw no such breaks, so each line is a paragraph.
const paragraphs = (markdown: string) => markdown.replace(/ {2,}\r?\n(?!\r?\n)/g, "\n\n");

// Reads the one kind of question a card can show: a single choice from a list.
export function questionOf(result: { inputRequests?: unknown; requestState?: unknown }): Asked | undefined {
	const [[key, request], ...more] = Object.entries((result.inputRequests ?? {}) as Record<string, { method?: string; params?: Record<string, any> }>);
	if (!request || more.length || request.method !== "elicitation/create") return;
	const { message, requestedSchema } = request.params ?? {};
	const [[field, schema], ...others] = Object.entries((requestedSchema?.properties ?? {}) as Record<string, Record<string, any>>);
	if (!schema || others.length) return;
	const listed: [unknown, unknown][] = Array.isArray(schema.enum) ? schema.enum.map((value: unknown, index: number) => [value, schema.enumNames?.[index] ?? value])
		: Array.isArray(schema.oneOf) ? schema.oneOf.map((option: { const?: unknown; title?: unknown }) => [option.const, option.title ?? option.const]) : [];
	if (!listed.length || listed.length > 10 || listed.some(([value]) => typeof value !== "string" || !value)) return;
	const choices = listed.map(([value, label]) => ({ value: value as string, label: text(label, 120) || value as string, allows: !/^(DENY|DECLINE|CANCEL|NO)(_|$)/i.test(value as string) }));
	if (!choices.some((choice) => choice.allows)) return;
	return { key, field, state: text(result.requestState, Infinity) || undefined, question: { message: paragraphs(text(message, 20_000)), title: text(schema.title, 500), choices } };
}

// Calls a tool, with the person's answer when the server asked for one.
export async function callTool(server: Connection, name: string, args: Record<string, unknown>, answer?: Pick<Asked, "key" | "field" | "state"> & { value: string }): Promise<{ result: ToolResult } | { asked: Asked | undefined }> {
	const params = { name, arguments: args, ...(answer && { requestState: answer.state, inputResponses: { [answer.key]: { action: "accept" as const, content: { [answer.field]: answer.value } } } }) };
	const result: unknown = await withClient(await serverWith(server, name), (client) => client.callTool(params, { timeout: CALL_TIMEOUT_MS, ...(server.asks && { allowInputRequired: true }) }));
	return isInputRequiredResult(result) ? { asked: questionOf(result) } : { result: result as ToolResult };
}

// A tool that failed says why in its text, such as a 502 from the API behind it. The transcript shows the first line.
export const whyFailed = (result: ToolResult) => result.isError ? (result.content as { type?: string; text?: string }[] | undefined)?.find((block) => block.type === "text")?.text?.split("\n")[0] : undefined;

// Makes the call the person allowed. What the server answers is cleaned of credentials, as the gateway does.
export async function runApproved(env: Env, user: string, scope: string | undefined, call: Approval, value: string): Promise<{ ok: boolean; text: string; why?: string } | { asked: Asked }> {
	const registry = env.REGISTRY.getByName(connectionRegistry(user, scope));
	const usable = await env.REGISTRY.getByName(user).usableIn(user, scope, appsOf(env));
	const found = usable.includes(call.server) ? await registry.mcpOpen(call.server) : undefined;
	if (!found || (found.tools && !found.tools.includes(call.tool))) return { ok: false, text: JSON.stringify({ error: `${call.server} is no longer connected.` }), why: "No longer connected" };
	const { server, secrets } = connectionTo(env, registry, call.server, found);
	try {
		const done = await callTool(server, call.tool, call.args, { key: call.key, field: call.field, state: call.state, value });
		if ("asked" in done) return done.asked ? { asked: done.asked } : { ok: false, text: JSON.stringify({ error: "The server asked for something this can't show." }), why: "Asked for more" };
		const { isError, content, structuredContent } = done.result, why = whyFailed(done.result);
		const clean = redact(JSON.stringify({ isError: Boolean(isError), content, structuredContent }, null, 1), secrets);
		return { ok: !isError, text: clean.length > MAX_WAITING_CHARS ? JSON.stringify({ isError: Boolean(isError), note: "It ran. The answer is too large to keep." }) : clean, why: why && redact(why, secrets) };
	} catch (error) {
		const signedOut = refusedSignIn(error), title = catalogEntry(call.server)?.title ?? call.server;
		// A lost answer doesn't say whether the call ran.
		return { ok: false, why: signedOut ? `Not signed in to ${title}` : redact(String(error), secrets),
			text: JSON.stringify({ error: signedOut ? `${title} needs the user to sign in again: tiny connect request mcp ${call.server}.` : `No answer from ${title}: ${redact(String(error), secrets)}. Check whether it happened before you try again.` }) };
	}
}
