import { randomBytes } from "node:crypto";
import http from "node:http";
import { bootstrapPage, bridgeScript } from "./bridge";
import { config } from "./config";
import { withLinks } from "./links";
import { callTool, ToolFailure } from "./mcp";
import { GUIDE } from "./guide";
import { hold, keyOf, live, type Person } from "./people";
import { backend } from "./platform";
import { alertNotify } from "./reports";
import { syncMembersSoon } from "./members";
import { ensureOrg, ensureUser, removeOrg } from "./provision";
import { emails } from "./state";
import { TOOLS, changesData } from "./tools";

const COOKIE = "hx_superset";
const MAX_TOKEN_MS = 15 * 60_000;

interface Session {
	key: string;
	username: string;
	at: number;
}

const sessions = new Map<string, Session>();

const cookieOf = (request: http.IncomingMessage) =>
	/(?:^|;\s*)hx_superset=([\w-]+)/.exec(request.headers.cookie ?? "")?.[1];

const MAX_BODY_BYTES = 1024 * 1024;

class HttpError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

const readBody = async (request: http.IncomingMessage) => {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of request) {
		size += (chunk as Buffer).length;
		if (size > MAX_BODY_BYTES) throw new HttpError(413, "Body too large.");
		chunks.push(chunk as Buffer);
	}
	return Buffer.concat(chunks).toString("utf8");
};

const readJson = async <T>(request: http.IncomingMessage, empty: T): Promise<T> => {
	const raw = await readBody(request);
	if (!raw) return empty;
	try {
		return JSON.parse(raw) as T;
	} catch {
		throw new HttpError(400, "Not JSON.");
	}
};

const json = (
	response: http.ServerResponse,
	status: number,
	body: unknown,
	headers: Record<string, string> = {},
) => {
	response.writeHead(status, {
		"content-type": "application/json",
		...headers,
	});
	response.end(JSON.stringify(body));
};

const DATABASE_ARGUMENTS = ["database_id", "database_connection_id"];

/** A tool may name only the organization's own database; Superset would otherwise try whatever id it is given. */
export function foreignDatabase(
	args: Record<string, unknown>,
	own: number,
): boolean {
	const request = (args.request ?? args) as Record<string, unknown>;
	return DATABASE_ARGUMENTS.some(
		(name) => request[name] !== undefined && Number(request[name]) !== own,
	);
}

export const refusal = (fetchDest: string | undefined): string | null =>
	fetchDest === "document" ? "Open Superset from Heizen." : null;

const frameAncestors = `frame-ancestors ${new URL(config.consoleUrl).origin}`;

const withFrameAncestors = (csp: unknown) => {
	if (typeof csp !== "string") return frameAncestors;
	return /(^|;)\s*frame-ancestors\b/i.test(csp)
		? csp.replace(/(^|;)\s*frame-ancestors\b[^;]*/i, `$1 ${frameAncestors}`)
		: `${csp}; ${frameAncestors}`;
};

const usernameOf = (claims: {
	org: string;
	sub: string;
	role: Person["role"];
	name?: string | null;
	email?: string | null;
}) =>
	ensureUser(
		claims.org,
		claims.sub,
		claims.name ?? claims.email ?? "Member",
		claims.role,
	);

async function handshake(
	request: http.IncomingMessage,
	response: http.ServerResponse,
) {
	const body = await readJson<{
		token?: string;
		identity_token?: string;
		expires_at?: string;
	}>(request, {});
	if (!body.token || !body.identity_token) {
		return json(response, 400, {
			detail: "A token and an identity token are required.",
		});
	}
	try {
		const claims = await backend.verifyIdentity(body.identity_token);
		const expiresAt = Math.min(
			new Date(body.expires_at ?? 0).getTime() || 0,
			Date.now() + MAX_TOKEN_MS,
		);
		const person = hold(
			claims.org,
			claims.sub,
			claims.role,
			body.token,
			expiresAt,
		);
		await person.acting.objectTypes.list();
		await ensureOrg(claims.org, claims.installation, claims.org);
		syncMembersSoon(claims.org);
		const key = keyOf(claims.org, claims.sub);
		if (claims.email) emails.set(key, claims.email);
		const existing = sessions.get(cookieOf(request) ?? "");
		const fresh =
			existing?.key === key && Date.now() - existing.at < 3_600_000;
		if (fresh) return json(response, 200, { created: false });
		const username = await usernameOf(claims);
		const id = randomBytes(24).toString("base64url");
		sessions.set(id, { key, username, at: Date.now() });
		const secure = config.consoleUrl.startsWith("https") ? "; Secure" : "";
		return json(
			response,
			200,
			{ created: true },
			{
				"set-cookie": `${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax${secure}`,
			},
		);
	} catch (error) {
		const status = (error as { status?: number }).status ?? 500;
		return json(response, status === 401 ? 401 : 502, {
			detail: (error as Error).message,
		});
	}
}

async function webhook(
	request: http.IncomingMessage,
	response: http.ServerResponse,
) {
	const raw = await readBody(request);
	const delivery = await backend.readWebhook(
		raw,
		request.headers["heizen-signature"] as string | undefined,
	);
	if (!delivery) return json(response, 401, { detail: "Unsigned." });
	try {
		if (
			delivery.event === "installation.created" ||
			delivery.event === "installation.updated"
		) {
			const info = delivery.data;
			if (info.disabled) await removeOrg(info.org.slug);
			else {
				await ensureOrg(info.org.slug, info.installation_id, info.org.name);
				syncMembersSoon(info.org.slug, true);
			}
		} else if (delivery.event === "installation.removed") {
			await removeOrg(delivery.data.org.slug);
			backend.forget(delivery.installation);
		}
	} catch (error) {
		return json(response, 500, { detail: (error as Error).message });
	}
	return json(response, 200, { ok: true });
}

const TOOL_PATH = /^\/heizen\/tools\/([a-z_]+)$/;

async function runTool(
	request: http.IncomingMessage,
	response: http.ServerResponse,
	tool: string,
) {
	const identity = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1];
	const appToken = request.headers["x-heizen-app-token"];
	if (!identity || typeof appToken !== "string") {
		return json(response, 401, { detail: "Tools run as a person." });
	}
	const claims = await backend.verifyIdentity(identity).catch(() => null);
	if (!claims) return json(response, 401, { detail: "Not a valid identity." });
	if (!TOOLS[tool]) return json(response, 404, { detail: `No tool ${tool}.` });
	if (tool === "read_guide") return json(response, 200, { guide: GUIDE });
	const writes = changesData(tool);
	if (writes && claims.role === "viewer") {
		return json(response, 403, {
			detail: `${tool} changes data, which needs the editor role.`,
		});
	}
	const args = await readJson<Record<string, unknown>>(request, {});
	if (writes && request.headers["heizen-dry-run"] === "1") {
		return json(response, 200, { would_call: tool, arguments: args });
	}
	hold(
		claims.org,
		claims.sub,
		claims.role,
		appToken,
		Date.now() + MAX_TOKEN_MS - 60_000,
	);
	const org = await ensureOrg(claims.org, claims.installation, claims.org);
	if (foreignDatabase(args, org.databaseId)) {
		return json(response, 403, {
			detail: "That database is not this organization's.",
		});
	}
	const username = await usernameOf(claims);
	try {
		const result = await callTool(username, tool, args);
		return json(response, 200, withLinks(result, claims.org));
	} catch (error) {
		if (error instanceof ToolFailure) {
			return json(response, 400, { detail: error.message });
		}
		throw error;
	}
}

const withoutOurCookie = (cookie: string | undefined) =>
	(cookie ?? "")
		.split(/;\s*/)
		.filter((part) => part && !part.startsWith(`${COOKIE}=`))
		.join("; ");

function forward(
	request: http.IncomingMessage,
	response: http.ServerResponse,
	session: Session,
) {
	const target = new URL(request.url ?? "/", config.supersetUrl);
	const headers = { ...request.headers };
	for (const name of Object.keys(headers)) {
		if (name.startsWith("x-forwarded-") || name === "x-heizen-user") {
			delete headers[name];
		}
	}
	const cookie = withoutOurCookie(request.headers.cookie);
	if (cookie) headers.cookie = cookie;
	else delete headers.cookie;
	headers["accept-encoding"] = "identity";
	headers["x-forwarded-host"] = request.headers.host;
	headers["x-forwarded-proto"] = config.consoleUrl.startsWith("https")
		? "https"
		: "http";
	headers.host = target.host;
	headers["x-heizen-user"] = session.username;
	const upstream = http.request(
		target,
		{ method: request.method, headers },
		(reply) => {
			const out = { ...reply.headers };
			delete out["x-frame-options"];
			out["content-security-policy"] = withFrameAncestors(
				out["content-security-policy"],
			);
			const type = String(out["content-type"] ?? "");
			if (!type.includes("text/html")) {
				if (type.includes("text/event-stream")) out["x-accel-buffering"] = "no";
				response.writeHead(reply.statusCode ?? 502, out);
				reply.pipe(response);
				return;
			}
			const chunks: Buffer[] = [];
			reply.on("data", (c: Buffer) => chunks.push(c));
			reply.on("end", () => {
				const html = Buffer.concat(chunks)
					.toString("utf8")
					.replace("</head>", '<script src="/_hx/bridge.js"></script></head>');
				out["content-length"] = String(Buffer.byteLength(html));
				response.writeHead(reply.statusCode ?? 502, out);
				response.end(html);
			});
		},
	);
	upstream.on("error", (error) =>
		json(response, 502, {
			detail: `Superset is unreachable: ${error.message}`,
		}),
	);
	request.pipe(upstream);
}

export function startProxy(port: number) {
	return http
		.createServer(async (request, response) => {
			const path = (request.url ?? "/").split("?")[0] as string;
			try {
				if (request.method === "POST" && path === "/heizen/webhook")
					return await webhook(request, response);
				if (request.method === "POST" && path === "/heizen/alert-notify") {
					const raw = await readBody(request);
					const reply = await alertNotify(
						raw,
						request.headers["x-heizen-signature"] as string | undefined,
					);
					return json(response, reply.status, reply.body);
				}
				const tool = TOOL_PATH.exec(path)?.[1];
				if (request.method === "POST" && tool)
					return await runTool(request, response, tool);
				if (path === "/_hx/bridge.js") {
					response.writeHead(200, {
						"content-type": "text/javascript",
						"cache-control": "no-store",
					});
					return response.end(bridgeScript(new URL(config.consoleUrl).origin));
				}
				if (request.method === "POST" && path === "/_hx/session")
					return await handshake(request, response);
				const session = sessions.get(cookieOf(request) ?? "");
				if (!session || !live(session.key)) {
					if (request.headers.accept?.includes("text/html")) {
						response.writeHead(200, {
							"content-type": "text/html",
							"content-security-policy": `default-src 'self' 'unsafe-inline'; ${frameAncestors}`,
							"cache-control": "no-store",
						});
						return response.end(bootstrapPage);
					}
					return json(response, 401, { detail: "Open Superset from Heizen." });
				}
				const refused = refusal(
					request.headers["sec-fetch-dest"] as string | undefined,
				);
				if (refused) return json(response, 403, { detail: refused });
				forward(request, response, session);
			} catch (error) {
				if (!response.headersSent) {
					const status = error instanceof HttpError ? error.status : 500;
					json(response, status, { detail: (error as Error).message });
				}
			}
		})
		.listen(port);
}
