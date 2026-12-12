import { createHmac } from "node:crypto";
import { config, derive } from "./config";

export class ToolFailure extends Error {}

const b64 = (value: object | Buffer) =>
	(Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value))).toString(
		"base64url",
	);

/** Superset's MCP service trusts a token whose `sub` is a Superset username and applies that user's roles. */
export function tokenFor(username: string, now = Date.now()): string {
	const head = b64({ alg: "HS256", typ: "JWT" });
	const claims = b64({
		sub: username,
		iss: "heizen-sidecar",
		aud: "superset-mcp",
		exp: Math.floor(now / 1000) + 60,
	});
	const signature = createHmac("sha256", derive("mcp-jwt"))
		.update(`${head}.${claims}`)
		.digest();
	return `${head}.${claims}.${b64(signature)}`;
}

interface Reply {
	result?: { isError?: boolean; content?: { type: string; text?: string }[] };
	error?: { message: string };
}

/** The reply to `id` out of an event stream that also carries log notifications. */
export function replyOf(stream: string, id: number): Reply | null {
	for (const line of stream.split("\n")) {
		if (!line.startsWith("data:")) continue;
		try {
			const message = JSON.parse(line.slice(5)) as Reply & { id?: number };
			if (message.id === id) return message;
		} catch {}
	}
	return null;
}

/** A tool answers in JSON text; a failure is `Error: …` or `{error, error_type}`, never `isError`. */
export function answerOf(text: string): unknown {
	if (/^Error:/.test(text)) throw new ToolFailure(text.replace(/^Error:\s*/, ""));
	let data: unknown = text;
	try {
		data = JSON.parse(text);
	} catch {
		return text;
	}
	const failure = (data as { error?: unknown; error_type?: unknown } | null) ?? {};
	if (typeof failure.error === "string" && typeof failure.error_type === "string") {
		throw new ToolFailure(failure.error);
	}
	return data;
}

export async function callTool(
	username: string,
	tool: string,
	args: Record<string, unknown>,
): Promise<unknown> {
	const response = await fetch(`${config.mcpUrl}/mcp`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			authorization: `Bearer ${tokenFor(username)}`,
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name: tool, arguments: args },
		}),
	});
	const text = await response.text();
	if (!response.ok) {
		throw new Error(`Superset MCP: ${response.status} ${text.slice(0, 200)}`);
	}
	const reply = replyOf(text, 1);
	if (reply?.error) throw new ToolFailure(reply.error.message);
	const content = reply?.result?.content?.find((c) => c.type === "text")?.text ?? "";
	if (reply?.result?.isError) throw new ToolFailure(content || `${tool} failed.`);
	return answerOf(content);
}
