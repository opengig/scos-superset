import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const seen: { headers: http.IncomingHttpHeaders; url: string }[] = [];

const claims = {
	org: "acme",
	sub: "sub-1",
	role: "editor" as "viewer" | "editor" | "admin",
	installation: "inst-1",
	name: "Ed",
	email: "ed@acme.test",
};

vi.mock("../src/platform", () => ({
	backend: {
		verifyIdentity: async (token: string) => {
			if (token === "bad") throw new Error("no");
			return { ...claims, role: token === "viewer-identity" ? "viewer" : "editor" };
		},
		onBehalfOf: () => ({ objectTypes: { list: async () => [] }, sql: async () => ({}) }),
		readWebhook: async () => null,
		forget: () => undefined,
	},
}));
vi.mock("../src/members", () => ({ syncMembersSoon: () => undefined }));
vi.mock("../src/provision", () => ({
	ensureOrg: async () => ({ ready: true, databaseId: 4 }),
	ensureUser: async () => `u-${"c".repeat(32)}`,
	removeOrg: async () => undefined,
}));

let upstream: http.Server;
let base: string;
let proxy: http.Server;

beforeAll(async () => {
	upstream = http.createServer((request, response) => {
		seen.push({ headers: request.headers, url: request.url ?? "" });
		response.setHeader("x-frame-options", "SAMEORIGIN");
		if (request.url === "/html") {
			response.setHeader("content-type", "text/html");
			return response.end("<html><head></head><body>hi</body></html>");
		}
		response.setHeader("content-type", "application/json");
		response.setHeader("set-cookie", "session=abc; Path=/; HttpOnly");
		response.end("{}");
	});
	await new Promise<void>((done) => upstream.listen(0, done));
	process.env.SUPERSET_URL = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
	process.env.APP_URL = "http://localhost:3000";
	const { startProxy } = await import("../src/proxy");
	proxy = startProxy(0);
	await new Promise((done) => proxy.once("listening", done));
	base = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
});

afterAll(() => {
	proxy.close();
	upstream.close();
});

const signIn = async () => {
	const response = await fetch(`${base}/_hx/session`, {
		method: "POST",
		body: JSON.stringify({
			token: "app-token",
			identity_token: "identity",
			expires_at: new Date(Date.now() + 900_000).toISOString(),
		}),
	});
	expect(response.status).toBe(200);
	return (response.headers.get("set-cookie") ?? "").split(";")[0] as string;
};

describe("the proxy", () => {
	it("serves the sign-in page to a browser with no session, and refuses an API call", async () => {
		const page = await fetch(`${base}/`, { headers: { accept: "text/html" } });
		expect(await page.text()).toContain("/_hx/bridge.js");
		expect((await fetch(`${base}/api/v1/chart/`)).status).toBe(401);
		expect(seen).toHaveLength(0);
	});

	it("signs the person in as their own Superset user and drops what the browser sent about it", async () => {
		const cookie = await signIn();
		expect(cookie).toMatch(/^hx_superset=/);
		const response = await fetch(`${base}/api/v1/chart/`, {
			headers: {
				cookie: `${cookie}; session=flask`,
				"x-heizen-user": "admin",
				"x-forwarded-proto": "evil",
			},
		});
		expect(response.status).toBe(200);
		const { headers } = seen.at(-1) as (typeof seen)[number];
		expect(headers["x-heizen-user"]).toBe(`u-${"c".repeat(32)}`);
		expect(headers.cookie).toBe("session=flask");
		expect(headers["x-forwarded-proto"]).toBe("http");
		expect(response.headers.get("x-frame-options")).toBeNull();
		expect(response.headers.get("content-security-policy")).toBe("frame-ancestors http://localhost:3000");
		expect(response.headers.get("set-cookie")).toContain("session=abc");
	});

	it("puts the bridge into Superset's pages and keeps the page from opening outside the console", async () => {
		const cookie = await signIn();
		const page = await fetch(`${base}/html`, { headers: { cookie } });
		expect(await page.text()).toContain('<script src="/_hx/bridge.js"></script></head>');
		const top = await fetch(`${base}/html`, { headers: { cookie, "sec-fetch-dest": "document" } });
		expect(top.status).toBe(403);
	});
});

describe("tools", () => {
	const call = (tool: string, identity: string, extra: Record<string, string> = {}) =>
		fetch(`${base}/heizen/tools/${tool}`, {
			method: "POST",
			headers: { authorization: `Bearer ${identity}`, "x-heizen-app-token": "t", ...extra },
			body: JSON.stringify({ request: {} }),
		});

	it("refuse an identity that does not verify and a tool nobody offers", async () => {
		expect((await call("list_charts", "bad")).status).toBe(401);
		expect((await call("drop_everything", "identity")).status).toBe(404);
	});

	it("keep writes from viewers and only describe them on a dry run", async () => {
		expect((await call("generate_chart", "viewer-identity")).status).toBe(403);
		const dry = await call("generate_chart", "identity", { "heizen-dry-run": "1" });
		expect(await dry.json()).toEqual({ would_call: "generate_chart", arguments: { request: {} } });
	});
});

describe("foreignDatabase", () => {
	it("allows the organization's own database and refuses any other", async () => {
		const { foreignDatabase } = await import("../src/proxy");
		expect(foreignDatabase({ request: { database_id: 4 } }, 4)).toBe(false);
		expect(foreignDatabase({ request: { database_id: "4" } }, 4)).toBe(false);
		expect(foreignDatabase({ request: { database_id: 5 } }, 4)).toBe(true);
		expect(foreignDatabase({ request: { database_connection_id: 5 } }, 4)).toBe(true);
		expect(foreignDatabase({ request: { sql: "SELECT 1" } }, 4)).toBe(false);
	});
});

describe("read_guide", () => {
	it("is answered by the sidecar to any signed-in member, viewers included, without calling Superset", async () => {
		const before = seen.length;
		const response = await fetch(`${base}/heizen/tools/read_guide`, {
			method: "POST",
			headers: { authorization: "Bearer viewer-identity", "x-heizen-app-token": "t" },
			body: "{}",
		});
		expect(response.status).toBe(200);
		expect(((await response.json()) as { guide: string }).guide).toContain("Using Apache Superset");
		expect(seen).toHaveLength(before);
	});
});
