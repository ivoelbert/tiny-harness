// What the page knows, shared by its modules: who is signed in (their profile and plan connections),
// their projects, sessions, MCP servers and schedules, and the session that is open. `view` is "schedules" while the
// calendar takes the open session's place. A session with `run` set is a schedule's run that nobody wrote in: it
// is filed under Scheduled runs until a reply moves it into its project.
export const state = { me: null, projects: [], project: null, sessions: [], servers: [], schedules: [], current: null, view: "session" };
export const listed = (id) => state.sessions.find((s) => s.id === id);
export const familyRoot = (row) => row?.parentId ? listed(row.parentId) : row;
// Restore the parent first, even when a thread has its own archive deadline.
export function archivedBy(row) {
	const root = familyRoot(row);
	return root?.deleteAt ? root : row?.deleteAt ? row : null;
}
export const hasDraft = (session) => !!(session?.draft?.text || session?.draft?.images?.length);
export function readyToSend({ text, images = [] } = {}) {
	return !!(text?.trim() || images.length) && images.length <= 4 && images.every(image => image.data);
}

const CLAUDE = [
	{ value: "opus", label: "Opus", hint: "Strong all-rounder for long tasks" },
	{ value: "fable", label: "Fable", hint: "Deepest reasoning, slower" },
	{ value: "sonnet", label: "Sonnet", hint: "Faster, for everyday work" },
];
export const NEON = { value: "neon", label: "Gemini 4 Neon", hint: "Google AI Pro or Ultra · Antigravity" };
export const CODEX = [
	{ value: "gpt-6.3-astra", label: "GPT-6.3 Astra", hint: "ChatGPT · Complex, long-running work" },
	{ value: "gpt-6.2-astra", label: "GPT-6.2 Astra", hint: "ChatGPT · Deep reasoning" },
	{ value: "gpt-6.2-sol", label: "GPT-6.2 Sol", hint: "ChatGPT · Faster everyday coding" },
];
const EFFORTS = [
	{ value: "low", label: "Low", name: "Low", hint: "Quick answers with little thinking." },
	{ value: "medium", label: "Med", name: "Medium", hint: "Some thinking before each step." },
	{ value: "high", label: "High", name: "High", hint: "Thorough. A good default." },
	{ value: "xhigh", label: "XHigh", name: "Extra high", hint: "More thinking for hard problems." },
	{ value: "max", label: "Max", name: "Max", hint: "As much thinking as it needs. Slowest." },
];

const models = [...CLAUDE, NEON, ...CODEX];
export function planFor(model) {
	if (model === NEON.value) return "gemini";
	return CODEX.some(option => option.value === model) ? "codex" : "claude";
}

export const newSessionModels = () => models.filter(({ value }) => state.me[planFor(value)] !== undefined);
export const effortsFor = (model) => model === NEON.value ? EFFORTS.filter((option) => option.value !== "max") : EFFORTS;

const MODEL_NAMES = Object.fromEntries(models.map((option) => [option.value, option.label]));
const EFFORT_NAMES = Object.fromEntries(EFFORTS.map((option) => [option.value, option.name]));
export function modelText({ model, effort }) {
	if (!model) return "";
	const name = MODEL_NAMES[model] ?? model;
	return effort ? `${name} · ${EFFORT_NAMES[effort] ?? effort} effort` : name;
}
