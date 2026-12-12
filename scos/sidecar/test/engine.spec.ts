import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { derive } from "../src/config";
import { signedUser } from "../src/engine";

const name = `u-${"a".repeat(32)}`;
const sign = (value: string) =>
	createHmac("sha256", derive("adapter-sign")).update(value).digest("hex").slice(0, 32);
const comment = (user: string, sig: string) => `/* heizen user=${user} sig=${sig} */\nSELECT 1`;

describe("signedUser", () => {
	it("names the user a signed leading comment carries", () => {
		expect(signedUser(comment(name, sign(name)))).toBe(name);
	});

	it("refuses a comment signed for another user", () => {
		const other = `u-${"b".repeat(32)}`;
		expect(signedUser(comment(name, sign(other)))).toBeNull();
	});

	it("refuses a comment nobody signed", () => {
		expect(signedUser(comment(name, "0".repeat(32)))).toBeNull();
	});

	it("reads only the leading comment, so a forged one inside the query counts for nothing", () => {
		const forged = `SELECT 1 /* heizen user=${name} sig=${sign(name)} */`;
		expect(signedUser(forged)).toBeNull();
		expect(signedUser(`-- hi\n${comment(name, sign(name))}`)).toBeNull();
	});

	it("refuses a query with no comment", () => {
		expect(signedUser("SELECT 1")).toBeNull();
	});

	it("refuses a username that is not one of ours", () => {
		expect(signedUser(comment("admin", sign("admin")))).toBeNull();
	});
});
