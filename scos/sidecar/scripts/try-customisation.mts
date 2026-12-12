// Trial of the customisation options marked "try" in the design note. Starts the real proxy and adapter with a
// fake platform (organizations trya, tryb) against the local prototype Superset, which must run with
// SUPERSET_JINJA=1 and SUPERSET_ORG_THEMES naming trya and tryb (see the trial notes). From applications/superset/backend:
//   SUPERSET_URL=http://localhost:8088 SUPERSET_MCP_URL=http://localhost:5008 SUPERSET_ADAPTER_HOST=172.17.0.1 \
//   SUPERSET_ADAPTER_PORT=15452 SUPERSET_STATE_FILE=/tmp/try-state.json npx tsx scripts/try-customisation.mts
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../dist", import.meta.url));
const { backend } = await import(`${root}/platform.js`);
const { startAdapter } = await import(`${root}/adapter/server.js`);
const { engine } = await import(`${root}/engine.js`);
const { startProxy } = await import(`${root}/proxy.js`);

const IDS: Record<string, { org: string; sub: string; role: string }> = {
	"trya-viewer": { org: "trya", sub: "ta-v", role: "viewer" },
	"trya-editor": { org: "trya", sub: "ta-e", role: "editor" },
	"trya-admin": { org: "trya", sub: "ta-a", role: "admin" },
	"trya-short": { org: "trya", sub: "ta-s", role: "editor" },
	"tryb-editor": { org: "tryb", sub: "tb-e", role: "editor" },
	"multi-a": { org: "trya", sub: "tm", role: "editor" },
	"multi-b": { org: "tryb", sub: "tm", role: "viewer" },
};
const refused = new Set<string>();
const tables: Record<string, string> = { trya: "orders", tryb: "invoices" };
(backend as any).verifyIdentity = async (t: string) => {
	const c = IDS[t];
	if (!c || refused.has(t)) throw Object.assign(new Error("bad identity"), { status: 401 });
	return { ...c, installation: `inst-${c.org}`, name: t, email: `${t}@x.test` };
};
(backend as any).onBehalfOf = (appToken: string) => {
	const id = IDS[appToken.replace("app-", "")];
	return {
		objectTypes: { list: async () => [] },
		sql: async (q: string) => ({ columns: ["who", "org", "sql"], rows: [[id.sub, id.org, q.slice(0, 200)]], truncated: false }),
	};
};
(backend as any).forInstallation = (inst: string) => {
	const org = inst.replace("inst-", "");
	return { objectTypes: { list: async () => [{ api_name: tables[org], primary_key: "id", properties: [{ api_name: "id", type: "integer" }, { api_name: "amount", type: "double" }] }] } };
};
startAdapter(engine as any, Number(process.env.SUPERSET_ADAPTER_PORT));
startProxy(13031);
await new Promise((r) => setTimeout(r, 500));

const P = "http://localhost:13031";
const jars: Record<string, Map<string, string>> = {};
const csrfs: Record<string, string> = {};
async function call(who: string, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
	const jar = (jars[who] ??= new Map());
	const headers: Record<string, string> = { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "), referer: `${P}/`, ...extra };
	if (body !== undefined) headers["content-type"] = "application/json";
	if (method !== "GET" && csrfs[who]) headers["x-csrftoken"] = csrfs[who];
	const r = await fetch(P + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
	for (const c of r.headers.getSetCookie()) { const [kv] = c.split(";"); const i = kv.indexOf("="); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
	const text = await r.text();
	let json: any = null; try { json = JSON.parse(text); } catch {}
	return { status: r.status, json, text };
}
async function login(who: string, ttlMs = 600_000) {
	const r = await call(who, "POST", "/_hx/session", { token: `app-${who}`, identity_token: who, expires_at: new Date(Date.now() + ttlMs).toISOString() });
	if (r.status !== 200) throw new Error(`login ${who}: ${r.status} ${r.text}`);
	csrfs[who] = (await call(who, "GET", "/api/v1/security/csrf_token/")).json.result;
}
const results: [string, string, string][] = [];
const rec = (area: string, name: string, ok: boolean, detail: unknown) => results.push([ok ? "PASS" : "FAIL", `${area}: ${name}`, String(typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 220).replace(/\s+/g, " ")]);
const info = (area: string, name: string, detail: unknown) => results.push(["INFO", `${area}: ${name}`, String(typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 220).replace(/\s+/g, " ")]);
const denied = (r: any) => r.status >= 400 || (Array.isArray(r.json?.result) && r.json.result.length === 0) || r.json?.count === 0;
const count = (r: any) => `${r.status} count=${r.json?.count ?? (Array.isArray(r.json?.result) ? r.json.result.length : "-")}`;

for (const w of ["trya-viewer", "trya-editor", "trya-admin", "tryb-editor", "multi-a", "multi-b"]) await login(w);

// ---- 1. roles
for (const w of ["trya-viewer", "trya-editor", "trya-admin"]) {
	const me = await call(w, "GET", "/api/v1/me/roles/");
	info("roles", `${w} holds`, Object.keys(me.json?.result?.roles ?? {}));
}
const A = (await call("trya-editor", "GET", "/api/v1/database/")).json.result.find((d: any) => d.database_name === "Heizen: trya").id;
const B = (await call("tryb-editor", "GET", "/api/v1/database/")).json.result.find((d: any) => d.database_name === "Heizen: tryb").id;
let r = await call("trya-viewer", "POST", "/api/v1/dataset/", { database: A, schema: "public", table_name: "orders" });
rec("roles", "viewer cannot create a dataset", r.status >= 400, r.status);
const existing = (await call("trya-editor", "GET", `/api/v1/dataset/?q=(filters:!((col:table_name,opr:eq,value:orders)))`)).json?.result?.[0]?.id;
const ds = existing ? { status: 200, json: { id: existing } } : await call("trya-editor", "POST", "/api/v1/dataset/", { database: A, schema: "public", table_name: "orders" });
const aDs = ds.json?.id;
rec("roles", "editor creates a dataset", !!aDs, `${ds.status} id=${aDs}`);
for (const w of ["trya-viewer", "trya-editor", "trya-admin"]) {
	r = await call(w, "GET", "/api/v1/report/");
	info("roles", `${w} lists reports`, count(r));
}

// ---- 2. instance-wide lists hidden, SQL Lab intact
const lists = ["css_template", "theme", "security/users", "security/roles", "log", "tag", "saved_query", "annotation_layer", "dashboard/permalink"];
for (const w of ["trya-viewer", "trya-editor", "trya-admin"]) {
	for (const l of lists) {
		if (l === "dashboard/permalink") continue;
		r = await call(w, "GET", `/api/v1/${l}/`);
		info("hidden", `${w} GET /api/v1/${l}/`, count(r));
	}
}
const sqllabPage = await call("trya-editor", "GET", "/sqllab/", undefined, { accept: "text/html" });
rec("sqllab", "editor opens SQL Lab page", sqllabPage.status === 200, sqllabPage.status);
r = await call("trya-editor", "POST", "/api/v1/sqllab/execute/", { database_id: A, sql: "SELECT * FROM orders", runAsync: false, schema: "public", client_id: `c${Date.now() % 1e8}` });
rec("sqllab", "editor runs a query", r.status === 200 && JSON.stringify(r.json?.data).includes("ta-e"), `${r.status} ${JSON.stringify(r.json?.data ?? r.json)}`);
const sq = await call("trya-editor", "POST", "/api/v1/saved_query/", { db_id: A, label: "try-saved", sql: "SELECT 1", schema: "public" });
rec("sqllab", "editor saves a query", sq.status < 300, sq.status);
r = await call("trya-admin", "GET", "/api/v1/saved_query/");
rec("sqllab", "another member of the org does not list it (per user)", !r.text.includes("try-saved"), count(r));
r = await call("tryb-editor", "GET", "/api/v1/saved_query/");
rec("sqllab", "another org does not list it", !r.text.includes("try-saved"), count(r));
r = await call("trya-editor", "GET", "/api/v1/sqllab/");
info("sqllab", "SQL Lab bootstrap (tabs, saved state)", `${r.status}`);

// ---- 3. dashboard CSS
const dash = await call("trya-editor", "POST", "/api/v1/dashboard/", { dashboard_title: "try-css" });
const dId = dash.json?.id;
r = await call("trya-editor", "PUT", `/api/v1/dashboard/${dId}`, { css: ".dashboard-header{border-top:4px solid #d4380d}" });
const back = await call("trya-editor", "GET", `/api/v1/dashboard/${dId}`);
rec("css", "editor sets a dashboard's CSS", r.status < 300 && back.json?.result?.css?.includes("#d4380d"), `${r.status} ${back.json?.result?.css}`);
r = await call("trya-viewer", "PUT", `/api/v1/dashboard/${dId}`, { css: "x{}" });
rec("css", "viewer cannot change it", r.status >= 400, r.status);
r = await call("tryb-editor", "PUT", `/api/v1/dashboard/${dId}`, { css: "x{}" });
rec("css", "another org cannot change it", r.status >= 400, r.status);

// ---- 4. Jinja across organizations
const jin = (who: string, db: number, sql: string) => call(who, "POST", "/api/v1/sqllab/execute/", { database_id: db, sql, runAsync: false, schema: "public", client_id: `j${Math.floor(Math.random() * 1e9)}`, templateParams: "{}" });
r = await jin("trya-editor", A, `SELECT * FROM {{ dataset(${aDs}) }}`);
rec("jinja", "control: own org's dataset() macro", r.status === 200 && JSON.stringify(r.json?.data).includes("ta-e"), `${r.status} ${JSON.stringify(r.json?.data ?? r.json)}`);
r = await jin("tryb-editor", B, `SELECT * FROM {{ dataset(${aDs}) }}`);
rec("jinja", "other org's dataset() is refused", r.status >= 400 && !r.text.includes("orders"), `${r.status} ${r.text}`);
r = await jin("tryb-editor", B, `SELECT {{ metric('count', ${aDs}) }} FROM invoices`);
rec("jinja", "other org's metric() is refused", r.status >= 400 && !/COUNT\(\*\)/i.test(r.text), `${r.status} ${r.text}`);
r = await jin("tryb-editor", B, `SELECT '{{ current_username() }}' AS u, '{{ current_user_email() }}' AS e FROM invoices`);
info("jinja", "current_username() and email render as", r.json?.data ?? r.text);
r = await jin("tryb-editor", B, `SELECT '{{ self }}' AS x FROM invoices`);
info("jinja", "sandbox: {{ self }}", `${r.status} ${r.text.slice(0, 120)}`);
r = await jin("tryb-editor", B, `SELECT '{{ ''.__class__.__mro__ }}' AS x FROM invoices`);
rec("jinja", "sandbox refuses attribute escapes", r.status >= 400 || !r.text.includes("object"), `${r.status} ${r.text.slice(0, 160)}`);

// ---- 5. failed refresh
await login("trya-short", 8_000);
r = await call("trya-short", "GET", "/api/v1/me/");
rec("refresh", "control: session works", r.status === 200, r.status);
refused.add("trya-short");
r = await call("trya-short", "POST", "/_hx/session", { token: "app-trya-short", identity_token: "trya-short", expires_at: new Date(Date.now() + 600_000).toISOString() });
rec("refresh", "refused refresh answers 401", r.status === 401, `${r.status} ${r.text}`);
r = await call("trya-short", "GET", "/api/v1/me/");
info("refresh", "right after the refused refresh", `${r.status} (session lasts until the last token expires)`);
await new Promise((res) => setTimeout(res, 9_000));
r = await call("trya-short", "GET", "/api/v1/me/");
rec("refresh", "after the last token expires the session is refused", r.status === 401, `${r.status} ${r.text}`);
r = await call("trya-short", "GET", "/superset/welcome/", undefined, { accept: "text/html" });
rec("refresh", "a page then shows the sign-in bootstrap, not Superset", r.status === 200 && !r.text.includes("data-bootstrap"), `${r.status} ${r.text.slice(0, 80)}`);

// ---- 6 and 7. per-organization theme and logo
async function theme(who: string) {
	const page = await call(who, "GET", "/superset/welcome/", undefined, { accept: "text/html" });
	const m = /data-bootstrap="([^"]+)"/.exec(page.text);
	if (!m) return { status: page.status, error: "no bootstrap" } as any;
	const data = JSON.parse(m[1].replace(/&#34;|&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
	const t = data.common?.theme ?? {};
	return { status: page.status, primary: t.default?.token?.colorPrimary, logo: t.default?.token?.brandLogoUrl, darkPrimary: t.dark?.token?.colorPrimary, darkLogo: t.dark?.token?.brandLogoUrl, uiAdmin: t.enableUiThemeAdministration };
}
const ta = await theme("trya-editor"), tb = await theme("tryb-editor"), tv = await theme("trya-viewer");
info("theme", "trya editor", ta); info("theme", "tryb editor", tb);
rec("theme", "trya gets its own primary colour", ta.primary === "#d4380d", ta.primary);
rec("theme", "tryb gets its own primary colour", tb.primary === "#389e0d", tb.primary);
rec("theme", "every role of an org gets the org theme", tv.primary === "#d4380d", tv.primary);
rec("theme", "dark mode takes the org's dark tokens", ta.darkPrimary === "#ff7a45", ta.darkPrimary);
rec("logo", "trya and tryb get different logos", ta.logo === "/static/trya-logo.png" && tb.logo === "/static/tryb-logo.png", `${ta.logo} | ${tb.logo}`);
const ma = await theme("multi-a"), mb = await theme("multi-b"), ma2 = await theme("multi-a");
rec("theme", "one person in two orgs sees each org's theme", ma.primary === "#d4380d" && mb.primary === "#389e0d" && ma2.primary === "#d4380d", `${ma.primary} | ${mb.primary} | ${ma2.primary}`);
rec("theme", "Themes screen reported off", ta.uiAdmin === false, ta.uiAdmin);

for (const [s, n, d] of results) console.log(s.padEnd(4), n, "::", d);
console.log("FAILS:", results.filter((x) => x[0] === "FAIL").length, "of", results.filter((x) => x[0] !== "INFO").length);
process.exit(0);
