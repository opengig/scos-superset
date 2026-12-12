import { APP_SLUG, config } from "./config";

/** A link that opens inside the console's Superset frame, never Superset's own address. */
export const consoleLink = (org: string, path: string) =>
	`/o/${org}/apps/${APP_SLUG}?path=${encodeURIComponent(path)}`;

const ABSOLUTE = /^https?:\/\/[^/\s]+(\/[^\s]*)$/;

const bases = () =>
	[config.supersetUrl, config.consoleUrl].map((base) => new URL(base).origin);

/** Superset puts absolute addresses in its answers; they become links into the console's frame. */
export function withLinks(value: unknown, org: string): unknown {
	if (typeof value === "string") {
		const path = ABSOLUTE.exec(value)?.[1];
		const origin = path ? new URL(value).origin : "";
		return path && bases().includes(origin) ? consoleLink(org, path) : value;
	}
	if (Array.isArray(value)) return value.map((item) => withLinks(item, org));
	if (value && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value).map(([key, child]) => [key, withLinks(child, org)]),
		);
	}
	return value;
}
