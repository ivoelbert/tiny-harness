// Cloudflare bills the Workers plan once per cycle, separately from daily metered charges.
// Both are account-wide, even when only one application uses a particular service.
type Subscription = {
	rate_plan: { id: string };
	current_period_start: string;
	current_period_end: string;
	price: number;
	currency: string;
};

type Charge = {
	BillingPeriodStart: string;
	BillingCurrency: string;
	ChargePeriodStart: string;
	ServiceFamilyName?: string;
	ServiceName: string;
	BilledCost: number;
};

export function billingConfig(env: Env) {
	const { BILLING_ACCOUNT_ID: accountId, BILLING_API_TOKEN: token } = env as {
		BILLING_ACCOUNT_ID?: string;
		BILLING_API_TOKEN?: string;
	};
	return accountId && token ? { accountId, token } : undefined;
}

// Authentication already checked the invitation. Resolve the role by account ID
// so a legacy billing viewer can never inherit spending controls.
export async function billingAccess(env: Env, user: string) {
	if (!billingConfig(env)) return;
	try {
		if (await env.ACCOUNTS.getByName("main").isAdmin(user)) return "admin";
	} catch {
		return "unavailable";
	}
	if ((env as { BILLING_USER_ID?: string }).BILLING_USER_ID === user) return "viewer";
}

// Several meters (for example, container CPU, memory and disk) can belong to one product.
function product(charge: Charge) {
	const name = `${charge.ServiceName} ${charge.ServiceFamilyName ?? ""}`;
	if (/\bcontainers?\b/i.test(name)) return "Containers";
	if (/\bdurable objects?\b/i.test(name)) return "Durable Objects";
	if (/\bworkers\b/i.test(name)) return "Workers usage";
	return /storage|snapshot|\br2\b/i.test(name) ? "Storage" : "Other usage";
}

const day = (time: number) => new Date(time).toISOString().slice(0, 10);

export async function readBilling({ accountId, token }: { accountId: string; token: string }, now = Date.now()) {
	const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}`;
	const signal = AbortSignal.timeout(10_000);
	async function list<T>(path: string) {
		const response = await fetch(`${base}/${path}`, { headers: { authorization: `Bearer ${token}` }, redirect: "manual", signal });
		if (!response.ok) throw new Error(`Cloudflare refused the billing request (HTTP ${response.status}).`);
		const body = await response.json() as { success: boolean; result: T[]; result_info?: { total_count: number } };
		if (!body.success || !Array.isArray(body.result) || (body.result_info && body.result_info.total_count > body.result.length)) {
			throw new Error("Cloudflare returned incomplete billing data.");
		}
		return body.result;
	}

	// Billable usage defaults to the current cycle. It supplies only the start, so read the
	// renewal date from the subscription rather than guessing how long this month is.
	const [plans, charges] = await Promise.all([list<Subscription>("subscriptions?per_page=50"), list<Charge>("billable-usage")]);
	const plan = plans.find((p) => p.rate_plan?.id?.toLowerCase() === "workers_paid" && Date.parse(p.current_period_start) <= now && now < Date.parse(p.current_period_end));
	if (!plan || !Number.isFinite(plan.price) || plan.price < 0 || !/^[A-Z]{3}$/.test(plan.currency)) throw new Error("Cloudflare did not return a current Workers Paid plan.");
	const start = day(Date.parse(plan.current_period_start));
	const end = day(Date.parse(plan.current_period_end));
	const today = day(now);
	const usage = new Map<string, number>();
	let latest: string | null = null;
	let containersThrough: string | null = null;
	for (const charge of charges) {
		const service = product(charge);
		if (day(Date.parse(charge.BillingPeriodStart)) !== start) continue;
		const date = day(Date.parse(charge.ChargePeriodStart));
		if (date < start || date > end || date > today) continue;
		if (charge.BillingCurrency !== plan.currency || !Number.isFinite(charge.BilledCost)) throw new Error("Cloudflare returned an invalid charge.");
		// BilledCost is for this day. CumulatedContractedCost would count earlier days again.
		usage.set(service, (usage.get(service) ?? 0) + charge.BilledCost);
		if (!latest || date > latest) latest = date;
		if (service === "Containers" && (!containersThrough || date > containersThrough)) containersThrough = date;
	}
	const items = [{ name: "Workers plan", cost: plan.price }, ...Array.from(usage, ([name, cost]) => ({ name, cost })).sort((a, b) => b.cost - a.cost)];
	return { start, end, resetAt: Date.parse(plan.current_period_end), currency: plan.currency, latest, containersThrough, items, total: latest ? items.reduce((sum, item) => sum + item.cost, 0) : null };
}
