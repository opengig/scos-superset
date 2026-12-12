import { type Answer, type Column, OID, PG_NAMES, type Table } from "./catalog";

export const msg = (type: string, body: Buffer = Buffer.alloc(0)) => {
	const out = Buffer.alloc(5 + body.length);
	out.write(type, 0);
	out.writeInt32BE(4 + body.length, 1);
	body.copy(out, 5);
	return out;
};
export const cstr = (s: string) =>
	Buffer.concat([Buffer.from(String(s), "utf8"), Buffer.from([0])]);
export const i32 = (n: number) => {
	const b = Buffer.alloc(4);
	b.writeInt32BE(n);
	return b;
};
export const i16 = (n: number) => {
	const b = Buffer.alloc(2);
	b.writeInt16BE(n);
	return b;
};

export const errorMsg = (text: string, code = "XX000") =>
	msg(
		"E",
		Buffer.concat([
			Buffer.from("S"),
			cstr("ERROR"),
			Buffer.from("C"),
			cstr(code),
			Buffer.from("M"),
			cstr(text),
			Buffer.from([0]),
		]),
	);

export function readCstr(buf: Buffer, pos: number): [string, number] {
	const end = buf.indexOf(0, pos);
	return [buf.toString("utf8", pos, end), end + 1];
}

export function parseBind(body: Buffer) {
	const [portal, afterPortal] = readCstr(body, 0);
	const [stmt, afterStmt] = readCstr(body, afterPortal);
	let pos = afterStmt;
	const nfmt = body.readInt16BE(pos);
	pos += 2;
	const pfmts: number[] = [];
	for (let i = 0; i < nfmt; i++, pos += 2) pfmts.push(body.readInt16BE(pos));
	const nparams = body.readInt16BE(pos);
	pos += 2;
	const params: (Buffer | null)[] = [];
	for (let i = 0; i < nparams; i++) {
		const len = body.readInt32BE(pos);
		pos += 4;
		if (len < 0) params.push(null);
		else {
			params.push(body.subarray(pos, pos + len));
			pos += len;
		}
	}
	const nres = body.readInt16BE(pos);
	pos += 2;
	const rfmts: number[] = [];
	for (let i = 0; i < nres; i++, pos += 2) rfmts.push(body.readInt16BE(pos));
	return { portal, stmt, pfmts, params, rfmts };
}

export const fmtOf = (formats: number[], i: number) =>
	formats.length === 1 ? (formats[0] as number) : (formats[i] ?? 0);

export function paramString(buf: Buffer | null, fmt: number): string | null {
	if (buf === null) return null;
	if (fmt === 1) {
		if (buf.length === 2) return String(buf.readInt16BE());
		if (buf.length === 4) return String(buf.readInt32BE());
		if (buf.length === 8) return String(buf.readBigInt64BE());
	}
	return buf.toString("utf8");
}

export function substitute(sql: string, values: (string | null)[]) {
	return sql.replace(/\$(\d+)/g, (_, n) => {
		const v = values[Number(n) - 1];
		return v === null || v === undefined
			? "NULL"
			: `'${String(v).replaceAll("'", "''")}'`;
	});
}

const PG_TYPE: Record<string, string> = {
	STRING: "text",
	INTEGER: "bigint",
	LONG: "bigint",
	DOUBLE: "double precision",
	BOOLEAN: "boolean",
	TINYINT: "smallint",
	SMALLINT: "smallint",
	BIGINT: "bigint",
	HUGEINT: "numeric",
	UBIGINT: "numeric",
	FLOAT: "real",
	DATE: "date",
	TIMESTAMP: "timestamp",
	TIMESTAMPTZ: "timestamptz",
	"TIMESTAMP WITH TIME ZONE": "timestamptz",
	VARCHAR: "text",
};

export function pgTypeOf(duckType: string) {
	const t = String(duckType).toUpperCase();
	if (t.startsWith("DECIMAL")) return "double precision";
	return PG_TYPE[t] ?? "text";
}

const OID_OF_PG: Record<string, number> = Object.fromEntries(
	Object.entries(PG_NAMES).map(([k, v]) => [k, v.oid]),
);
OID_OF_PG.numeric = OID.float8 as number;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TS_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;

export function inferOid(
	name: string,
	values: unknown[],
	tables: Map<string, Table>,
): number {
	let hint: number | null = null;
	for (const t of tables.values()) {
		const hit = t.cols.find((c) => c.name.toLowerCase() === name.toLowerCase());
		if (hit) {
			hint = OID_OF_PG[hit.pg] ?? null;
			break;
		}
	}
	const present = values.filter((x) => x !== null && x !== undefined);
	if (present.length === 0) return hint ?? (OID.text as number);
	if (present.every((v) => typeof v === "boolean")) return OID.bool as number;
	if (present.every((v) => typeof v === "number")) {
		if (hint === OID.float8 || hint === OID.float4) return OID.float8 as number;
		return present.every((v) => Number.isInteger(v))
			? (OID.int8 as number)
			: (OID.float8 as number);
	}
	if (present.every((v) => typeof v === "string")) {
		const strings = present as string[];
		if (
			hint === OID.date &&
			strings.every((v) => DATE_RE.test(v) || TS_RE.test(v))
		)
			return OID.date as number;
		if (
			(hint === OID.timestamp || hint === OID.timestamptz) &&
			strings.every((v) => TS_RE.test(v))
		)
			return hint as number;
	}
	return OID.text as number;
}

function textOf(value: unknown, oid: number): string | null {
	if (value === null || value === undefined) return null;
	if (oid === OID.bool) return value === true || value === "true" ? "t" : "f";
	if (oid === OID.date) return String(value).slice(0, 10);
	if (oid === OID.timestamp || oid === OID.timestamptz)
		return String(value).replace("T", " ").replace(/Z$/, "+00");
	if (typeof value === "object") return JSON.stringify(value);
	return String(value);
}

const PG_EPOCH_MS = Date.UTC(2000, 0, 1);

function binaryOf(value: unknown, oid: number): Buffer | null {
	if (value === null || value === undefined) return null;
	switch (oid) {
		case OID.bool:
			return Buffer.from([value ? 1 : 0]);
		case OID.int2:
			return i16(Number(value));
		case OID.int4:
		case OID.oid:
			return i32(Number(value));
		case OID.int8: {
			const b = Buffer.alloc(8);
			b.writeBigInt64BE(BigInt(value as number));
			return b;
		}
		case OID.float4: {
			const b = Buffer.alloc(4);
			b.writeFloatBE(Number(value));
			return b;
		}
		case OID.float8: {
			const b = Buffer.alloc(8);
			b.writeDoubleBE(Number(value));
			return b;
		}
		case OID.date:
			return i32(
				Math.round(
					(Date.parse(`${String(value).slice(0, 10)}T00:00:00Z`) -
						PG_EPOCH_MS) /
						86400000,
				),
			);
		case OID.timestamp:
		case OID.timestamptz: {
			const s = String(value);
			const ms = Date.parse(
				/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(" ", "T")}Z`,
			);
			const b = Buffer.alloc(8);
			b.writeBigInt64BE(BigInt(ms - PG_EPOCH_MS) * 1000n);
			return b;
		}
		default:
			return Buffer.from(
				typeof value === "object" ? JSON.stringify(value) : String(value),
				"utf8",
			);
	}
}

const SIZE: Record<number, number> = {
	[OID.bool as number]: 1,
	[OID.int2 as number]: 2,
	[OID.int4 as number]: 4,
	[OID.oid as number]: 4,
	[OID.int8 as number]: 8,
	[OID.float4 as number]: 4,
	[OID.float8 as number]: 8,
	[OID.date as number]: 4,
	[OID.timestamp as number]: 8,
	[OID.timestamptz as number]: 8,
};

export function descriptionMsg(
	r: { columns: Column[]; noData?: boolean },
	rfmts: number[],
) {
	if (r.noData || r.columns.length === 0) return msg("n");
	const fields = r.columns.map((c, i) =>
		Buffer.concat([
			cstr(c.name),
			i32(0),
			i16(0),
			i32(c.oid),
			i16(SIZE[c.oid] ?? -1),
			i32(-1),
			i16(fmtOf(rfmts, i)),
		]),
	);
	return msg("T", Buffer.concat([i16(r.columns.length), ...fields]));
}

export function rowMsgs(r: Answer, rfmts: number[]) {
	const oids = r.columns.map((c) => c.oid);
	return r.rows.map((row) => {
		const cells = row.map((value, i) => {
			const oid = oids[i] as number;
			const bytes =
				fmtOf(rfmts, i) === 1
					? binaryOf(value, oid)
					: (() => {
							const t = textOf(value, oid);
							return t === null ? null : Buffer.from(t, "utf8");
						})();
			return bytes === null
				? i32(-1)
				: Buffer.concat([i32(bytes.length), bytes]);
		});
		return msg("D", Buffer.concat([i16(row.length), ...cells]));
	});
}

export const completion = (r: Answer) =>
	r.empty ? msg("I") : msg("C", cstr(r.tag));

export function startupReply(tx: string) {
	const params = {
		server_version: "15.0",
		server_encoding: "UTF8",
		client_encoding: "UTF8",
		DateStyle: "ISO, MDY",
		integer_datetimes: "on",
		standard_conforming_strings: "on",
		TimeZone: "UTC",
		IntervalStyle: "postgres",
	};
	return Buffer.concat([
		msg("R", i32(0)),
		...Object.entries(params).map(([k, v]) =>
			msg("S", Buffer.concat([cstr(k), cstr(v)])),
		),
		msg("K", Buffer.concat([i32(1), i32(1)])),
		msg("Z", Buffer.from(tx)),
	]);
}
