import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { derive } from "../src/config";
import { answerOf, replyOf, ToolFailure, tokenFor } from "../src/mcp";

describe("tokenFor", () => {
	it("is an HS256 token for the person, signed with the derived secret", () => {
		const [head, claims, signature] = tokenFor("u-1", 1_000_000).split(".") as [string, string, string];
		expect(JSON.parse(Buffer.from(head, "base64url").toString())).toEqual({ alg: "HS256", typ: "JWT" });
		expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
			sub: "u-1",
			iss: "heizen-sidecar",
			aud: "superset-mcp",
			exp: 1060,
		});
		const expected = createHmac("sha256", derive("mcp-jwt")).update(`${head}.${claims}`).digest("base64url");
		expect(signature).toBe(expected);
	});
});

describe("replyOf", () => {
	it("skips log notifications and returns the reply to the call", () => {
		const stream = [
			'data: {"method":"notifications/message","jsonrpc":"2.0"}',
			'data: {"jsonrpc":"2.0","id":1,"result":{"content":[]}}',
		].join("\n");
		expect(replyOf(stream, 1)).toEqual({ jsonrpc: "2.0", id: 1, result: { content: [] } });
		expect(replyOf(stream, 2)).toBeNull();
	});
});

describe("answerOf", () => {
	it("parses a JSON answer", () => {
		expect(answerOf('{"count":1}')).toEqual({ count: 1 });
	});

	it("turns Superset's two failure shapes into a failure", () => {
		expect(() => answerOf("Error: Error calling tool 'x': nope")).toThrow(ToolFailure);
		expect(() => answerOf('{"error":"not found","error_type":"not_found"}')).toThrow("not found");
	});

	it("keeps text that is not JSON", () => {
		expect(answerOf("plain")).toBe("plain");
	});
});
