import assert from "node:assert/strict";
import { test } from "node:test";
import { describe, localLabel, nextAfter, occurrences, parseRepeat, parseSchedule } from "../src/schedules.ts";

const at = (iso: string) => Date.parse(iso);
const iso = (times: number[]) => times.map((time) => new Date(time).toISOString().slice(0, 16) + "Z");
const CORDOBA = "America/Argentina/Cordoba";
const NEW_YORK = "America/New_York";

test("a time of day is the person's, not UTC's", () => {
	const daily = { days: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"], at: "09:00" } as const;
	assert.deepEqual(iso(occurrences({ ...daily, days: [...daily.days] }, CORDOBA, at("2026-12-15T00:00Z"), at("2026-12-17T00:00Z"))), ["2026-12-15T12:00Z", "2026-12-16T12:00Z"]);
	// Monday morning in Tokyo is still Sunday in UTC.
	assert.deepEqual(iso(occurrences({ days: ["mon"], at: "08:00" }, "Asia/Tokyo", at("2026-12-12T00:00Z"), at("2026-12-20T00:00Z"))), ["2026-12-13T23:00Z"]);
	assert.deepEqual(iso(occurrences({ days: ["mon", "wed", "fri"], at: "18:30" }, "Asia/Tokyo", at("2026-12-14T00:00Z"), at("2026-12-21T00:00Z"))), [
		"2026-12-14T09:30Z",
		"2026-12-16T09:30Z",
		"2026-12-18T09:30Z",
	]);
});

test("a range includes its start and not its end, and the next run is strictly later", () => {
	const daily = { days: ["tue"] as const, at: "09:00" };
	const repeat = { ...daily, days: [...daily.days] };
	assert.deepEqual(iso(occurrences(repeat, CORDOBA, at("2026-12-15T12:00Z"), at("2026-12-22T12:00Z"))), ["2026-12-15T12:00Z"]);
	assert.equal(nextAfter(repeat, CORDOBA, at("2026-12-15T12:00Z")), at("2026-12-22T12:00Z"));
	assert.equal(nextAfter(repeat, CORDOBA, at("2026-12-15T11:59Z")), at("2026-12-15T12:00Z"));
	assert.equal(nextAfter({ monthDay: 1, at: "00:00" }, "UTC", at("2027-01-02T00:00Z")), at("2027-02-01T00:00Z"));
});

test("a run keeps its time of day when the clock changes, and runs once", () => {
	const every = (time: string) => ({ days: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as ("sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat")[], at: time });
	// New York set its clocks forward on 8 March 2026, from 02:00 to 03:00, and back on 1 November, from 02:00 to 01:00.
	assert.deepEqual(iso(occurrences(every("09:00"), NEW_YORK, at("2026-03-07T05:00Z"), at("2026-03-10T04:00Z"))), ["2026-03-07T14:00Z", "2026-03-08T13:00Z", "2026-03-09T13:00Z"]);
	// 02:30 does not exist on the 8th, so that run is at 03:30.
	assert.deepEqual(iso(occurrences(every("02:30"), NEW_YORK, at("2026-03-07T05:00Z"), at("2026-03-10T04:00Z"))), ["2026-03-07T07:30Z", "2026-03-08T07:30Z", "2026-03-09T06:30Z"]);
	// 01:30 happens twice on 1 November. The run is the first one.
	assert.deepEqual(iso(occurrences(every("01:30"), NEW_YORK, at("2026-10-31T04:00Z"), at("2026-11-03T05:00Z"))), ["2026-10-31T05:30Z", "2026-11-01T05:30Z", "2026-11-02T06:30Z"]);
	// An hourly schedule runs 23 times on the short day and 24 times on the long one.
	const hourly = parseRepeat({ hours: 1, at: "00:15" })!;
	assert.equal(occurrences(hourly, NEW_YORK, at("2026-03-08T05:00Z"), at("2026-03-09T04:00Z")).length, 23);
	assert.equal(occurrences(hourly, NEW_YORK, at("2026-11-01T04:00Z"), at("2026-11-02T05:00Z")).length, 24);
});

test("every few hours runs at the same hours each day", () => {
	const repeat = parseRepeat({ hours: 6, at: "09:00" });
	assert.deepEqual(repeat, { hours: 6, at: "03:00" });
	assert.deepEqual(iso(occurrences(repeat!, CORDOBA, at("2026-12-15T03:00Z"), at("2026-12-16T03:00Z"))), ["2026-12-15T06:00Z", "2026-12-15T12:00Z", "2026-12-15T18:00Z", "2026-12-16T00:00Z"]);
});

test("a day a month lacks becomes that month's last day", () => {
	assert.deepEqual(iso(occurrences({ monthDay: 31, at: "08:00" }, "UTC", at("2027-01-01T00:00Z"), at("2027-05-01T00:00Z"))), ["2027-01-31T08:00Z", "2027-02-28T08:00Z", "2027-03-31T08:00Z", "2027-04-30T08:00Z"]);
	assert.deepEqual(iso(occurrences({ monthDay: 30, at: "08:00" }, "UTC", at("2028-02-01T00:00Z"), at("2028-03-01T00:00Z"))), ["2028-02-29T08:00Z"]);
});

test("a recurrence reads back as a short phrase", () => {
	const phrase = (input: unknown) => describe(parseRepeat(input)!);
	assert.equal(phrase({ days: ["sat", "mon", "sun", "tue", "wed", "thu", "fri"], at: "09:00" }), "every day · 09:00");
	assert.equal(phrase({ days: ["fri", "mon", "tue", "wed", "thu"], at: "09:00" }), "weekdays · 09:00");
	assert.equal(phrase({ days: ["sat", "sun"], at: "10:30" }), "weekends · 10:30");
	assert.equal(phrase({ days: ["thu"], at: "07:05" }), "every Thursday · 07:05");
	assert.equal(phrase({ days: ["fri", "mon", "wed"], at: "09:00" }), "Mon, Wed, Fri · 09:00");
	assert.equal(phrase({ hours: 1, at: "13:30" }), "every hour at :30");
	assert.equal(phrase({ hours: 8, at: "17:00" }), "every 8 hours from 01:00");
	assert.equal(phrase({ monthDay: 1, at: "09:00" }), "monthly on the 1st · 09:00");
	assert.equal(phrase({ monthDay: 22, at: "09:00" }), "monthly on the 22nd · 09:00");
	assert.equal(phrase({ monthDay: 13, at: "09:00" }), "monthly on the 13th · 09:00");
	assert.equal(localLabel(at("2026-12-15T12:00Z"), CORDOBA), "Tue 15 Dec 2026, 09:00");
});

test("only the three shapes are recurrences, so none runs more than once an hour", () => {
	for (const bad of [
		null,
		"0 9 * * *",
		{ at: "09:00" },
		{ cron: "*/5 * * * *", at: "09:00" },
		{ days: [], at: "09:00" },
		{ days: ["monday"], at: "09:00" },
		{ days: ["mon"], at: "9:00" },
		{ days: ["mon"], at: "24:00" },
		{ days: ["mon"], hours: 6, at: "09:00" },
		{ hours: 5, at: "09:00" },
		{ hours: 0.5, at: "09:00" },
		{ monthDay: 0, at: "09:00" },
		{ monthDay: 32, at: "09:00" },
		{ monthDay: 1.5, at: "09:00" },
	]) {
		assert.equal(parseRepeat(bad), undefined, JSON.stringify(bad));
	}
});

test("a schedule needs a name, a prompt, a recurrence, and a real timezone", () => {
	const good = { name: "  Close   stale issues ", prompt: " Close issues older than two months. ", repeat: { days: ["mon"], at: "09:00" }, timezone: CORDOBA };
	assert.deepEqual(parseSchedule(good), {
		projectId: null, name: "Close stale issues", prompt: "Close issues older than two months.", repeat: { days: ["mon"], at: "09:00" }, timezone: CORDOBA, model: "opus", effort: "high", on: true,
	});
	for (const bad of [
		null,
		[],
		{ ...good, name: "" },
		{ ...good, name: "a".repeat(65) },
		{ ...good, prompt: "  " },
		{ ...good, prompt: "a".repeat(20_001) },
		{ ...good, repeat: "daily" },
		{ ...good, timezone: "Mars/Olympus" },
		{ ...good, timezone: undefined },
		{ ...good, projectId: 7 },
		{ ...good, model: "gpt" },
		{ ...good, effort: "extreme" },
		{ ...good, on: "yes" },
	]) {
		assert.ok("error" in parseSchedule(bad), JSON.stringify(bad));
	}
});

test("a specific date has one local occurrence, even beyond the recurring search window", () => {
	const repeat = { date: "2028-02-29", at: "08:30" };
	const due = at("2028-02-28T23:30Z");
	assert.deepEqual(parseRepeat(repeat), repeat);
	assert.equal(describe(repeat), "once on 29 Feb 2028 · 08:30");
	assert.equal(nextAfter(repeat, "Asia/Tokyo", at("2026-01-01T00:00Z")), due);
	assert.equal(nextAfter(repeat, "Asia/Tokyo", due), null);
	assert.deepEqual(occurrences(repeat, "Asia/Tokyo", due - 1, due), []);
	assert.deepEqual(occurrences(repeat, "Asia/Tokyo", due, due + 1), [due]);
	assert.deepEqual(occurrences(repeat, "Asia/Tokyo", due + 1, at("2033-01-01T00:00Z")), []);
});

test("a one-time run follows the same daylight saving rules as a repeating run", () => {
	const from = at("2026-01-01T00:00Z");
	assert.equal(nextAfter({ date: "2026-03-08", at: "02:30" }, NEW_YORK, from), at("2026-03-08T07:30Z"));
	const fall = { date: "2026-11-01", at: "01:30" };
	assert.deepEqual(occurrences(fall, NEW_YORK, from, at("2026-12-01T00:00Z")), [at("2026-11-01T05:30Z")]);
});

test("a one-time run needs a real, unambiguous date and a future time", t => {
	for (const date of [null, 20260101, "2027-02-29", "2027-01-32", "2027-13-01", "2027-2-01", "2027-01-01Z"]) {
		assert.equal(parseRepeat({ date, at: "09:00" }), undefined);
	}
	const repeat = { date: "2027-01-01", at: "09:00" };
	for (const other of [{ days: ["fri"] }, { monthDay: 1 }, { hours: 6 }]) {
		assert.equal(parseRepeat({ ...repeat, ...other }), undefined);
	}
	t.mock.method(Date, "now", () => at("2027-01-01T12:00Z"));
	const input = { name: "Review", prompt: "Review changes.", repeat, timezone: CORDOBA };
	assert.ok("error" in parseSchedule(input));
	assert.ok(!("error" in parseSchedule({ ...input, timezone: NEW_YORK })));
});
