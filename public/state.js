// What the page knows, shared by its modules: who is signed in (their profile and plan connections),
// their projects, sessions, MCP servers and schedules, and the session that is open. `view` is "schedules" while the
// calendar takes the open session's place. A session with `run` set is a schedule's run that nobody wrote in: it
// is filed with its schedule, not in the lists of sessions.
export const state = { me: null, projects: [], project: null, sessions: [], servers: [], schedules: [], current: null, view: "session" };

// Claude models are also available to schedules. Neon is only offered in the composer.
export const MODELS = [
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
export const EFFORTS = [
	{ value: "low", label: "Low", name: "Low", hint: "Quick answers with little thinking." },
	{ value: "medium", label: "Med", name: "Medium", hint: "Some thinking before each step." },
	{ value: "high", label: "High", name: "High", hint: "Thorough. A good default." },
	{ value: "xhigh", label: "XHigh", name: "Extra high", hint: "More thinking for hard problems." },
	{ value: "max", label: "Max", name: "Max", hint: "As much thinking as it needs. Slowest." },
];
