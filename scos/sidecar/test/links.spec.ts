import { describe, expect, it } from "vitest";
import { config } from "../src/config";
import { consoleLink, withLinks } from "../src/links";

describe("withLinks", () => {
	it("turns Superset's own addresses into links inside the console's frame", () => {
		const answer = withLinks(
			{ dashboards: [{ id: 1, url: `${config.supersetUrl}/superset/dashboard/1/` }], note: `see ${config.supersetUrl}/x` },
			"acme",
		) as { dashboards: { url: string }[]; note: string };
		expect(answer.dashboards[0]?.url).toBe(consoleLink("acme", "/superset/dashboard/1/"));
		expect(answer.note).toBe(`see ${config.supersetUrl}/x`);
	});

	it("leaves another host's address alone", () => {
		expect(withLinks("https://example.com/a", "acme")).toBe("https://example.com/a");
	});
});

describe("bridge script", () => {
	it("keeps this origin's links and window.open in the frame", async () => {
		const { bridgeScript } = await import("../src/bridge");
		const script = bridgeScript("http://localhost:3000");
		expect(script).toContain('closest("a[target=_blank]")');
		expect(script).toContain("window.open = ");
		expect(() => new Function(script)).not.toThrow();
	});
});
