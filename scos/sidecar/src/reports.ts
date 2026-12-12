import { createHmac, timingSafeEqual } from "node:crypto";
import { derive } from "./config";
import { backend } from "./platform";
import { emails, orgs, users } from "./state";

const SKEW_MS = 5 * 60_000;
const PER_HOUR = 60;
const TITLE = 120;
const BODY = 1000;
const OWNERS = 20;

const sent = new Map<string, number[]>();

/** `t=<seconds>,v1=<hex>` over `<t>.<body>`, as the platform signs its webhooks. */
export function verified(raw: string, header: string | undefined, now = Date.now()) {
	const parts = Object.fromEntries(
		(header ?? "").split(",").map((part) => part.split("=", 2) as [string, string]),
	);
	const at = Number(parts.t);
	if (!Number.isFinite(at) || Math.abs(now - at * 1000) > SKEW_MS || !parts.v1)
		return false;
	const want = createHmac("sha256", derive("report-notify"))
		.update(`${parts.t}.${raw}`)
		.digest();
	const got = Buffer.from(parts.v1, "hex");
	return got.length === want.length && timingSafeEqual(got, want);
}

const limited = (owner: string, now: number) => {
	const recent = (sent.get(owner) ?? []).filter((at) => now - at < 3_600_000);
	if (recent.length >= PER_HOUR) {
		sent.set(owner, recent);
		return true;
	}
	sent.set(owner, [...recent, now]);
	return false;
};

const pathOf = (link: unknown) => {
	if (typeof link !== "string" || !link) return undefined;
	try {
		const url = new URL(link, "http://superset.invalid");
		const path = `${url.pathname}${url.search}`;
		return path.startsWith("/") ? path.slice(0, 500) : undefined;
	} catch {
		return undefined;
	}
};

export interface Reply {
	status: number;
	body: Record<string, unknown>;
}

const titleOf = (event: string, name: string) =>
	(event === "error" ? name : `${event === "report" ? "Report" : "Alert"}: ${name}`).slice(
		0,
		TITLE,
	);

/**
 * An alert's notice, signed by Superset (`superset/heizen/notifications.py`, payload `v: 1`).
 * The notice names the alert's owners and nothing else: the organization is the one the first
 * owner's Superset user belongs to, which only the signed username decides, and the platform
 * tells the owners of that organization in the console's bell. Never a row: the body is the
 * alert's own description, or the failure's own message.
 */
export async function alertNotify(
	raw: string,
	header: string | undefined,
	now = Date.now(),
): Promise<Reply> {
	if (!verified(raw, header, now))
		return { status: 401, body: { detail: "This notification is not signed." } };
	let note: Record<string, unknown>;
	try {
		note = JSON.parse(raw);
	} catch {
		return { status: 400, body: { detail: "Send JSON." } };
	}
	if (note.v !== 1)
		return { status: 400, body: { detail: "This notification's version is not known." } };
	const owners = (Array.isArray(note.owners) ? note.owners : [])
		.filter((who): who is string => typeof who === "string")
		.slice(0, OWNERS);
	const keys = owners.map((name) => users.keyOf(name)).filter((key): key is string => !!key);
	const slug = keys[0]?.split(":")[0];
	const org = slug ? orgs.get(slug) : undefined;
	if (!slug || !org?.ready)
		return {
			status: 403,
			body: { detail: "This alert's owner is not in an organization." },
		};
	const recipients = [
		...new Set(
			keys
				.filter((key) => key.startsWith(`${slug}:`))
				.map((key) => emails.get(key))
				.filter((email): email is string => !!email),
		),
	];
	if (!recipients.length)
		return {
			status: 409,
			body: { detail: "None of this alert's owners has signed in since alerts were enabled." },
		};
	if (limited(owners[0] as string, now))
		return {
			status: 429,
			body: { detail: "This alert's owner has sent too many notifications this hour." },
		};
	const event = String(note.event ?? "alert");
	const text = event === "error" ? note.error : note.description;
	const result = await backend.forInstallation(org.installationId).notifications.send({
		recipients,
		title: titleOf(event, String(note.name ?? "Alert")),
		body: String(text ?? "").slice(0, BODY) || undefined,
		path: pathOf(note.url),
	});
	return { status: 200, body: { sent: result.sent } };
}
