// What the page knows, shared by its modules: who is signed in (their profile, and their Claude connection or null),
// their sessions and MCP servers, the session that is open, and whether a message is on its way to the Worker.
export const state = { me: null, sessions: [], servers: [], current: null, sending: false };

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
