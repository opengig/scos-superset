import { describe, expect, it } from "vitest";
import {
	catalogAnswer,
	isCatalogStatement,
	type Table,
} from "../src/adapter/catalog";
import { stripQualifiers } from "../src/adapter/server";
import { inferOid, pgTypeOf, substitute } from "../src/adapter/wire";

const tables = new Map<string, Table>([
	[
		"orders",
		{
			name: "orders",
			pk: "id",
			cols: [
				{ name: "id", pg: "bigint" },
				{ name: "placed", pg: "date" },
			],
		},
	],
]);

describe("stripQualifiers", () => {
	it("drops the public schema before a known table", () => {
		expect(
			stripQualifiers(
				'SELECT "public"."orders"."id" FROM "public"."orders"',
				tables,
			),
		).toBe('SELECT "orders"."id" FROM "orders"');
	});

	it("leaves string literals and unknown tables alone", () => {
		expect(
			stripQualifiers("SELECT 'public.orders' FROM public.other", tables),
		).toBe("SELECT 'public.orders' FROM public.other");
	});
});

describe("types", () => {
	it("reads decimals as doubles and unknown types as text", () => {
		expect(pgTypeOf("DECIMAL(18,2)")).toBe("double precision");
		expect(pgTypeOf("STRUCT(a INT)")).toBe("text");
	});

	it("infers a date column from the table's type", () => {
		expect(inferOid("placed", ["2026-01-02"], tables)).toBe(1082);
		expect(inferOid("id", [1, 2], tables)).toBe(20);
		expect(inferOid("flag", [true], tables)).toBe(16);
	});

	it("quotes substituted parameters", () => {
		expect(substitute("select $1, $2", ["o'k", null])).toBe(
			"select 'o''k', NULL",
		);
	});
});

describe("catalog", () => {
	const ctx = { tables, database: "heizen" };

	it("lists the object types as tables", () => {
		const answer = catalogAnswer(
			'select "estimated_row_count" from pg_class',
			[],
			ctx,
		);
		expect(answer.rows).toEqual([["public", "orders", "TABLE", null, null]]);
	});

	it("claims only the statements it has a handler for", () => {
		expect(isCatalogStatement("select current_catalog")).toBe(true);
		expect(isCatalogStatement("select version()")).toBe(false);
	});

	it("refuses a statement it has no handler for", () => {
		expect(() => catalogAnswer("select * from pg_roles", [], ctx)).toThrow(
			/Unsupported catalog query/,
		);
	});
});
