type Minutes = { wall?: string; unit?: string };

function minutes(value: unknown) {
	// Protobuf JSON represents int64 as strings and can omit zero fields.
	if (value === undefined) return 0;
	if (typeof value !== "string" || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
		throw new Error("Namespace returned invalid minutes.");
	}
	return Number(value);
}

export async function readNamespaceUsage(token: string, now = new Date()) {
	// GetUsage accepts inclusive calendar dates within a single month.
	const month = { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 };
	const response = await fetch("https://us.compute.namespaceapis.com/namespace.cloud.compute.v1beta.UsageService/GetUsage", {
		method: "POST", redirect: "manual", signal: AbortSignal.timeout(8000),
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "connect-protocol-version": "1" },
		body: JSON.stringify({
			periodStart: { ...month, day: 1 },
			periodEnd: { ...month, day: now.getUTCDate() },
			matchPlatform: { op: "IS_ANY_OF", values: ["macos/arm64"] },
		}),
	});
	if (!response.ok) throw new Error(`Namespace usage request failed (HTTP ${response.status}).`);
	const report = await response.json() as { total?: { instanceMinutes?: Minutes } };
	const totals = report.total?.instanceMinutes;
	if (!totals || typeof totals !== "object" || Array.isArray(totals)) throw new Error("Namespace has no Mac usage report.");
	const end = now.toISOString().slice(0, 10);
	return {
		start: end.slice(0, 8) + "01", end, checkedAt: Date.now(),
		wallMinutes: minutes(totals.wall), unitMinutes: minutes(totals.unit),
	};
}
