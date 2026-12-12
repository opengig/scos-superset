import { describe, expect, it } from "vitest";
import { catalogAnswer, type Table } from "../src/adapter/catalog";

const tables = new Map<string, Table>([
	[
		"orders",
		{
			name: "orders",
			pk: "id",
			cols: [
				{ name: "id", pg: "bigint" },
				{ name: "placed", pg: "timestamp" },
			],
		},
	],
]);
const ask = (sql: string) => catalogAnswer(sql, [], { tables, database: "heizen" });

describe("what SQLAlchemy asks a Postgres when Superset connects", () => {
	it("answers the driver's start-up questions", () => {
		expect(ask("select pg_catalog.version()").rows[0]?.[0]).toMatch(/^PostgreSQL 16/);
		expect(ask("select current_schema()").rows).toEqual([["public"]]);
		expect(ask("show standard_conforming_strings").rows).toEqual([["on"]]);
		expect(ask("SELECT pg_backend_pid()").rows).toEqual([[1]]);
		expect(ask("SELECT t.oid, typarray FROM pg_type t JOIN pg_namespace ns ON typnamespace = ns.oid WHERE typname = 'hstore'").rows).toEqual([]);
	});

	it("lists the schema and the organization's tables, and no views", () => {
		expect(ask("SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' ORDER BY nspname").rows).toEqual([["public"]]);
		const join = "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'";
		expect(ask(`SELECT c.relname ${join} AND c.relkind in ('r', 'p')`).rows).toEqual([["orders"]]);
		expect(ask(`SELECT c.relname ${join} AND c.relkind IN ('v', 'm')`).rows).toEqual([]);
	});

	it("finds one table by name", () => {
		const has = (name: string) =>
			ask(`select relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and relname='${name}'`).rows;
		expect(has("orders")).toEqual([["orders"]]);
		expect(has("missing")).toEqual([]);
	});

	it("describes a table's columns by the oid it was given", () => {
		const oid = ask("SELECT c.oid FROM pg_catalog.pg_class c LEFT JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'orders'").rows[0]?.[0];
		expect(typeof oid).toBe("number");
		const columns = ask(`SELECT a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod) FROM pg_catalog.pg_attribute a WHERE a.attrelid = ${oid} AND a.attnum > 0`).rows;
		expect(columns.map((c) => [c[0], c[1]])).toEqual([
			["id", "bigint"],
			["placed", "timestamp without time zone"],
		]);
		expect(columns.every((c) => c[7] === null)).toBe(true);
	});

	it("names the primary key, and says nothing of constraints or indexes", () => {
		const oid = ask("SELECT c.oid FROM pg_catalog.pg_class c WHERE c.relname = 'orders'").rows[0]?.[0];
		expect(ask(`SELECT a.attname FROM pg_attribute a JOIN pg_index ix ON a.attrelid = ix.indrelid WHERE ix.indrelid = ${oid} AND ix.indisprimary`).rows).toEqual([["id", "orders_pkey"]]);
		expect(ask(`SELECT conname FROM pg_catalog.pg_constraint WHERE conrelid = ${oid} AND contype = 'f'`).rows).toEqual([]);
		expect(ask("SELECT i.relname FROM pg_catalog.pg_index ix JOIN pg_class i ON i.oid = ix.indexrelid").rows).toEqual([]);
	});
});
