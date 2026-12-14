import { describe, expect, it, vi } from "vitest";

vi.mock("../src/platform", () => ({ backend: {} }));
vi.mock("../src/provision", () => ({ ensureUser: vi.fn(), deactivateUser: vi.fn() }));
vi.mock("../src/state", () => ({
	users: { of: () => [], keyOf: () => undefined },
	emails: { set: vi.fn(), remove: vi.fn() },
	orgs: { get: () => undefined },
}));

import { type Member, syncMembers } from "../src/members";

const member = (id: string, over: Partial<Member> = {}): Member => ({
	id,
	name: `Person ${id}`,
	email: `${id}@acme.test`,
	role: "viewer",
	disabled: false,
	...over,
});

const setup = (everyone: Member[], known: { name: string; sub: string }[] = []) => {
	const ensureUser = vi.fn(async () => "u-x");
	const deactivateUser = vi.fn(async () => undefined);
	const setEmail = vi.fn();
	const removeEmail = vi.fn();
	const list = vi.fn(async ({ limit, offset }: { limit: number; offset: number }) => ({
		total: everyone.length,
		members: everyone.slice(offset, offset + limit),
	}));
	const deps = { ensureUser, deactivateUser, setEmail, removeEmail, knownUsers: () => known };
	return { deps, list, ensureUser, deactivateUser, setEmail, removeEmail };
};

describe("syncMembers", () => {
	it("makes a user and records an address for each member, with their role", async () => {
		const s = setup([member("a", { role: "admin" }), member("b")]);
		expect(await syncMembers("acme", { list: s.list }, s.deps)).toEqual({ made: 2, turnedOff: 0 });
		expect(s.ensureUser).toHaveBeenCalledWith("acme", "a", "Person a", "admin");
		expect(s.ensureUser).toHaveBeenCalledWith("acme", "b", "Person b", "viewer");
		expect(s.setEmail).toHaveBeenCalledWith("acme:a", "a@acme.test");
	});

	it("reads every page", async () => {
		const many = Array.from({ length: 450 }, (_, i) => member(`m${i}`));
		const s = setup(many);
		expect((await syncMembers("acme", { list: s.list }, s.deps))?.made).toBe(450);
		expect(s.list).toHaveBeenCalledTimes(3);
	});

	it("skips a member who is turned off and turns off users of people gone or disabled", async () => {
		const s = setup(
			[member("a"), member("b", { disabled: true })],
			[
				{ name: "u-a", sub: "a" },
				{ name: "u-b", sub: "b" },
				{ name: "u-gone", sub: "gone" },
			],
		);
		expect(await syncMembers("acme", { list: s.list }, s.deps)).toEqual({ made: 1, turnedOff: 2 });
		expect(s.deactivateUser.mock.calls.map((c) => c[0])).toEqual(["u-b", "u-gone"]);
		expect(s.ensureUser).toHaveBeenCalledTimes(1);
		expect(s.removeEmail.mock.calls.map((c) => c[0])).toEqual(["acme:b", "acme:gone"]);
	});

	it("changes nothing when a later page is refused", async () => {
		const s = setup([], [{ name: "u-gone", sub: "gone" }]);
		const many = Array.from({ length: 450 }, (_, i) => member(`m${i}`));
		const list = vi.fn(async ({ offset }: { offset: number }) => {
			if (offset >= 200) throw Object.assign(new Error("not approved"), { status: 403 });
			return { total: many.length, members: many.slice(offset, offset + 200) };
		});
		expect(await syncMembers("acme", { list }, s.deps)).toBeNull();
		expect(s.ensureUser).not.toHaveBeenCalled();
		expect(s.setEmail).not.toHaveBeenCalled();
		expect(s.deactivateUser).not.toHaveBeenCalled();
	});

	it("does nothing, and says so, when the install was not approved to read members", async () => {
		const s = setup([]);
		const refused = vi.fn(async () => {
			throw Object.assign(new Error("not approved"), { status: 403 });
		});
		expect(await syncMembers("acme", { list: refused }, s.deps)).toBeNull();
		expect(s.ensureUser).not.toHaveBeenCalled();
		expect(s.deactivateUser).not.toHaveBeenCalled();
	});

	it("lets any other failure through, and turns nobody off on a failed read", async () => {
		const s = setup([], [{ name: "u-a", sub: "a" }]);
		const down = vi.fn(async () => {
			throw Object.assign(new Error("down"), { status: 502 });
		});
		await expect(syncMembers("acme", { list: down }, s.deps)).rejects.toThrow("down");
		expect(s.deactivateUser).not.toHaveBeenCalled();
	});
});
