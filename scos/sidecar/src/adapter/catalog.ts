export const OID = {
	bool: 16,
	char: 18,
	int8: 20,
	int2: 21,
	int4: 23,
	text: 25,
	oid: 26,
	float4: 700,
	float8: 701,
	date: 1082,
	timestamp: 1114,
	timestamptz: 1184,
};

export const PG_NAMES: Record<
	string,
	{ udt: string; oid: number; len: number }
> = {
	boolean: { udt: "bool", oid: OID.bool, len: 1 },
	smallint: { udt: "int2", oid: OID.int2, len: 2 },
	integer: { udt: "int4", oid: OID.int4, len: 4 },
	bigint: { udt: "int8", oid: OID.int8, len: 8 },
	real: { udt: "float4", oid: OID.float4, len: 4 },
	"double precision": { udt: "float8", oid: OID.float8, len: 8 },
	text: { udt: "text", oid: OID.text, len: -1 },
	date: { udt: "date", oid: OID.date, len: 4 },
	timestamp: { udt: "timestamp", oid: OID.timestamp, len: 8 },
	timestamptz: { udt: "timestamptz", oid: OID.timestamptz, len: 8 },
};

const SCHEMA = "public";
const TABLE_OID = 16384;
const FORMAT_TYPE: Record<string, string> = {
	boolean: "boolean",
	smallint: "smallint",
	integer: "integer",
	bigint: "bigint",
	real: "real",
	"double precision": "double precision",
	text: "text",
	date: "date",
	timestamp: "timestamp without time zone",
	timestamptz: "timestamp with time zone",
};

export interface Column {
	name: string;
	oid: number;
}
export interface Table {
	name: string;
	pk: string | null;
	cols: { name: string; pg: string }[];
}
export interface CatalogContext {
	tables: Map<string, Table>;
	database: string;
}
export interface Answer {
	columns: Column[];
	rows: unknown[][];
	tag: string;
	noData?: boolean;
	empty?: boolean;
	tx?: "T" | "I";
	handler?: string;
}
interface Handler {
	name: string;
	match: (sql: string) => boolean;
	run: (sql: string, params: unknown[], ctx: CatalogContext) => Answer;
}

const col = (name: string, oid: number): Column => ({ name, oid });
const result = (
	columns: Column[],
	rows: unknown[][] = [],
	tag = "SELECT",
): Answer => ({ columns, rows, tag });
const command = (tag: string): Answer => ({
	columns: [],
	rows: [],
	tag,
	noData: true,
});

const likeToRegex = (pattern: unknown) =>
	new RegExp(
		`^${String(pattern)
			.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
			.replace(/%/g, ".*")
			.replace(/_/g, ".")}$`,
	);

const typeOf = (c: { pg: string }) => PG_NAMES[c.pg] ?? PG_NAMES.text;

function tablesOf(ctx: CatalogContext) {
	return [...ctx.tables.entries()]
		.map(([key, t]) => ({ key, ...t }))
		.sort((a, b) => a.name.localeCompare(b.name));
}

const HANDLERS: Handler[] = [
	{
		name: "empty",
		match: (s: string) => s === "",
		run: () => ({ columns: [], rows: [], tag: "", empty: true }),
	},
	{
		name: "set",
		match: (s: string) => /^set\b/i.test(s),
		run: () => command("SET"),
	},
	{
		name: "begin",
		match: (s: string) => /^(begin|start transaction)\b/i.test(s),
		run: () => ({ ...command("BEGIN"), tx: "T" as const }),
	},
	{
		name: "commit",
		match: (s: string) => /^(commit|end)\b/i.test(s),
		run: () => ({ ...command("COMMIT"), tx: "I" as const }),
	},
	{
		name: "rollback",
		match: (s: string) => /^rollback\b/i.test(s),
		run: () => ({ ...command("ROLLBACK"), tx: "I" as const }),
	},
	{
		name: "show isolation",
		match: (s: string) => /^show\s+transaction\s+isolation\s+level\b/i.test(s),
		run: () =>
			result([col("transaction_isolation", OID.text)], [["read committed"]]),
	},
	{
		name: "show timezone",
		match: (s: string) => /^show\s+timezone\b/i.test(s),
		run: () => result([col("TimeZone", OID.text)], [["UTC"]]),
	},
	{
		name: "current_catalog",
		match: (s: string) => /^select\s+current_catalog\b/i.test(s),
		run: (_s: string, _p: unknown[], ctx: CatalogContext) =>
			result([col("current_catalog", OID.text)], [[ctx.database]]),
	},
	{
		name: "select literal",
		match: (s: string) => /^select\s+\d+\s*;?$/i.test(s),
		run: (s: string) =>
			result(
				[col("?column?", OID.int4)],
				[[Number((s.match(/\d+/) as RegExpMatchArray)[0])]],
			),
	},
	{
		name: "jdbc schemas",
		match: (s: string) =>
			/\bTABLE_SCHEM\b/.test(s) &&
			/pg_namespace/.test(s) &&
			/current_schemas/.test(s),
		run: (_s: string, _p: unknown[], ctx: CatalogContext) =>
			result(
				[col("TABLE_SCHEM", OID.text), col("TABLE_CATALOG", OID.text)],
				[[SCHEMA, ctx.database]],
			),
	},
	{
		name: "table privileges",
		match: (s: string) => /with\s+table_privileges\s+as/i.test(s),
		run: (_s: string, _p: unknown[], ctx: CatalogContext) =>
			result(
				[
					col("role", OID.text),
					col("schema", OID.text),
					col("table", OID.text),
					col("update", OID.bool),
					col("select", OID.bool),
					col("insert", OID.bool),
					col("delete", OID.bool),
				],
				tablesOf(ctx).map((t) => [
					null,
					SCHEMA,
					t.name,
					false,
					true,
					false,
					false,
				]),
			),
	},
	{
		name: "tables",
		match: (s: string) => /"estimated_row_count"/.test(s) && /pg_class/.test(s),
		run: (_s: string, _p: unknown[], ctx: CatalogContext) =>
			result(
				[
					col("schema", OID.text),
					col("name", OID.text),
					col("type", OID.text),
					col("description", OID.text),
					col("estimated_row_count", OID.int8),
				],
				tablesOf(ctx).map((t) => [SCHEMA, t.name, "TABLE", null, null]),
			),
	},
	{
		name: "columns",
		match: (s: string) =>
			/"database-position"/.test(s) && /information_schema/.test(s),
		run: (_s: string, _p: unknown[], ctx: CatalogContext) => {
			const columns = [
				col("name", OID.text),
				col("database-type", OID.text),
				col("database-position", OID.int4),
				col("table-schema", OID.text),
				col("table-name", OID.text),
				col("pk?", OID.bool),
				col("field-comment", OID.text),
				col("database-required", OID.bool),
				col("database-default", OID.text),
				col("database-is-auto-increment", OID.bool),
				col("database-is-generated", OID.bool),
				col("database-is-nullable", OID.bool),
			];
			const rows = tablesOf(ctx).flatMap((t) =>
				t.cols.map((c, i) => [
					c.name,
					typeOf(c).udt,
					i,
					SCHEMA,
					t.name,
					t.pk === c.name,
					null,
					t.pk === c.name,
					null,
					false,
					false,
					t.pk !== c.name,
				]),
			);
			return result(columns, rows);
		},
	},
	{
		name: "jdbc columns",
		match: (s: string) =>
			/AS attnotnull/.test(s) &&
			/pg_attribute/.test(s) &&
			/row_number\(\)/i.test(s),
		run: (_s: string, params: unknown[], ctx: CatalogContext) => {
			const schemaOk = likeToRegex(params[0] ?? "%");
			const tableOk = likeToRegex(params[1] ?? "%");
			const columns = [
				col("current_database", OID.text),
				col("nspname", OID.text),
				col("relname", OID.text),
				col("attname", OID.text),
				col("atttypid", OID.oid),
				col("attnotnull", OID.bool),
				col("atttypmod", OID.int4),
				col("attlen", OID.int2),
				col("typtypmod", OID.int4),
				col("attnum", OID.int8),
				col("attidentity", OID.text),
				col("attgenerated", OID.text),
				col("adsrc", OID.text),
				col("description", OID.text),
				col("typbasetype", OID.oid),
				col("typtype", OID.text),
			];
			const rows = schemaOk.test(SCHEMA)
				? tablesOf(ctx)
						.filter((t) => tableOk.test(t.name))
						.flatMap((t) =>
							t.cols.map((c, i) => {
								const ty = typeOf(c);
								return [
									ctx.database,
									SCHEMA,
									t.name,
									c.name,
									ty.oid,
									t.pk === c.name,
									-1,
									ty.len,
									-1,
									i + 1,
									null,
									null,
									null,
									null,
									0,
									"b",
								];
							}),
						)
				: [];
			return result(columns, rows);
		},
	},
	{
		name: "jdbc primary keys",
		match: (s: string) => /\bPK_NAME\b/.test(s) && /_pg_expandarray/.test(s),
		run: (_s: string, params: unknown[], ctx: CatalogContext) => {
			const columns = [
				col("TABLE_CAT", OID.text),
				col("TABLE_SCHEM", OID.text),
				col("TABLE_NAME", OID.text),
				col("COLUMN_NAME", OID.text),
				col("KEY_SEQ", OID.int4),
				col("PK_NAME", OID.text),
			];
			const [schema, table] = params;
			const rows =
				schema === SCHEMA
					? tablesOf(ctx)
							.filter((t) => t.name === table && t.pk)
							.map((t) => [
								ctx.database,
								SCHEMA,
								t.name,
								t.pk,
								1,
								`${t.name}_pkey`,
							])
					: [];
			return result(columns, rows);
		},
	},
	{
		name: "foreign keys",
		match: (s: string) => /"fk-table-schema"/.test(s),
		run: () =>
			result(
				[
					"fk-table-schema",
					"fk-table-name",
					"fk-column-name",
					"pk-table-schema",
					"pk-table-name",
					"pk-column-name",
				].map((n) => col(n, OID.text)),
			),
	},
	{
		name: "backend pid",
		match: (s: string) => /^select\s+pg_backend_pid\(\)/i.test(s),
		run: () => result([col("pg_backend_pid", OID.int4)], [[1]]),
	},
	{
		name: "hstore oid",
		match: (s: string) => /\btypname\s*=\s*'(hstore|citext)'/i.test(s),
		run: () => result([col("oid", OID.oid), col("typarray", OID.oid)]),
	},
	{
		name: "version",
		match: (s: string) => /^select\s+(pg_catalog\.)?version\(\)/i.test(s),
		run: () =>
			result(
				[col("version", OID.text)],
				[["PostgreSQL 16.4 on x86_64-pc-linux-gnu, compiled by gcc, 64-bit"]],
			),
	},
	{
		name: "current schema",
		match: (s: string) => /^select\s+current_schema\(\)/i.test(s),
		run: () => result([col("current_schema", OID.text)], [[SCHEMA]]),
	},
	{
		name: "show setting",
		match: (s: string) =>
			/^show\s+(standard_conforming_strings|server_version|server_version_num|default_transaction_isolation)\b/i.test(
				s,
			),
		run: (s: string) => {
			const name = (/^show\s+(\w+)/i.exec(s) as RegExpExecArray)[1] as string;
			const values: Record<string, string> = {
				standard_conforming_strings: "on",
				server_version: "16.4",
				server_version_num: "160004",
				default_transaction_isolation: "read committed",
			};
			return result([col(name, OID.text)], [[values[name.toLowerCase()]]]);
		},
	},
	{
		name: "schema names",
		match: (s: string) =>
			/^select\s+nspname\s+from\s+pg_(catalog\.)?pg_namespace/i.test(s) ||
			/^select\s+nspname\s+from\s+pg_namespace/i.test(s),
		run: () => result([col("nspname", OID.text)], [[SCHEMA]]),
	},
	{
		name: "relation names",
		match: (s: string) =>
			/^select\s+(c\.)?relname\b/i.test(s) && /pg_class/i.test(s),
		run: (s: string, _p: unknown[], ctx: CatalogContext) => {
			const relations = tablesOf(ctx);
			const named = /\brelname\s*=\s*'((?:[^']|'')*)'/i.exec(s)?.[1];
			const kinds = /relkind\s*(?:=|in)\s*\(?([^)]*)/i.exec(s)?.[1] ?? "";
			const wantsTables = kinds === "" || /'[rpf]'/i.test(kinds);
			const rows = wantsTables
				? relations
						.filter((t) =>
							named ? t.name.toLowerCase() === named.toLowerCase() : true,
						)
						.map((t) => [t.name])
				: [];
			return result([col("relname", OID.text)], rows);
		},
	},
	{
		name: "table oid",
		match: (s: string) =>
			/^select\s+c\.oid\b/i.test(s) && /pg_(catalog\.)?pg_class/i.test(s),
		run: (s: string, _p: unknown[], ctx: CatalogContext) => {
			const named = /\brelname\s*=\s*'((?:[^']|'')*)'/i.exec(s)?.[1];
			const all = tablesOf(ctx);
			const at = all.findIndex(
				(t) => t.name.toLowerCase() === named?.toLowerCase(),
			);
			return result(
				[col("oid", OID.oid)],
				at < 0 ? [] : [[TABLE_OID + at]],
			);
		},
	},
	{
		name: "attributes",
		match: (s: string) =>
			/\ba\.attname\b/i.test(s) && /format_type/i.test(s),
		run: (s: string, _p: unknown[], ctx: CatalogContext) => {
			const oid = Number(/attrelid\s*=\s*(\d+)/i.exec(s)?.[1]);
			const table = tablesOf(ctx)[oid - TABLE_OID];
			const columns = [
				"attname",
				"format_type",
				"default",
				"not_null",
				"table_oid",
				"comment",
				"generated",
				"identity",
			];
			return result(
				columns.map((n, i) =>
					col(n, i === 3 ? OID.bool : i === 4 ? OID.oid : OID.text),
				),
				(table?.cols ?? []).map((c) => [
					c.name,
					FORMAT_TYPE[c.pg] ?? "text",
					null,
					false,
					oid,
					null,
					"",
					null,
				]),
			);
		},
	},
	{
		name: "primary key columns",
		match: (s: string) =>
			/indisprimary/i.test(s) || /contype\s*=\s*'p'/i.test(s),
		run: (s: string, _p: unknown[], ctx: CatalogContext) => {
			const oid = Number(/(?:indrelid|conrelid|attrelid)\s*=\s*(\d+)/i.exec(s)?.[1]);
			const table = tablesOf(ctx)[oid - TABLE_OID];
			const named = /conname/i.test(s) && !/attname/i.test(s);
			if (!table?.pk) return result([col("attname", OID.text)]);
			return named
				? result([col("conname", OID.text)], [[`${table.name}_pkey`]])
				: result(
						[col("attname", OID.text), col("conname", OID.text)],
						[[table.pk, `${table.name}_pkey`]],
					);
		},
	},
	{
		name: "no constraints, indexes, comments or domains",
		match: (s: string) =>
			/pg_(catalog\.)?(pg_constraint|pg_index|pg_description|pg_enum|pg_attrdef|pg_inherits|pg_depend)|\btyptype\s*=\s*'[de]'/i.test(
				s,
			),
		run: () => result([col("name", OID.text)]),
	},
	{
		name: "enum types",
		match: (s: string) => /enumtypid/.test(s),
		run: () => result([col("nspname", OID.text), col("typname", OID.text)]),
	},
];

export function catalogAnswer(
	sql: string,
	params: unknown[] | undefined,
	ctx: CatalogContext,
): Answer {
	const text = sql
		.replace(/^\s*--[^\n]*\n/gm, "")
		.trim()
		.replace(/;$/, "")
		.trim();
	const handler = HANDLERS.find((h) => h.match(text));
	if (!handler) {
		throw new Error(`Unsupported catalog query: ${text.slice(0, 300)}`);
	}
	return { handler: handler.name, ...handler.run(text, params ?? [], ctx) };
}

export const isCatalogStatement = (sql: string) =>
	/pg_catalog|information_schema|\bpg_[a-z_]+|current_(schema|database|user|catalog)|set_config|^\s*(set|show|reset|begin|start|commit|rollback|discard|deallocate|close|listen|unlisten|end)\b/i.test(
		sql,
	) || /^\s*$/.test(sql);
