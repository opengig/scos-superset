import { beforeEach, describe, expect, it, vi } from "vitest";

const list = vi.fn();
vi.mock("../src/platform", () => ({
	backend: { forInstallation: () => ({ members: { list } }) },
}));
vi.mock("../src/provision", () => ({ ensureUser: vi.fn(), deactivateUser: vi.fn() }));
vi.mock("../src/state", () => ({
	users: { of: () => [], keyOf: () => undefined },
	emails: { set: vi.fn(), remove: vi.fn() },
	orgs: { get: (slug: string) => (slug === "acme" ? { installationId: "ins_1" } : undefined) },
}));

import { syncMembersSoon } from "../src/members";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("syncMembersSoon", () => {
	beforeEach(() => list.mockReset());

	it("runs again after a forced trigger that arrived while a sync was running", async () => {
		let release: (value: { total: number; members: [] }) => void = () => undefined;
		list.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
		list.mockResolvedValue({ total: 0, members: [] });

		syncMembersSoon("acme", true);
		syncMembersSoon("acme", true);
		expect(list).toHaveBeenCalledTimes(1);

		release({ total: 0, members: [] });
		await settle();
		await settle();
		expect(list).toHaveBeenCalledTimes(2);
	});

	it("drops an unforced trigger that arrives while a sync is running", async () => {
		let release: (value: { total: number; members: [] }) => void = () => undefined;
		list.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));

		syncMembersSoon("acme", true);
		syncMembersSoon("acme");
		release({ total: 0, members: [] });
		await settle();
		await settle();
		expect(list).toHaveBeenCalledTimes(1);
	});

	it("ignores an organization it does not know", () => {
		syncMembersSoon("nobody", true);
		expect(list).not.toHaveBeenCalled();
	});
});
