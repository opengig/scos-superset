import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.fn(async (note: { recipients: string[] }) => ({
	sent: note.recipients.length,
}));
vi.mock("../src/platform", () => ({
	backend: { forInstallation: () => ({ notifications: { send } }) },
}));
vi.mock("../src/state", () => {
	const keys: Record<string, string> = {
		"u-acme": "acme:sub-1",
		"u-acme2": "acme:sub-2",
		"u-quiet": "acme:sub-3",
		"u-other": "other:sub-9",
	};
	const mail: Record<string, string> = {
		"acme:sub-1": "a@acme.test",
		"acme:sub-2": "b@acme.test",
		"other:sub-9": "x@other.test",
	};
	return {
		users: { keyOf: (name: string) => keys[name] },
		emails: { get: (key: string) => mail[key] },
		orgs: {
			get: (slug: string) =>
				slug === "acme" || slug === "other"
					? { ready: true, installationId: `inst_${slug}` }
					: undefined,
		},
	};
});

import { derive } from "../src/config";
import { alertNotify, verified } from "../src/reports";

const NOW = 1_800_000_000_000;
const sign = (raw: string, at = NOW / 1000, secret = derive("report-notify")) =>
	`t=${at},v1=${createHmac("sha256", secret).update(`${at}.${raw}`).digest("hex")}`;
const note = (extra: Record<string, unknown> = {}) =>
	JSON.stringify({
		v: 1,
		event: "alert",
		report_schedule_id: 7,
		execution_id: "run-1",
		name: "Late orders: Overview",
		kind: "Alert",
		description: "Orders past due",
		url: "http://localhost:8088/superset/dashboard/7/?native_filters=x",
		owners: ["u-acme"],
		error: null,
		...extra,
	});

beforeEach(() => {
	send.mockClear();
});

describe("verified", () => {
	it("accepts what Superset signed", () => {
		const raw = note();
		expect(verified(raw, sign(raw), NOW)).toBe(true);
	});

	it("refuses a body changed after signing, another key, a stale time and no header", () => {
		const raw = note();
		expect(verified(note({ name: "x" }), sign(raw), NOW)).toBe(false);
		expect(verified(raw, sign(raw, NOW / 1000, "other"), NOW)).toBe(false);
		expect(verified(raw, sign(raw, NOW / 1000 - 600), NOW)).toBe(false);
		expect(verified(raw, undefined, NOW)).toBe(false);
		expect(verified(raw, "t=abc,v1=zz", NOW)).toBe(false);
	});
});

describe("alertNotify", () => {
	it("tells the alert's owner, with the alert's name and link and no rows", async () => {
		const raw = note();
		const reply = await alertNotify(raw, sign(raw), NOW);
		expect(reply).toEqual({ status: 200, body: { sent: 1 } });
		expect(send).toHaveBeenCalledWith({
			recipients: ["a@acme.test"],
			title: "Alert: Late orders: Overview",
			body: "Orders past due",
			path: "/superset/dashboard/7/?native_filters=x",
		});
	});

	it("tells every owner once, and only those of the first owner's organization", async () => {
		const raw = note({ owners: ["u-acme", "u-acme2", "u-acme", "u-other"] });
		await alertNotify(raw, sign(raw), NOW);
		expect(send.mock.calls[0]?.[0].recipients).toEqual(["a@acme.test", "b@acme.test"]);
	});

	it("carries a failure's own message, titled as the failure", async () => {
		const raw = note({
			event: "error",
			name: "Error occurred for Alert: Late orders",
			error: "An error occurred when running alert query",
		});
		await alertNotify(raw, sign(raw), NOW);
		expect(send.mock.calls[0]?.[0]).toMatchObject({
			title: "Error occurred for Alert: Late orders",
			body: "An error occurred when running alert query",
		});
	});

	it("never passes a failure's text on for an alert that fired", async () => {
		const raw = note({ error: "a value 42", description: "" });
		await alertNotify(raw, sign(raw), NOW);
		expect(send.mock.calls[0]?.[0].body).toBeUndefined();
	});

	it("titles a report as one", async () => {
		const raw = note({ event: "report", kind: "Report" });
		await alertNotify(raw, sign(raw), NOW);
		expect(send.mock.calls[0]?.[0].title).toBe("Report: Late orders: Overview");
	});

	it("refuses an unsigned notification", async () => {
		expect((await alertNotify(note(), undefined, NOW)).status).toBe(401);
		expect(send).not.toHaveBeenCalled();
	});

	it("refuses a version it does not know", async () => {
		const raw = note({ v: 2 });
		expect((await alertNotify(raw, sign(raw), NOW)).status).toBe(400);
	});

	it("refuses an owner that belongs to no organization", async () => {
		const raw = note({ owners: ["u-nobody"] });
		expect((await alertNotify(raw, sign(raw), NOW)).status).toBe(403);
		expect(send).not.toHaveBeenCalled();
	});

	it("says so when no owner has an address on record yet", async () => {
		const raw = note({ owners: ["u-quiet"] });
		expect((await alertNotify(raw, sign(raw), NOW)).status).toBe(409);
		expect(send).not.toHaveBeenCalled();
	});

	it("limits one owner to sixty an hour", async () => {
		const raw = note();
		let last = 0;
		for (let i = 0; i < 61; i++)
			last = (await alertNotify(raw, sign(raw), NOW + 1)).status;
		expect(last).toBe(429);
	});

	it("keeps only a path from the link", async () => {
		const raw = note({ url: "https://evil.example/steal", owners: ["u-acme2"] });
		const later = NOW + 7_200_000 * 2;
		await alertNotify(raw, sign(raw, later / 1000), later);
		expect(send.mock.calls[0]?.[0].path).toBe("/steal");
	});
});
