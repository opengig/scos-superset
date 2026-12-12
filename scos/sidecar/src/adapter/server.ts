import net from "node:net";
import {
	type Answer,
	catalogAnswer,
	isCatalogStatement,
	type Table,
} from "./catalog";
import {
	completion,
	descriptionMsg,
	errorMsg,
	fmtOf,
	i16,
	i32,
	inferOid,
	msg,
	paramString,
	parseBind,
	readCstr,
	rowMsgs,
	startupReply,
	substitute,
} from "./wire";

export interface Tenant {
	slug: string;
	installationId: string;
}

export interface SqlRows {
	columns: string[];
	rows: unknown[][];
}

export interface Engine {
	authenticate(user: string, password: string): Tenant | null;
	tables(tenant: Tenant): Promise<Map<string, Table>>;
	sql(tenant: Tenant, sql: string): Promise<SqlRows>;
	/** Runs before every statement, whichever way it is answered; throwing refuses it. */
	check?(tenant: Tenant, sql: string): void;
}

interface Conn {
	stmts: Map<string, { sql: string; route: "catalog" | "platform" }>;
	portals: Map<
		string,
		{
			sql: string;
			values: (string | null)[];
			rfmts: number[];
			result: Answer | null;
		}
	>;
	batch: { type: string; body: Buffer }[];
	tx: string;
	database: string;
	user?: string;
	tenant?: Tenant;
	tables: Map<string, Table>;
}

function referencesTable(sql: string, tables: Map<string, Table>) {
	const words = sql.toLowerCase().match(/"[^"]+"|[a-z_][a-z0-9_]*/g) ?? [];
	return words.some((w) => tables.has(w.replaceAll('"', "")));
}

const routeOf = (sql: string, tables: Map<string, Table>) =>
	isCatalogStatement(sql) || !referencesTable(sql, tables)
		? "catalog"
		: "platform";

export function stripQualifiers(sql: string, tables: Map<string, Table>) {
	return sql
		.split(/('(?:[^']|'')*')/)
		.map((part, i) =>
			i % 2
				? part
				: part.replace(
						/(?<![\w".])(?:"public"|public)\s*\.\s*(?=("[^"]+"|[A-Za-z_]\w*))/gi,
						(match, next: string) =>
							tables.has(next.replaceAll('"', "").toLowerCase()) ? "" : match,
					),
		)
		.join("");
}

async function execute(
	engine: Engine,
	conn: Conn,
	sql: string,
	values: (string | null)[] = [],
): Promise<Answer> {
	engine.check?.(conn.tenant as Tenant, sql);
	const route = routeOf(sql, conn.tables);
	if (route === "catalog") {
		const answer = catalogAnswer(sql, values, {
			tables: conn.tables,
			database: conn.database,
		});
		if (answer.tx) conn.tx = answer.tx;
		return answer;
	}
	const body = await engine.sql(
		conn.tenant as Tenant,
		stripQualifiers(substitute(sql, values), conn.tables),
	);
	const oids = body.columns.map((name, i) =>
		inferOid(
			name,
			body.rows.map((row) => row[i]),
			conn.tables,
		),
	);
	return {
		columns: body.columns.map((name, i) => ({
			name,
			oid: oids[i] as number,
		})),
		rows: body.rows,
		tag: `SELECT ${body.rows.length}`,
	};
}

async function describeStatement(
	engine: Engine,
	conn: Conn,
	stmt: { sql: string; route: "catalog" | "platform" },
) {
	const params = (stmt.sql.match(/\$(\d+)/g) ?? []).map((x) =>
		Number(x.slice(1)),
	);
	const count = Math.max(0, ...params);
	const out = [
		msg(
			"t",
			Buffer.concat([
				i16(count),
				...Array.from({ length: count }, () => i32(25)),
			]),
		),
	];
	if (stmt.route === "platform") {
		const probe = substitute(stmt.sql, []);
		const comment = /^\s*--[^\n]*\n/.exec(probe)?.[0] ?? "";
		const body = await engine.sql(
			conn.tenant as Tenant,
			stripQualifiers(
				`${comment}select * from (${probe.slice(comment.length)}) as probe limit 0`,
				conn.tables,
			),
		);
		const oids = body.columns.map((name) => inferOid(name, [], conn.tables));
		out.push(
			descriptionMsg(
				{
					columns: body.columns.map((name, i) => ({
						name,
						oid: oids[i] as number,
					})),
				},
				[],
			),
		);
	} else {
		const r = catalogAnswer(stmt.sql, [], {
			tables: conn.tables,
			database: conn.database,
		});
		out.push(descriptionMsg(r, []));
	}
	return out;
}

const ready = (conn: Conn) => msg("Z", Buffer.from(conn.tx));

const fail = (conn: Conn, error: Error) => {
	if (conn.tx === "T") conn.tx = "E";
	return errorMsg(error.message);
};

async function simpleQuery(engine: Engine, conn: Conn, sql: string) {
	try {
		const r = await execute(engine, conn, sql);
		const parts: Buffer[] = [];
		if (!r.noData && !r.empty && r.columns.length)
			parts.push(descriptionMsg(r, []), ...rowMsgs(r, []));
		parts.push(completion(r), ready(conn));
		return Buffer.concat(parts);
	} catch (e) {
		return Buffer.concat([fail(conn, e as Error), ready(conn)]);
	}
}

async function extendedBatch(
	engine: Engine,
	conn: Conn,
	batch: { type: string; body: Buffer }[],
) {
	const out: Buffer[] = [];
	let synced = false;
	try {
		for (const m of batch) {
			if (m.type === "P") {
				const [name, afterName] = readCstr(m.body, 0);
				const [sql] = readCstr(m.body, afterName);
				conn.stmts.set(name, { sql, route: routeOf(sql, conn.tables) });
				out.push(msg("1"));
			} else if (m.type === "B") {
				const b = parseBind(m.body);
				const stmt = conn.stmts.get(b.stmt);
				if (!stmt) throw new Error(`Unknown statement "${b.stmt}".`);
				const values = b.params.map((p, i) =>
					paramString(p, fmtOf(b.pfmts, i)),
				);
				conn.portals.set(b.portal, {
					sql: stmt.sql,
					values,
					rfmts: b.rfmts,
					result: null,
				});
				out.push(msg("2"));
			} else if (m.type === "D") {
				const kind = String.fromCharCode(m.body[0] as number);
				const name = m.body.toString("utf8", 1, m.body.length - 1);
				if (kind === "S") {
					const stmt = conn.stmts.get(name);
					if (!stmt) throw new Error(`Unknown statement "${name}".`);
					out.push(...(await describeStatement(engine, conn, stmt)));
				} else {
					const portal = conn.portals.get(name);
					if (!portal) throw new Error(`Unknown portal "${name}".`);
					portal.result = await execute(
						engine,
						conn,
						portal.sql,
						portal.values,
					);
					out.push(descriptionMsg(portal.result, portal.rfmts));
				}
			} else if (m.type === "E") {
				const portal = conn.portals.get(readCstr(m.body, 0)[0]);
				if (!portal) throw new Error("Unknown portal.");
				const r =
					portal.result ??
					(await execute(engine, conn, portal.sql, portal.values));
				portal.result = null;
				if (!r.noData && !r.empty) out.push(...rowMsgs(r, portal.rfmts));
				out.push(completion(r));
			} else if (m.type === "C") {
				const kind = String.fromCharCode(m.body[0] as number);
				const name = m.body.toString("utf8", 1, m.body.length - 1);
				(kind === "S" ? conn.stmts : conn.portals).delete(name);
				out.push(msg("3"));
			} else if (m.type === "S") {
				synced = true;
			}
		}
	} catch (e) {
		out.push(fail(conn, e as Error));
		synced = batch.some((m) => m.type === "S");
	}
	if (synced) out.push(ready(conn));
	return Buffer.concat(out);
}

export function startAdapter(engine: Engine, port: number) {
	return net
		.createServer((socket) => {
			let buf = Buffer.alloc(0);
			let phase: "startup" | "password" | "ready" = "startup";
			const conn: Conn = {
				stmts: new Map(),
				portals: new Map(),
				batch: [],
				tx: "I",
				database: "heizen",
				tables: new Map(),
			};
			let chain: Promise<void> = Promise.resolve();

			const handle = async () => {
				for (;;) {
					if (phase === "startup") {
						if (buf.length < 4) return;
						const len = buf.readInt32BE(0);
						if (buf.length < len) return;
						const body = buf.subarray(4, len);
						buf = buf.subarray(len);
						const code = body.readInt32BE(0);
						if (code === 80877103 || code === 80877104) {
							socket.write("N");
							continue;
						}
						const kv = body.subarray(4).toString("utf8").split("\0");
						const params: Record<string, string> = {};
						for (let i = 0; i + 1 < kv.length; i += 2)
							params[kv[i] as string] = kv[i + 1] as string;
						conn.user = params.user;
						conn.database = params.database ?? "heizen";
						socket.write(msg("R", i32(3)));
						phase = "password";
						continue;
					}
					if (buf.length < 5) return;
					const type = String.fromCharCode(buf[0] as number);
					const len = buf.readInt32BE(1);
					if (buf.length < 1 + len) return;
					const body = buf.subarray(5, 1 + len);
					buf = buf.subarray(1 + len);

					if (phase === "password") {
						const password = body.toString("utf8").replace(/\0$/, "");
						const tenant = engine.authenticate(conn.user ?? "", password);
						if (!tenant) {
							socket.write(errorMsg("password authentication failed", "28P01"));
							socket.end();
							return;
						}
						conn.tenant = tenant;
						try {
							conn.tables = await engine.tables(tenant);
						} catch (e) {
							socket.write(
								errorMsg(`platform unavailable: ${(e as Error).message}`),
							);
							socket.end();
							return;
						}
						socket.write(startupReply(conn.tx));
						phase = "ready";
						continue;
					}

					if (type === "X") {
						socket.end();
						return;
					}
					if (type === "Q") {
						socket.write(
							await simpleQuery(
								engine,
								conn,
								body.toString("utf8").replace(/\0$/, ""),
							),
						);
						continue;
					}
					conn.batch.push({ type, body });
					if (type === "S" || type === "H") {
						const batch = conn.batch;
						conn.batch = [];
						const out = await extendedBatch(engine, conn, batch);
						if (out.length) socket.write(out);
					}
				}
			};

			socket.on("data", (chunk) => {
				buf = Buffer.concat([buf, chunk]);
				chain = chain.then(handle).catch((e) => {
					console.error("connection error:", e);
					socket.destroy();
				});
			});
			socket.on("error", () => {});
		})
		.listen(port);
}
