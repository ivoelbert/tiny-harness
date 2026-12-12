// What the page knows, shared by its modules: who is signed in (their profile, and their Claude connection or null),
// their projects, sessions and MCP servers, and the session that is open.
export const state = { me: null, projects: [], project: null, sessions: [], servers: [], current: null };

export const MODELS = [
	{ value: "opus", label: "Opus", hint: "Strong all-rounder for long tasks" },
	{ value: "fable", label: "Fable", hint: "Deepest reasoning, slower" },
	{ value: "sonnet", label: "Sonnet", hint: "Faster, for everyday work" },
];
export const EFFORTS = [
	{ value: "low", label: "Low", name: "Low", hint: "Quick answers with little thinking." },
	{ value: "medium", label: "Med", name: "Medium", hint: "Some thinking before each step." },
	{ value: "high", label: "High", name: "High", hint: "Thorough. A good default." },
	{ value: "xhigh", label: "XHigh", name: "Extra high", hint: "More thinking for hard problems." },
	{ value: "max", label: "Max", name: "Max", hint: "As much thinking as it needs. Slowest." },
];
