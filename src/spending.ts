import { DurableObject } from "cloudflare:workers";
import { billingConfig, NoPlan, readBilling } from "./billing";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
// Billing reports lag by hours, so a short outage hides little. Work continues on the last good reading for this long.
const GRACE = 60 * MINUTE;
const unavailable = "Paid work is paused until billing is up to date. Try again later or contact the owner.";
const noPlan = "Paid work is paused because Cloudflare reports no active Workers Paid plan. The owner can check the plan in Cloudflare.";
type Bill = Awaited<ReturnType<typeof readBilling>>;
type Reading = { bill: Bill; checkedAt: number };

// Error subclasses lose their identity when Durable Objects relay an RPC error.
export function spendingRefusal(error: unknown): error is Error {
	return error instanceof Error && error.message.startsWith("Paid work is paused");
}

// When this isolate's checks started failing, if they have not succeeded since.
let unreachableSince: number | undefined;

async function ask(env: Env) {
	const check = async () => env.SPENDING.getByName("main").check();
	// A deploy resets the object under a call in flight. A new stub reaches its replacement.
	const reason = await check().catch(check);
	unreachableSince = undefined;
	return reason;
}

// Admission. A missing binding or failed RPC must never start paid work.
export async function checkSpending(env: Env) {
	try {
		return await ask(env);
	} catch {
		return unavailable;
	}
}

// Work already under way. An unreachable service says nothing about the limit, so it stops work only if it lasts.
export async function checkRunning(env: Env) {
	try {
		return await ask(env);
	} catch (error) {
		unreachableSince ??= Date.now();
		console.error(JSON.stringify({ spending: "unreachable", error: String(error) }));
		return Date.now() - unreachableSince < GRACE ? undefined : unavailable;
	}
}

export class Spending extends DurableObject<Env> {
	private pending?: Promise<void>;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		// Retire pre-upgrade estimates without touching the saved limit or Cloudflare report.
		ctx.storage.kv.delete("ledger");
	}

	private async reconcile() {
		const config = billingConfig(this.env);
		if (!config) throw new Error("Missing billing configuration.");
		const bill = await readBilling(config);
		const kv = this.ctx.storage.kv;
		const prior = kv.get<Reading>("reading")?.bill;
		if (prior && bill.start === prior.start) {
			// Cloudflare can correct a charge downwards. Losing the latest day means the report is incomplete.
			if (bill.currency !== prior.currency || (bill.latest ?? "") < (prior.latest ?? "")) throw new Error("Billing data went backwards.");
		} else if (prior && (bill.start < prior.start || Date.now() < prior.resetAt)) {
			throw new Error("Unexpected billing cycle.");
		}
		kv.put<Reading>("reading", { bill, checkedAt: Date.now() });
		kv.delete("failed");
		kv.delete("noPlan");
	}

	private async refresh(force: boolean) {
		const kv = this.ctx.storage.kv;
		const reading = kv.get<Reading>("reading");
		const now = Date.now();
		if (!force && reading && now < reading.bill.resetAt && now - reading.checkedAt < 5 * MINUTE && !kv.get("failed")) return;
		if (!force && now - (kv.get<number>("failed") ?? 0) < MINUTE) return;
		this.pending ??= this.reconcile().catch((error: unknown) => {
			console.error(JSON.stringify({ spending: "refresh failed", error: String(error) }));
			kv.put("failed", Date.now());
			if (error instanceof NoPlan) kv.put("noPlan", true);
			else kv.delete("noPlan");
		}).finally(() => { this.pending = undefined; });
		await this.pending;
	}

	private pause(reading: Reading, limit: number, owner = false) {
		const { bill, checkedAt } = reading;
		const now = Date.now();
		if (!billingConfig(this.env) || now >= bill.resetAt || now - checkedAt > GRACE
			|| bill.currency !== "USD" || !bill.latest || bill.total === null || now - Date.parse(bill.latest) >= 3 * DAY) {
			if (this.ctx.storage.kv.get("noPlan")) return noPlan;
			return owner ? "Paid work is paused until billing is up to date." : unavailable;
		}
		if (limit > 0 && Math.round(bill.total * 100) < limit) return;
		if (owner) return limit === 0
			? "Paid work is paused. Raise or remove the limit to resume."
			: "Cloudflare charges reached the limit. Raise or remove it to resume paid work.";
		if (limit <= bill.items[0].cost * 100) return "Paid work is paused by the shared spending limit. Ask the owner to raise it.";
		return `Paid work is paused by the shared spending limit. Try again after ${new Date(bill.resetAt).toUTCString()} or ask the owner to raise it.`;
	}

	async check() {
		const kv = this.ctx.storage.kv;
		if (kv.get("limit") === undefined) return;
		await this.refresh(false);
		// The owner may have changed or removed the limit during the request.
		const limit = kv.get<number>("limit");
		if (limit === undefined) return;
		const reading = kv.get<Reading>("reading");
		return reading ? this.pause(reading, limit) : unavailable;
	}

	async billing(limitCents?: number | null) {
		await this.refresh(true);
		const kv = this.ctx.storage.kv;
		const reading = kv.get<Reading>("reading");
		if (!reading) throw new Error("No billing data.");
		const { bill, checkedAt } = reading;
		if (limitCents === null) kv.delete("limit");
		else if (limitCents !== undefined) kv.put("limit", limitCents);
		const limit = kv.get<number>("limit") ?? null;
		const pause = (limit === null ? undefined : this.pause(reading, limit, true)) ?? (kv.get("failed") ? "Showing the last available charges." : undefined);
		return { ...bill, spending: { limitCents: limit, resetAt: bill.resetAt, checkedAt, pause } };
	}
}
