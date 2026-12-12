import { config } from "./config";

export class SupersetError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

interface Login {
	cookies: Map<string, string>;
	csrf: string;
}

let login: Login | null = null;

const jar = (cookies: Map<string, string>) =>
	[...cookies].map(([name, value]) => `${name}=${value}`).join("; ");

const absorb = (cookies: Map<string, string>, response: Response) => {
	for (const line of response.headers.getSetCookie()) {
		const [pair] = line.split(";");
		const at = (pair ?? "").indexOf("=");
		if (at > 0) cookies.set((pair as string).slice(0, at), (pair as string).slice(at + 1));
	}
};

const adminHeaders = { "x-heizen-user": config.adminUser };

async function signIn(): Promise<Login> {
	const cookies = new Map<string, string>();
	const response = await fetch(`${config.supersetUrl}/api/v1/security/csrf_token/`, {
		headers: adminHeaders,
	});
	if (!response.ok) {
		throw new SupersetError(response.status, `Superset sign-in: ${response.status}`);
	}
	absorb(cookies, response);
	const body = (await response.json()) as { result: string };
	return { cookies, csrf: body.result };
}

async function send(method: string, path: string, body: unknown, session: Login) {
	const response = await fetch(`${config.supersetUrl}${path}`, {
		method,
		headers: {
			...adminHeaders,
			"content-type": "application/json",
			cookie: jar(session.cookies),
			"x-csrftoken": session.csrf,
			referer: config.supersetUrl,
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	absorb(session.cookies, response);
	return { response, text: await response.text() };
}

export async function admin<T>(
	method: string,
	path: string,
	body?: unknown,
): Promise<T> {
	login ??= await signIn();
	let { response, text } = await send(method, path, body, login);
	if (response.status === 400 || response.status === 401) {
		login = await signIn();
		({ response, text } = await send(method, path, body, login));
	}
	if (!response.ok) {
		throw new SupersetError(
			response.status,
			`Superset ${method} ${path}: ${response.status} ${text.slice(0, 200)}`,
		);
	}
	return (text ? JSON.parse(text) : null) as T;
}

/** Rison, the encoding Superset's list routes take their `q` argument in. */
export const rison = (value: unknown): string => {
	if (value === null) return "!n";
	if (typeof value === "boolean") return value ? "!t" : "!f";
	if (typeof value === "number") return String(value);
	if (typeof value === "string") {
		return `'${value.replace(/!/g, "!!").replace(/'/g, "!'")}'`;
	}
	if (Array.isArray(value)) return `!(${value.map(rison).join(",")})`;
	const entries = Object.entries(value as Record<string, unknown>);
	return `(${entries.map(([k, v]) => `${k}:${rison(v)}`).join(",")})`;
};

export const query = (value: unknown) => `q=${encodeURIComponent(rison(value))}`;
