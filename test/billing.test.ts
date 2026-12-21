import assert from "node:assert/strict";
import { test } from "node:test";
import { readBilling } from "../src/billing.ts";

const now = Date.parse("2027-02-10T18:00:00Z");
const plan = { rate_plan: { id: "WORKERS_PAID" }, price: 7, currency: "USD", current_period_start: "2027-01-31T12:00:00Z", current_period_end: "2027-02-28T12:00:00Z" };
const charge = { BillingPeriodStart: "2027-01-31T00:00:00Z", BillingCurrency: "USD", ServiceFamilyName: "Workers", ServiceName: "Containers CPU", ChargePeriodStart: "2027-02-09T00:00:00Z", BilledCost: 1.25 };
const config = { accountId: "ours", token: "test" };

test("the current Workers cycle counts the plan once and sums daily charges before rounding", async (t) => {
	const rows = [
		{ ...charge, CumulatedContractedCost: 12 },
		{ ...charge, ChargePeriodStart: charge.BillingPeriodStart, BilledCost: 0.004 },
		{ ...charge, ServiceName: "Container disk", BilledCost: 0.004 },
		{ ...charge, ServiceName: "Durable Objects requests", BilledCost: 0 },
		{ ...charge, ServiceName: "Workers Standard", BilledCost: 0.5 },
		{ ...charge, BillingPeriodStart: "2026-12-31T00:00:00Z", BilledCost: 99 },
		{ ...charge, ServiceName: "Storage", ServiceFamilyName: "R2", BilledCost: 40 },
	];
	t.mock.method(globalThis, "fetch", async (url, options) => {
		assert.equal(options.headers.authorization, "Bearer test");
		// Workers rejects "error" before sending, and "follow" could forward the token.
		assert.equal(options.redirect, "manual");
		assert.match(url, /^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/ours\//);
		return Response.json({ success: true, result: url.endsWith("/billable-usage") ? rows : [{ ...plan, rate_plan: { id: "r2_paid" }, price: 23 }, plan] });
	});
	const bill = await readBilling(config, now);
	assert.deepEqual([bill.start, bill.end, bill.latest], ["2027-01-31", "2027-02-28", "2027-02-09"]);
	assert.deepEqual(bill.items.map(({ name, cost }) => [name, cost.toFixed(2)]), [["Workers plan", "7.00"], ["Storage", "40.00"], ["Containers", "1.26"], ["Workers usage", "0.50"], ["Durable Objects", "0.00"]]);
	assert.equal(bill.total?.toFixed(2), "48.76");
});

test("a missing report is distinct from a zero-cost day, and an invalid charge fails the reading", async (t) => {
	let rows = [];
	t.mock.method(globalThis, "fetch", async (url) => Response.json({ success: true, result: url.endsWith("/billable-usage") ? rows : [plan] }));
	assert.equal((await readBilling(config, now)).total, null);
	rows = [{ ...charge, BilledCost: 0 }];
	assert.equal((await readBilling(config, now)).total, 7);
	rows = [{ ...charge, BillingCurrency: "EUR" }];
	await assert.rejects(readBilling(config, now), /invalid charge/);
	rows = [{ ...charge, BilledCost: null }];
	await assert.rejects(readBilling(config, now), /invalid charge/);
	await assert.rejects(readBilling(config, Date.parse(plan.current_period_end)), /current Workers Paid plan/);
});
