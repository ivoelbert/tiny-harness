// The public part of a provider. /me sends the entries this account can use, in picker order.
// Connection state is separate: a disconnected plan is still a choice, an ineligible one isn't.
const efforts = ["low", "medium", "high", "xhigh", "max"] as const;
export const PROVIDERS = [
	{
		id: "claude", name: "Claude", efforts, images: true, forks: true,
		// Claude Code can add plan-specific windows before the harness has labels for them.
		showOtherUsageWindows: true,
		usageWindows: { five_hour: "5-hour limit", seven_day: "Weekly limit", seven_day_opus: "Weekly, Opus", seven_day_sonnet: "Weekly, Sonnet" },
		// Sessions, schedules and projects store the stable value. Claude Code receives the exact model,
		// so the label always names what runs. Move a value to a new model here and in Dockerfile.claude.
		models: [
			{ value: "opus", model: "claude-opus-5-6", label: "Opus 5.6", hint: "Strong all-rounder for long tasks" },
			{ value: "fable", model: "claude-fable-5-2", label: "Fable 5.2", hint: "Deepest reasoning, slower" },
			{ value: "sonnet", model: "claude-sonnet-5-6", label: "Sonnet 5.6", hint: "Faster, for everyday work" },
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

// Titles are short and run on the small model.
export const CLAUDE_TITLE_MODEL = "claude-haiku-5-5";

// The exact Claude model a stored value runs. Turns accept only listed values, so the fallback is a guard.
export function claudeModel(value: string): string {
	const claude = PROVIDERS.find(plan => plan.id === "claude")!;
	return claude.models.find(option => option.value === value)?.model ?? value;
}
export type Provider = Plan["id"];
export type Plans = readonly Plan[];
export type Preferences = { model: Plan["models"][number]["value"]; effort: typeof efforts[number] };

// Only sessions saved before model selection existed have no model. They ran Claude Code.
export const LEGACY_MODEL = "opus";

export function planFor(model: unknown, plans: Plans = PROVIDERS) {
	return plans.find(plan => plan.models.some(option => option.value === model));
}

// Availability applies to existing sessions as well as new ones.
export function enabled(env: Env, _user: string, id: Provider) {
	switch (id) {
		case "claude": return true;
		case "gemini": return !!env.GEMINI;
		case "codex": return !!env.CODEX;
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
