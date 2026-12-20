// The public part of a provider. /me sends the entries this account can use, in picker order.
// Connection state is separate: a disconnected plan is still a choice, an ineligible one isn't.
const efforts = ["low", "medium", "high", "xhigh", "max"] as const;
export const PROVIDERS = [
	{
		id: "claude", name: "Claude", efforts, images: true, forks: true,
		// Claude Code can add plan-specific windows before the harness has labels for them.
		showOtherUsageWindows: true,
		usageWindows: { five_hour: "5-hour limit", seven_day: "Weekly limit", seven_day_opus: "Weekly, Opus", seven_day_sonnet: "Weekly, Sonnet" },
		models: [
			{ value: "opus", label: "Opus", hint: "Strong all-rounder for long tasks" },
			{ value: "fable", label: "Fable", hint: "Deepest reasoning, slower" },
			{ value: "sonnet", label: "Sonnet", hint: "Faster, for everyday work" },
		],
	},
	{
		id: "gemini", name: "Gemini", efforts: efforts.slice(0, -1), images: true, forks: true, usageWindows: {},
		models: [{ value: "neon", label: "Gemini 4 Neon", hint: "Google AI Pro or Ultra · Antigravity" }],
	},
	{
		id: "codex", name: "ChatGPT", efforts, images: true, forks: true,
		usageWindows: { five_hour: "5-hour limit", seven_day: "Weekly limit" },
		models: [
			{ value: "gpt-6.3-astra", label: "GPT-6.3 Astra", hint: "ChatGPT · Complex, long-running work" },
			{ value: "gpt-6.2-astra", label: "GPT-6.2 Astra", hint: "ChatGPT · Deep reasoning" },
			{ value: "gpt-6.2-sol", label: "GPT-6.2 Sol", hint: "ChatGPT · Faster everyday coding" },
		],
	},
] as const;

export type Plan = typeof PROVIDERS[number];
export type Provider = Plan["id"];
export type Plans = readonly Plan[];
export type Preferences = { model: Plan["models"][number]["value"]; effort: typeof efforts[number] };

// Only sessions saved before model selection existed have no model. They ran Claude Code.
export const LEGACY_MODEL = "opus";

export function planFor(model: unknown, plans: Plans = PROVIDERS) {
	return plans.find(plan => plan.models.some(option => option.value === model));
}

// ChatGPT and Gemini are opt-in for one account per deployment, even after a session was created.
export function enabled(env: Env, user: string, id: Provider) {
	const owners = env as { GEMINI_USER_ID?: string; CODEX_USER_ID?: string };
	switch (id) {
		case "claude": return true;
		case "gemini": return user === owners.GEMINI_USER_ID;
		case "codex": return user === owners.CODEX_USER_ID;
	}
}

export const plansFor = (env: Env, user: string) => PROVIDERS.filter(plan => enabled(env, user, plan.id));
export const PUBLIC_PLANS = PROVIDERS.filter(plan => plan.id === "claude");

export function preferences(input: unknown, plans: Plans): input is Preferences {
	const choice = input as Preferences | null;
	return !!choice && !!planFor(choice.model, plans)?.efforts.includes(choice.effort);
}

// Already-created sessions, including their children, can change models only within their plan.
export function sessionPreferences(input: unknown, model: Preferences["model"] = LEGACY_MODEL): input is Preferences {
	const plan = planFor(model);
	return !!plan && preferences(input, [plan]);
}

export function modelChoices(plans: Plans) {
	return plans.map(plan => `${plan.name}: "model": ${plan.models.map(m => m.value).join(", ")}. "effort": ${plan.efforts.join(", ")}.`).join(" ");
}
