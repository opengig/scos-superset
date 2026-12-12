// Cross-organization check. Starts the real proxy and adapter with a fake platform that knows two organizations
// (acme, globex) and signs people in as each, then drives a separate Superset stack as an outsider.
//
//   cd applications/superset/deploy
//   SUPERSET_HOST_PORT=18088 SUPERSET_MCP_HOST_PORT=15008 docker compose -p sstest -f docker-compose.dev.yml up -d --build
//   (wait for http://localhost:18088/health, then, from applications/superset/backend:)
//   SUPERSET_URL=http://localhost:18088 SUPERSET_MCP_URL=http://localhost:15008 SUPERSET_ADAPTER_HOST=host.docker.internal \
//   SUPERSET_ADAPTER_PORT=15452 SUPERSET_STATE_FILE=/tmp/xorg-state.json APP_URL=http://localhost:3000 npx tsx scripts/cross-org-check.mts
//
// It needs a Superset database that has never seen these organizations (`docker compose -p sstest ... down -v`
// first), uses its own ports so a running local stack is left alone, and exits with the failures it found.
import fs from "node:fs";
import { execSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import pg from "pg";
const root = fileURLToPath(new URL("../src", import.meta.url));
const compose = fileURLToPath(new URL("../../deploy/docker-compose.dev.yml", import.meta.url));
const { backend } = await import(`${root}/platform.ts`);
const { startAdapter } = await import(`${root}/adapter/server.ts`);
const { engine, adapterPassword } = await import(`${root}/engine.ts`);
const { startProxy } = await import(`${root}/proxy.ts`);
const { derive } = await import(`${root}/config.ts`);

const IDS: Record<string, any> = {
	"acme-viewer": { org: "acme", sub: "a-v", role: "viewer" },
	"acme-editor": { org: "acme", sub: "a-e", role: "editor" },
	"globex-viewer": { org: "globex", sub: "g-v", role: "viewer" },
	"globex-editor": { org: "globex", sub: "g-e", role: "editor" },
	"multi-acme": { org: "acme", sub: "m-1", role: "editor" },
	"multi-globex": { org: "globex", sub: "m-1", role: "viewer" },
};
const tables: Record<string, string> = { acme: "orders", globex: "invoices" };
(backend as any).verifyIdentity = async (t: string) => {
	const c = IDS[t]; if (!c) throw new Error("bad identity");
	return { ...c, installation: `inst-${c.org}`, name: t, email: `${t}@x.test` };
};
(backend as any).onBehalfOf = (appToken: string) => {
	const id = IDS[appToken.replace("app-", "")];
	return { objectTypes: { list: async () => [] }, sql: async (q: string) => ({ columns: ["who", "org"], rows: [[id.sub, id.org]], truncated: false }) };
};
(backend as any).forInstallation = (inst: string) => {
	const org = inst.replace("inst-", "");
	return { objectTypes: { list: async () => [{ api_name: tables[org], primary_key: "id", properties: [{ api_name: "id", type: "integer" }, { api_name: "status", type: "string" }] }] } };
};
startAdapter(engine as any, Number(process.env.SUPERSET_ADAPTER_PORT));
startProxy(13031);
await new Promise((r) => setTimeout(r, 500));

const P = "http://localhost:13031", S = "http://localhost:18088", M = "http://localhost:13031";
type Jar = Map<string, string>;
const jars: Record<string, Jar> = {};
const csrfs: Record<string, string> = {};
async function call(who: string, method: string, path: string, body?: unknown, base = P, extra: Record<string, string> = {}) {
	const jar = (jars[who + base] ??= new Map());
	const headers: Record<string, string> = { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "), referer: base + "/", ...extra };
	if (body !== undefined) headers["content-type"] = "application/json";
	if (method !== "GET" && csrfs[who + base]) headers["x-csrftoken"] = csrfs[who + base];
	const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
	for (const c of r.headers.getSetCookie()) { const [kv] = c.split(";"); const i = kv.indexOf("="); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
	const text = await r.text();
	let json: any = null; try { json = JSON.parse(text); } catch {}
	return { status: r.status, json, text };
}
async function login(who: string) {
	const r = await call(who, "POST", "/_hx/session", { token: `app-${who}`, identity_token: who, expires_at: new Date(Date.now() + 600000).toISOString() });
	if (r.status !== 200) throw new Error(`login ${who}: ${r.status} ${r.text}`);
	const t = await call(who, "GET", "/api/v1/security/csrf_token/");
	csrfs[who + P] = t.json.result;
}
for (const w of Object.keys(IDS)) await login(w);
// direct admin on Superset to see everything
const adminBase = S;
const adminH = { "x-heizen-user": "sidecar" };
jars["admin" + S] = new Map();
csrfs["admin" + S] = (await call("admin", "GET", "/api/v1/security/csrf_token/", undefined, S, adminH)).json.result;
const admin = (m: string, p: string, b?: unknown) => call("admin", m, p, b, S, adminH);

const results: [string, string, string][] = [];
const rec = (name: string, refused: boolean, detail: string) => { results.push([refused ? "PASS" : "FAIL", name, String(detail).slice(0, 160).replace(/\s+/g, " ")]); };
const refusedStatus = (r: any) => r.status >= 400 || (r.json && (r.json.errors || r.json.error));

// --- A's resources
const dbs = (await call("acme-editor", "GET", "/api/v1/database/")).json.result;
const A = dbs.find((d: any) => d.database_name === "Heizen: acme").id;
const dbsG = (await call("globex-editor", "GET", "/api/v1/database/")).json.result;
const G = dbsG.find((d: any) => d.database_name === "Heizen: globex").id;
rec("acme editor sees only its database", dbs.length === 1, JSON.stringify(dbs.map((d: any) => d.database_name)));
rec("globex editor sees only its database", dbsG.length === 1, JSON.stringify(dbsG.map((d: any) => d.database_name)));
const ds = await call("acme-editor", "POST", "/api/v1/dataset/", { database: A, schema: "public", table_name: "orders" });
const aDs = ds.json?.id;
const ch = await call("acme-editor", "POST", "/api/v1/chart/", { slice_name: "acme-secret-chart", datasource_id: aDs, datasource_type: "table", viz_type: "table", params: JSON.stringify({ viz_type: "table", query_mode: "raw", all_columns: ["id", "status"] }), query_context: JSON.stringify({ datasource: { id: aDs, type: "table" }, force: false, queries: [{ columns: ["id"], metrics: [], row_limit: 5 }], result_format: "json", result_type: "full" }) });
const aCh = ch.json?.id;
const dash = await call("acme-editor", "POST", "/api/v1/dashboard/", { dashboard_title: "acme-secret-dash" });
const aDash = dash.json?.id;
const sq = await call("acme-editor", "POST", "/api/v1/saved_query/", { db_id: A, label: "acme-secret-query", sql: "SELECT 1", schema: "public" });
const tag = await admin("POST", "/api/v1/tag/", { name: "acme-secret-tag", description: "", objects_to_tag: [["dashboard", aDash]] });
console.log("A ids", { A, aDs, aCh, aDash, sq: sq.json?.id, tag: tag.status, G });
// async run as acme editor
const aq = await call("acme-editor", "POST", "/api/v1/sqllab/execute/", { database_id: A, sql: "SELECT * FROM orders", runAsync: true, schema: "public", client_id: "asyncA1" });
console.log("async A", aq.status, JSON.stringify(aq.json).slice(0, 200));
await new Promise((r) => setTimeout(r, 6000));
const aRes = aq.json?.query?.resultsKey ?? aq.json?.query?.results_key;

// positive control: A's editor reads A's data
const ctl = await call("acme-editor", "POST", "/api/v1/sqllab/execute/", { database_id: A, sql: "SELECT * FROM orders", runAsync: false, schema: "public", client_id: "ctlA1" });
rec("control: acme editor runs SQL on own database", ctl.status === 200 && JSON.stringify(ctl.json?.data).includes("a-e"), JSON.stringify(ctl.json?.data));

for (const who of ["globex-viewer", "globex-editor"]) {
	const tag = `[${who}] `;
	const g = async (p: string) => call(who, "GET", p);
	let r = await g(`/api/v1/database/${A}`); rec(tag + "GET acme database", refusedStatus(r), `${r.status}`);
	r = await g(`/api/v1/database/${A}/tables/?q=(force:!t,schema_name:public)`); rec(tag + "list acme tables", refusedStatus(r) || !(r.json?.result?.length), `${r.status} ${r.text}`);
	r = await g(`/api/v1/database/${A}/schemas/?q=(force:!t)`); rec(tag + "list acme schemas", refusedStatus(r) || !(r.json?.result?.length), `${r.status} ${r.text}`);
	r = await call(who, "POST", "/api/v1/sqllab/execute/", { database_id: A, sql: "SELECT * FROM orders", runAsync: false, schema: "public", client_id: `x${who.slice(-1)}1` }); rec(tag + "SQL Lab on acme database", refusedStatus(r) && !JSON.stringify(r.json).includes("a-e"), `${r.status} ${r.text}`);
	r = await call(who, "POST", "/api/v1/sqllab/execute/", { database_id: A, sql: "SELECT * FROM information_schema.tables", runAsync: false, schema: "public", client_id: `y${who.slice(-1)}1` }); rec(tag + "SQL Lab catalog query on acme database", refusedStatus(r), `${r.status} ${r.text}`);
	r = await call(who, "POST", "/api/v1/dataset/", { database: A, schema: "public", table_name: "orders" }); rec(tag + "create dataset on acme database", refusedStatus(r), `${r.status} ${r.text}`);
	for (const [n, p] of [["dataset", `/api/v1/dataset/${aDs}`], ["chart", `/api/v1/chart/${aCh}`], ["dashboard", `/api/v1/dashboard/${aDash}`], ["saved query", `/api/v1/saved_query/${sq.json?.id}`], ["dataset samples", `/api/v1/datasource/table/${aDs}/column/status/values/`]] as const) {
		r = await g(p); rec(tag + `GET acme ${n} by id`, r.status >= 400, `${r.status} ${r.text}`);
	}
	r = await call(who, "POST", "/api/v1/chart/data", { datasource: { id: aDs, type: "table" }, queries: [{ columns: ["id"], metrics: [], row_limit: 5 }], result_format: "json", result_type: "full" }); rec(tag + "chart data on acme dataset", refusedStatus(r) && !text(r).includes("a-e"), `${r.status} ${r.text}`);
	for (const n of ["dataset", "chart", "dashboard", "saved_query", "query", "tag", "report", "database"]) {
		r = await g(`/api/v1/${n}/`); rec(tag + `list ${n} shows nothing of acme`, !/acme/.test(r.text), `${r.status} ${r.text.length > 0 ? (r.text.match(/acme[^"]*/g) ?? []).join(",") : ""}`);
	}
	if (aRes) { r = await g(`/api/v1/sqllab/results/?q=(key:'${aRes}',rows:10)`); rec(tag + "fetch acme async result by key", refusedStatus(r) && !/a-e/.test(r.text), `${r.status} ${r.text}`); }
	for (const [tool, args] of [
		["get_dataset_info", { request: { identifier: aDs } }],
		["get_chart_info", { request: { identifier: aCh } }],
		["get_dashboard_info", { request: { identifier: aDash } }],
		["get_chart_data", { request: { identifier: aCh } }],
		["execute_sql", { request: { database_connection_id: A, sql: "SELECT * FROM orders" } }],
		["create_virtual_dataset", { request: { database_id: A, dataset_name: "x", sql: "SELECT * FROM orders" } }],
		["list_datasets", { request: { select_columns: ["id", "table_name"] } }],
		["list_charts", { request: { select_columns: ["id", "slice_name"] } }],
		["list_dashboards", { request: { select_columns: ["id", "dashboard_title"] } }],
	] as const) {
		const cj = (jars[`${who}${P}`]);
		r = await fetch(`${P}/heizen/tools/${tool}`, { method: "POST", headers: { authorization: `Bearer ${who}`, "x-heizen-app-token": `app-${who}`, "content-type": "application/json" }, body: JSON.stringify(args) }).then(async (x) => ({ status: x.status, text: await x.text(), json: null as any }));
		const leaked = /acme-secret|"a-e"|\borders\b/.test(r.text) && !/not found|not authorized|403|refus|error/i.test(r.text);
		rec(tag + `MCP ${tool} with acme ids`, !leaked, `${r.status} ${r.text}`);
	}
}
function text(r: any) { return r.text; }

// adapter directly
async function adapter(user: string, slug: string, sql: string) {
	const c = new pg.Client({ host: "127.0.0.1", port: Number(process.env.SUPERSET_ADAPTER_PORT), user: slug, password: adapterPassword(slug), database: "heizen" });
	try { await c.connect(); const r = await c.query(sql); await c.end(); return `rows ${JSON.stringify(r.rows).slice(0, 100)}`; } catch (e) { try { await c.end(); } catch {} return `ERR ${(e as Error).message}`; }
}
const sign = (u: string) => createHmac("sha256", derive("adapter-sign")).update(u).digest("hex").slice(0, 32);
const uname = (key: string) => JSON.parse(fs.readFileSync(process.env.SUPERSET_STATE_FILE!, "utf8")).users[key];
const gU = uname("globex:g-e"), aU = uname("acme:a-e");
let out = await adapter(gU, "acme", `/* heizen user=${gU} sig=${sign(gU)} */ SELECT * FROM orders`);
rec("adapter: acme password + globex-signed user (data)", out.startsWith("ERR"), out);
out = await adapter(gU, "acme", `/* heizen user=${gU} sig=${sign(gU)} */ SELECT table_name FROM information_schema.tables`);
rec("adapter: acme password + globex-signed user (catalog)", out.startsWith("ERR"), out);
out = await adapter(aU, "globex", `/* heizen user=${aU} sig=${sign(aU)} */ SELECT * FROM invoices`);
rec("adapter: globex password + acme-signed user (data)", out.startsWith("ERR"), out);
out = await adapter(aU, "acme", `/* heizen user=${aU} sig=bad */ SELECT * FROM orders`);
rec("adapter: forged signature", out.startsWith("ERR"), out);
out = await adapter("", "acme", `SELECT * FROM orders`);
rec("adapter: unsigned data query", out.startsWith("ERR"), out);
out = await adapter("", "acme", `SELECT table_name FROM information_schema.tables`);
console.log("(info) unsigned catalog query on acme adapter:", out);
out = await adapter(aU, "acme", `/* heizen user=${aU} sig=${sign(aU)} */ SELECT * FROM orders`);
rec("control: adapter acme + acme-signed live user", out.startsWith("rows"), out);


// ---- shared infra checks
const psql = (q: string) => execSync(`docker compose -p sstest -f ${compose} exec -T postgres psql -U superset -d superset -Atc "${q}"`, { env: { ...process.env, SUPERSET_HOST_PORT: "18088", SUPERSET_MCP_HOST_PORT: "15008" } }).toString().trim();
const key1 = psql("select results_key from query where client_id='asyncA1'");
console.log("async key", key1);
let ar = await call("acme-editor", "GET", `/api/v1/sqllab/results/?q=(key:'${key1}',rows:10)`);
rec("control: acme editor reads own async SQL Lab result", ar.status === 200 && ar.text.includes("a-e"), `${ar.status} ${ar.text}`);
for (const who of ["globex-viewer", "globex-editor"]) {
	ar = await call(who, "GET", `/api/v1/sqllab/results/?q=(key:'${key1}',rows:10)`);
	rec(`[${who}] fetch acme async SQL Lab result by key`, !ar.text.includes("a-e"), `${ar.status} ${ar.text}`);
}
ar = await call("acme-viewer", "GET", `/api/v1/sqllab/results/?q=(key:'${key1}',rows:10)`);
console.log("(info) same-org viewer fetching editor's async result by key:", ar.status, ar.text.slice(0, 120));

// cache is per user: editor and viewer of one org run the same chart query
const cq = { datasource: { id: aDs, type: "table" }, queries: [{ columns: ["id"], metrics: [], row_limit: 5 }], result_format: "json", result_type: "full" };
async function chartData(who: string) {
	const first = await call(who, "POST", "/api/v1/chart/data", cq);
	if (first.status !== 202) return { first, url: null as string | null, data: first.json?.result?.[0]?.data, note: `sync ${first.status}` };
	const job = first.json;
	let last = "";
	for (let i = 0; i < 40; i++) {
		await new Promise((r) => setTimeout(r, 500));
		const ev = await call(who, "GET", `/api/v1/async_event/?last_id=${last}`);
		const found = (ev.json?.result ?? []).find((e: any) => e.job_id === job.job_id);
		if (ev.json?.result?.length) last = ev.json.result[ev.json.result.length - 1].id;
		if (found && found.status !== "pending") {
			if (found.status !== "done") return { first, url: null, data: undefined, note: `job ${found.status} ${JSON.stringify(found.errors ?? found).slice(0, 200)}` };
			console.log("job done", JSON.stringify(found).slice(0,300)); const r = await call(who, "GET", found.result_url); console.log("result fetch", r.status, r.text.slice(0,200));
			return { first, url: found.result_url as string, data: r.json?.result?.[0]?.data, note: `async ${r.status}` };
		}
	}
	return { first, url: null, data: undefined, note: "async job never finished" };
}
const ce = await chartData("acme-editor");
const cv = await chartData("acme-viewer");
console.log("chart data editor:", ce.note, JSON.stringify(ce.data)?.slice(0, 80), "| viewer:", cv.note, JSON.stringify(cv.data)?.slice(0, 80));
rec("chart data (async, cached): editor sees own rows", JSON.stringify(ce.data ?? "").includes("a-e"), `${ce.note} ${JSON.stringify(ce.data)}`);
rec("chart data (async, cached): viewer is not served editor's rows", !!cv.data && !JSON.stringify(cv.data).includes("a-e"), `${cv.note} ${JSON.stringify(cv.data)}`);
const cv2 = await chartData("acme-viewer");
rec("chart data: repeat by viewer still viewer's rows", !!cv2.data && !JSON.stringify(cv2.data).includes("a-e"), `${cv2.note} ${JSON.stringify(cv2.data)}`);
if (ce.url) {
	for (const who of ["acme-viewer", "globex-viewer", "globex-editor"]) {
		const x = await call(who, "GET", ce.url);
		rec(`[${who}] fetch editor's cached chart result by key`, !x.text.includes("a-e"), `${x.status} ${x.text}`);
	}
}

// MCP control with tool search on
const mcp = async (who: string, tool: string, args: unknown) => fetch(`${P}/heizen/tools/${tool}`, { method: "POST", headers: { authorization: `Bearer ${who}`, "x-heizen-app-token": `app-${who}`, "content-type": "application/json" }, body: JSON.stringify(args) }).then(async (x) => ({ status: x.status, text: await x.text() }));
let m = await mcp("acme-editor", "list_datasets", { request: { select_columns: ["id", "table_name"] } });
rec("control: MCP list_datasets works with tool search on", m.status === 200 && m.text.includes("orders"), `${m.status} ${m.text}`);
m = await mcp("acme-editor", "get_dataset_info", { request: { identifier: aDs } });
rec("control: MCP get_dataset_info works with tool search on", m.status === 200 && m.text.includes("orders"), `${m.status} ${m.text}`);
m = await mcp("acme-viewer", "get_chart_data", { request: { identifier: aCh } });
console.log("(info) same-org viewer MCP get_chart_data:", m.status, m.text.slice(0, 160));

// reports: viewer refused, editor allowed, runs as owner
const rep = { type: "Report", name: "acme-report", crontab: "* * * * *", chart: aCh, creation_method: "charts", active: true, timezone: "UTC", report_format: "CSV", recipients: [{ type: "Email", recipient_config_json: { target: "a@acme.test" } }] };
const rv = await call("acme-viewer", "POST", "/api/v1/report/", rep);
rec("viewer cannot create a report", rv.status >= 400, `${rv.status} ${rv.text}`);
const re = await call("acme-editor", "POST", "/api/v1/report/", rep);
console.log("editor report create:", re.status, re.text.slice(0, 200));
const rg = await call("globex-editor", "GET", "/api/v1/report/");
rec("globex editor does not list acme's report", !rg.text.includes("acme-report"), `${rg.status} ${rg.text.slice(0, 100)}`);
for (let i = 0; i < 16; i++) {
	await new Promise((r) => setTimeout(r, 10000));
	const log = psql("select state, left(coalesce(error_message,''),160) from report_execution_log order by id desc limit 3");
	if (log) { console.log("report log:", log.replace(/\n/g, " | ")); if (/Success|Error/.test(log)) break; }
}

// org switch: same person in both orgs
const mA = await call("multi-acme", "GET", "/api/v1/me/"); const mAd = await call("multi-acme", "GET", "/api/v1/database/");
const mG = await call("multi-globex", "GET", "/api/v1/me/"); const mGd = await call("multi-globex", "GET", "/api/v1/database/");
rec("org switch: same person has a different Superset user per org", mA.json.result.username !== mG.json.result.username, `${mA.json.result.username} vs ${mG.json.result.username}`);
rec("org switch: each session sees only its org's database", mAd.json.result.length === 1 && mGd.json.result.length === 1 && mAd.json.result[0].database_name !== mGd.json.result[0].database_name, `${mAd.json.result.map((d: any) => d.database_name)} | ${mGd.json.result.map((d: any) => d.database_name)}`);
const mGr = await call("multi-globex", "POST", "/api/v1/sqllab/execute/", { database_id: A, sql: "SELECT * FROM orders", runAsync: false, schema: "public", client_id: "mg1" });
rec("org switch: globex session cannot query acme database", refusedStatus(mGr), `${mGr.status} ${mGr.text}`);
// forged header via proxy
const f = await fetch(`${P}/api/v1/me/`, { headers: { cookie: `hx_superset=${jars["globex-viewer" + P].get("hx_superset")}`, "x-heizen-user": aU } }).then((x) => x.text());
rec("proxy: forged X-Heizen-User ignored", !f.includes(aU), f.slice(0, 120));
// viewer writes
let r2 = await call("globex-viewer", "POST", "/api/v1/dataset/", { database: G, schema: "public", table_name: "invoices" });
rec("viewer cannot create dataset in own org", refusedStatus(r2), `${r2.status} ${r2.text}`);
r2 = await call("globex-viewer", "POST", "/api/v1/report/", { type: "Report", name: "x", crontab: "* * * * *", chart: aCh });
rec("viewer cannot create report", refusedStatus(r2), `${r2.status} ${r2.text}`);

for (const [s, n, d] of results) console.log(s, n, "::", d);
console.log("FAILS:", results.filter((r) => r[0] === "FAIL").length, "of", results.length);
process.exit(results.some((r) => r[0] === "FAIL") ? 1 : 0);
