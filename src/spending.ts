import { DurableObject } from "cloudflare:workers";
import { billingConfig, readBilling } from "./billing";
import { MACHINES } from "./projects";
import { MAC_LEASE } from "./mac";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const USD = 1_000_000; // Integer microdollars, including the sub-cent machine renewals.
const MAC_MINUTE = 90_000;
const unavailable = "Paid work is paused until billing is up to date. Try again later or contact the owner.";
const day = (time: number) => new Date(time).toISOString().slice(0, 10);
type Bill = Awaited<ReturnType<typeof readBilling>>;
type Reading = { bill: Bill; checkedAt: number };
type Ledger = {
	// Overlapping reservations on one physical machine pay only for additional minutes.
	until: Record<string, number>;
	cloud: Record<string, number>;
	macs: Record<string, { from: number; until: number }>;
	closed: Record<string, number>;
};
type Cost =
	| { machine: keyof typeof MACHINES; key: string }
	| { mac: string }
	| { storage: true }
	| { dictation: true };

// Error subclasses lose their identity when Durable Objects relay an RPC error.
export function spendingRefusal(error: unknown): error is Error {
	return error instanceof Error && error.message.startsWith("Paid work is paused");
}

export function runnerCost(provider: string, id: string): Cost {
	return { machine: "standard-1", key: provider + ":" + id };
}

// Only Worker code calls these RPCs. A missing binding or failed RPC must never open admission.
export async function reserve(env: Env, ...costs: Cost[]) {
	try {
		return await env.SPENDING.getByName("main").reserve(costs);
	} catch {
		return unavailable;
	}
}

type MacOutcome = "stopped" | "not-created";

export async function closeMac(env: Env, tag: string, outcome: MacOutcome = "stopped") {
	try {
		await env.SPENDING.getByName("main").closeMac(tag, outcome);
	} catch {
		// The whole deadline remains charged. Never prevent a stop.
	}
}

function macCost(from: number, until: number) {
	return Math.max(1, Math.ceil((until - from) / MINUTE)) * MAC_MINUTE;
}

function close(ledger: Ledger, tag: string, now: number) {
	const lease = ledger.macs[tag];
	if (!lease) return;
	const end = Math.min(now, lease.until);
	const date = day(end);
	ledger.closed[date] = (ledger.closed[date] ?? 0) + macCost(lease.from, end);
	delete ledger.macs[tag];
}

function add(ledger: Ledger, cost: Cost, now: number) {
	if ("mac" in cost) {
		const lease = ledger.macs[cost.mac] ??= { from: now, until: now };
		// Namespace ensures another hour. Allow one minute for the upstream request.
		lease.until = Math.max(lease.until, now + MAC_LEASE + MINUTE);
		return true;
	}
	let end = now;
	// Allow for transcript/metadata storage, or two minutes of Whisper, before usage posts.
	let amount = "dictation" in cost ? 2_000 : 1_000;
	if ("machine" in cost) {
		const { cpu, memory } = MACHINES[cost.machine];
		const disk = { "standard-1": 8, "standard-2": 12, "standard-3": 16, "standard-4": 20 }[cost.machine];
		// Full CPU, memory and disk, ignoring free allowances. Cover Cloudflare's
		// twenty-minute inactivity timer even if the controlling object disappears.
		end = (Math.ceil(now / MINUTE) + 21) * MINUTE;
		const start = Math.max(now, ledger.until[cost.key] ?? 0);
		if (start >= end) return false;
		amount = Math.ceil((end - start) / 1000 * (20 * cpu + 2.5 * memory + 0.07 * disk));
		ledger.until[cost.key] = end;
	}
	const date = day(end);
	ledger.cloud[date] = (ledger.cloud[date] ?? 0) + amount;
	return true;
}

function estimate(ledger: Ledger, bill: Bill) {
	// Keep the most recent reported day and its predecessor too. A single fresh
	// service row doesn't imply all meters for that date have finished posting.
	const cutoff = bill.containersThrough ? day(Date.parse(bill.containersThrough) - DAY) : bill.start;
	let cloud = 0, mac = 0;
	for (const [date, amount] of Object.entries(ledger.cloud)) if (date >= bill.start && date >= cutoff) cloud += amount;
	for (const [date, amount] of Object.entries(ledger.closed)) if (date >= bill.start) mac += amount;
	for (const { from, until } of Object.values(ledger.macs)) mac += macCost(from, until);
	const actual = Math.ceil(Math.max(bill.items[0].cost, bill.total ?? 0) * USD);
	return { cloud, mac, committed: actual + cloud + mac };
}

export class Spending extends DurableObject<Env> {
	private pending?: Promise<void>;

	private ledger(now: number): Ledger {
		const ledger = this.ctx.storage.kv.get<Ledger>("ledger") ?? { until: {}, macs: {}, cloud: {}, closed: {} };
		for (const [key, end] of Object.entries(ledger.until)) if (end <= now) delete ledger.until[key];
		for (const [key, lease] of Object.entries(ledger.macs)) if (lease.until <= now) close(ledger, key, now);
		const cutoff = day(now - 35 * DAY);
		for (const bucket of [ledger.cloud, ledger.closed]) for (const date of Object.keys(bucket)) if (date < cutoff) delete bucket[date];
		return ledger;
	}

	closeMac(tag: string, outcome: MacOutcome = "stopped") {
		const now = Date.now();
		const ledger = this.ledger(now);
		if (outcome === "not-created") delete ledger.macs[tag];
		else close(ledger, tag, now);
		this.ctx.storage.kv.put("ledger", ledger);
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

	private pause(reading: Reading, committed: number, limit: number, now: number, owner = false) {
		const { bill, checkedAt } = reading;
		if (!billingConfig(this.env) || this.ctx.storage.kv.get("failed") || now >= bill.resetAt || now - checkedAt > 5 * MINUTE
			|| bill.currency !== "USD" || !bill.latest || now - Date.parse(bill.latest) >= 3 * DAY) {
			return owner ? "Paid work is paused until billing is up to date." : unavailable;
		}
		if (owner && committed >= limit * 10_000) return limit === 0
			? "Paid work is paused. Raise or remove the limit to resume."
			: "You’ve reached the shared limit. Raise or remove it to resume paid work.";
		if (limit * 10_000 <= bill.items[0].cost * USD) return "Paid work is paused by the shared spending limit. Ask the owner to raise it.";
		if (committed >= limit * 10_000) {
			return `Paid work is paused by the shared spending limit. Try again after ${new Date(bill.resetAt).toUTCString()} or ask the owner to raise it.`;
		}
	}

	async reserve(costs: Cost[]) {
		const kv = this.ctx.storage.kv;
		if (kv.get("limit") !== undefined) await this.refresh(false);
		else if (!costs.length) return;
		// No await from here through the single durable write. Re-read after any
		// network I/O, including a concurrent cap change or another account's start.
		const now = Date.now();
		const limit = kv.get<number>("limit");
		const ledger = this.ledger(now);
		let changed = false;
		for (const cost of costs) if (add(ledger, cost, now)) changed = true;
		if (limit !== undefined) {
			const reading = kv.get<Reading>("reading");
			if (!reading) return unavailable;
			const reason = this.pause(reading, estimate(ledger, reading.bill).committed, limit, now);
			if (reason) return reason;
		}
		if (changed) kv.put("ledger", ledger);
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
		const now = Date.now();
		const { cloud, mac, committed } = estimate(this.ledger(now), bill);
		const pause = limit === null ? (kv.get("failed") ? "Showing the last available charges." : undefined) : this.pause(reading, committed, limit, now, true);
		return { ...bill, spending: { limitCents: limit, resetAt: bill.resetAt, checkedAt, cloud: cloud / USD, mac: mac / USD, committed: committed / USD, pause } };
	}
}
