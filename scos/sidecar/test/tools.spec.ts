import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { changesData, TOOLS } from "../src/tools";

const manifest = JSON.parse(
	readFileSync(resolve(__dirname, "../../heizen-app.json"), "utf8"),
) as { tools: { name: string; writes: boolean }[] };

describe("tools", () => {
	it("are the ones the manifest declares, with the same idea of what writes", () => {
		const declared = Object.fromEntries(manifest.tools.map((t) => [t.name, t.writes]));
		expect(declared).toEqual(Object.fromEntries(Object.entries(TOOLS).map(([n, t]) => [n, t.writes])));
	});

	it("treat a tool nobody listed as one that changes data", () => {
		expect(changesData("drop_everything")).toBe(true);
		expect(changesData("list_charts")).toBe(false);
	});
});
