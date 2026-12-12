import { createHmac, timingSafeEqual } from "node:crypto";
import type { Table } from "./adapter/catalog";
import type { Engine, Tenant } from "./adapter/server";
import { pgTypeOf } from "./adapter/wire";
import { derive } from "./config";
import { personOfUsername } from "./people";
import { backend } from "./platform";
import { orgs } from "./state";

const RESULT_MS = 60_000;
const TABLES_MS = 30_000;

/** Superset's `SQL_QUERY_MUTATOR` writes this first; its formatter keeps it as a block comment. */
const COMMENT = /^\s*\/\*\s*heizen user=(u-[0-9a-f]{32}) sig=([0-9a-f]{32})\s*\*\//;

const results = new Map<string, { at: number; value: SqlRows }>();
const tableCache = new Map<
	string,
	{ at: number; tables: Map<string, Table> }
>();

interface SqlRows {
	columns: string[];
	rows: unknown[][];
}

export const adapterPassword = (slug: string) => derive(`adapter:${slug}`);

const signature = (username: string) =>
	createHmac("sha256", derive("adapter-sign")).update(username).digest("hex").slice(0, 32);

/** The username a query's leading comment names, only when Superset signed it. */
export function signedUser(sql: string): string | null {
	const found = COMMENT.exec(sql);
	if (!found) return null;
	const [, username, given] = found as unknown as [string, string, string];
	const expected = Buffer.from(signature(username));
	const actual = Buffer.from(given);
	return actual.length === expected.length && timingSafeEqual(actual, expected)
		? username
		: null;
}

export const engine: Engine = {
	check(tenant, sql) {
		const username = signedUser(sql);
		if (username && !personOfUsername(tenant.slug, username)) {
			throw new Error(
				"This query is not from a signed-in member of this organization.",
			);
		}
	},

	authenticate(user, password) {
		const org = orgs.get(user);
		if (!org || password !== adapterPassword(user)) return null;
		return { slug: user, installationId: org.installationId };
	},

	async tables(tenant: Tenant) {
		const hit = tableCache.get(tenant.slug);
		if (hit && Date.now() - hit.at < TABLES_MS) return hit.tables;
		const types = await backend
			.forInstallation(tenant.installationId)
			.objectTypes.list();
		const tables = new Map<string, Table>();
		for (const type of types) {
			const cols = type.properties.map((p) => ({
				name: p.api_name,
				pg: pgTypeOf(p.type),
			}));
			const pk =
				type.primary_key && cols.some((c) => c.name === type.primary_key)
					? type.primary_key
					: null;
			tables.set(type.api_name.toLowerCase(), {
				name: type.api_name,
				pk,
				cols,
			});
		}
		tableCache.set(tenant.slug, { at: Date.now(), tables });
		return tables;
	},

	async sql(tenant: Tenant, sql: string) {
		const username = signedUser(sql);
		if (!username) {
			throw new Error(
				"This query names no signed Superset user, so it cannot run as anyone.",
			);
		}
		const person = personOfUsername(tenant.slug, username);
		if (!person) {
			throw new Error(
				"Your session has ended. Open Superset from Heizen again.",
			);
		}
		const key = `${tenant.slug}:${person.sub}\0${sql.replace(COMMENT, "").trim()}`;
		const hit = results.get(key);
		if (hit && Date.now() - hit.at < RESULT_MS) return hit.value;
		const body = await person.acting.sql(sql.replace(COMMENT, "").trim());
		if (body.truncated) {
			throw new Error(
				`Result exceeds the platform's ${body.row_limit} row limit. Filter or aggregate it.`,
			);
		}
		const value = { columns: body.columns, rows: body.rows };
		results.set(key, { at: Date.now(), value });
		if (results.size > 500) {
			results.delete(results.keys().next().value as string);
		}
		return value;
	},
};
