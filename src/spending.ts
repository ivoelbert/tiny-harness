import { DurableObject } from "cloudflare:workers";
import { billingConfig, readBilling } from "./billing";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const unavailable = "Paid work is paused until billing is up to date. Try again later or contact the owner.";
type Bill = Awaited<ReturnType<typeof readBilling>>;
type Reading = { bill: Bill; checkedAt: number };

// Error subclasses lose their identity when Durable Objects relay an RPC error.
export function spendingRefusal(error: unknown): error is Error {
	return error instanceof Error && error.message.startsWith("Paid work is paused");
}

// A missing binding or failed RPC must never open admission.
export async function checkSpending(env: Env) {
	try {
		return await env.SPENDING.getByName("main").check();
	} catch {
		return unavailable;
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
			if (bill.currency !== prior.currency || (bill.latest ?? "") < (prior.latest ?? "")
				|| (bill.total ?? 0) < (prior.total ?? 0)) throw new Error("Billing data went backwards.");
		} else if (prior && (bill.start < prior.start || Date.now() < prior.resetAt)) {
			throw new Error("Unexpected billing cycle.");
		}
		kv.put<Reading>("reading", { bill, checkedAt: Date.now() });
		kv.delete("failed");
	}

	private async refresh(force: boolean) {
		const kv = this.ctx.storage.kv;
		const reading = kv.get<Reading>("reading");
		const now = Date.now();
		if (!force && reading && now < reading.bill.resetAt && now - reading.checkedAt < 5 * MINUTE && !kv.get("failed")) return;
		if (!force && now - (kv.get<number>("failed") ?? 0) < MINUTE) return;
		this.pending ??= this.reconcile().catch(() => { kv.put("failed", Date.now()); }).finally(() => { this.pending = undefined; });
		await this.pending;
	}

	private pause(reading: Reading, limit: number, owner = false) {
		const { bill, checkedAt } = reading;
		const now = Date.now();
		if (!billingConfig(this.env) || this.ctx.storage.kv.get("failed") || now >= bill.resetAt || now - checkedAt > 5 * MINUTE
			|| bill.currency !== "USD" || !bill.latest || bill.total === null || now - Date.parse(bill.latest) >= 3 * DAY) {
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
		const pause = limit === null ? (kv.get("failed") ? "Showing the last available charges." : undefined) : this.pause(reading, limit, true);
		return { ...bill, spending: { limitCents: limit, resetAt: bill.resetAt, checkedAt, pause } };
	}
}
