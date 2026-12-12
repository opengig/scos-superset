import { config, derive, deriveId } from "./config";
import { adapterPassword } from "./engine";
import type { Person } from "./people";
import { admin, query, SupersetError } from "./superset";
import { type OrgState, orgs, users, emails } from "./state";

interface Role {
	id: number;
	name: string;
	permission_ids: number[];
}
interface Pvm {
	id: number;
	permission: { name: string };
	view_menu: { name: string };
}

let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(work: () => Promise<T>): Promise<T> => {
	const run = queue.then(work, work);
	queue = run.catch(() => undefined);
	return run;
};

const username = (slug: string, sub: string) =>
	`u-${deriveId(`${slug}:${sub}`)}`;

const databaseName = (slug: string) => `Heizen: ${slug}`;

/** What Gamma holds is "consume what you were given"; the rest of what each role gets is below. */
const WRITES = /^can_(write|add|edit|delete|post|put|import|export|set_embedded|copy_dash|save_dash)\b/;
const HIDDEN_VIEWS = new Set(["Tag", "TagView", "Theme", "Themes"]);
const EDITORS_ALSO = [
	["can_read", "Dataset"],
	["can_write", "Dataset"],
	["can_read", "Database"],
	["can_post", "Dashboard"],
	["can_read", "ReportSchedule"],
	["can_write", "ReportSchedule"],
];
/** What an organization's admins hold beyond an editor: the Alerts & Reports page in the Manage menu. */
const ADMINS_ALSO = [
	["menu_access", "Manage"],
	["menu_access", "Alerts & Report"],
];

async function allPvms(): Promise<Pvm[]> {
	const found: Pvm[] = [];
	for (let page = 0; ; page++) {
		const batch = await admin<{ result: Pvm[] }>(
			"GET",
			`/api/v1/security/permissions-resources/?${query({ page, page_size: 100 })}`,
		);
		found.push(...batch.result);
		if (batch.result.length < 100) return found;
	}
}

const roles = () =>
	admin<{ result: Role[] }>(
		"GET",
		`/api/v1/security/roles/search/?${query({ page_size: 500 })}`,
	).then((r) => r.result);

async function role(name: string) {
	const hit = (await roles()).find((r) => r.name === name);
	if (hit) return hit.id;
	return (await admin<{ id: number }>("POST", "/api/v1/security/roles/", { name }))
		.id;
}

const settings = {
	expose_in_sqllab: true,
	allow_dml: false,
	allow_ctas: false,
	allow_cvas: false,
	allow_file_upload: false,
	allow_run_async: true,
	cache_timeout: 0,
};

async function grantPermissions(
	slug: string,
	org: OrgState & { adminsRoleId: number },
) {
	const [everyone, pvms] = await Promise.all([roles(), allPvms()]);
	const named = (name: string) => everyone.find((r) => r.name === name);
	const gamma = new Set(named("Gamma")?.permission_ids ?? []);
	const sqlLab = named("sql_lab")?.permission_ids ?? [];
	const pvm = new Map(pvms.map((p) => [p.id, p]));
	const label = `[${databaseName(slug)}]`;
	const own = pvms
		.filter(
			(p) =>
				p.view_menu.name.startsWith(label) &&
				/^(database|catalog|schema|datasource)_access$/.test(p.permission.name),
		)
		.map((p) => p.id);
	// Tags and themes are listed across every organization (a theme one org saves is offered to
	// every other), and each organization's look comes from configuration, so nobody is shown them.
	const shown = (id: number) => {
		const entry = pvm.get(id);
		return entry && !HIDDEN_VIEWS.has(entry.view_menu.name);
	};
	const readOnly = [...gamma].filter((id) => {
		const entry = pvm.get(id);
		return entry && shown(id) && !WRITES.test(entry.permission.name);
	});
	const extra = pvms
		.filter((p) =>
			EDITORS_ALSO.some(
				([permission, view]) =>
					p.permission.name === permission && p.view_menu.name === view,
			),
		)
		.map((p) => p.id);
	const adminsExtra = pvms
		.filter((p) =>
			ADMINS_ALSO.some(
				([permission, view]) =>
					p.permission.name === permission && p.view_menu.name === view,
			),
		)
		.map((p) => p.id);
	const set = (id: number, ids: number[]) =>
		admin("POST", `/api/v1/security/roles/${id}/permissions`, {
			permission_view_menu_ids: [...new Set(ids)],
		});
	await set(org.viewersRoleId, [...readOnly, ...own]);
	const editors = [...[...gamma].filter(shown), ...sqlLab, ...extra, ...own];
	await set(org.editorsRoleId, editors);
	await set(org.adminsRoleId, [...editors, ...adminsExtra]);
}

export const ensureOrg = (
	slug: string,
	installationId: string,
	name: string,
): Promise<OrgState> =>
	serial(async () => {
		const known = orgs.get(slug);
		if (
			known?.ready &&
			known.installationId === installationId &&
			known.adminsRoleId
		)
			return known;
		const editorsRoleId = await role(`${slug} editors`);
		const viewersRoleId = await role(`${slug} viewers`);
		const adminsRoleId = await role(`${slug} admins`);
		orgs.set(slug, {
			installationId,
			name,
			databaseId: 0,
			editorsRoleId,
			viewersRoleId,
			adminsRoleId,
			ready: false,
		});
		const label = databaseName(slug);
		const uri = `postgresql+psycopg2://${slug}:${adapterPassword(slug)}@${config.adapterHost}:${config.adapterPort}/heizen`;
		const existing = await admin<{ result: { id: number }[] }>(
			"GET",
			`/api/v1/database/?${query({ filters: [{ col: "database_name", opr: "eq", value: label }] })}`,
		);
		const databaseId =
			existing.result[0]?.id ??
			(
				await admin<{ id: number }>("POST", "/api/v1/database/", {
					database_name: label,
					sqlalchemy_uri: uri,
					...settings,
				})
			).id;
		if (existing.result[0]) {
			await admin("PUT", `/api/v1/database/${databaseId}`, {
				sqlalchemy_uri: uri,
				...settings,
			});
		}
		const org = {
			installationId,
			name,
			databaseId,
			editorsRoleId,
			viewersRoleId,
			adminsRoleId,
			ready: false,
		};
		await grantPermissions(slug, org);
		const done = { ...org, ready: true };
		orgs.set(slug, done);
		return done;
	});

export const reapplyPermissions = () =>
	serial(async () => {
		for (const [slug, org] of orgs.all()) {
			if (!org.ready) continue;
			// Settings that arrived after an organization was provisioned reach it at the next start.
			await admin("PUT", `/api/v1/database/${org.databaseId}`, settings);
			// Organizations provisioned before admins existed get their role here.
			const adminsRoleId = org.adminsRoleId ?? (await role(`${slug} admins`));
			orgs.set(slug, { ...org, adminsRoleId });
			await grantPermissions(slug, { ...org, adminsRoleId });
		}
	});

const ifPresent = async (
	method: string,
	path: string,
	body?: unknown,
): Promise<void> => {
	try {
		await admin(method, path, body);
	} catch (error) {
		if (!(error instanceof SupersetError) || error.status !== 404) throw error;
	}
};

const idsOf = async (path: string, filter: unknown) =>
	(
		await admin<{ result: { id: number }[] }>(
			"GET",
			`${path}?${query({ page_size: 1000, filters: [filter] })}`,
		)
	).result.map((row) => row.id);

/** What the organization built on its database goes with it: charts and their dashboards, then datasets. */
async function removeContent(databaseId: number) {
	const datasets = await idsOf("/api/v1/dataset/", {
		col: "database",
		opr: "rel_o_m",
		value: databaseId,
	});
	for (const dataset of datasets) {
		const charts = await idsOf("/api/v1/chart/", {
			col: "datasource_id",
			opr: "eq",
			value: dataset,
		});
		for (const chart of charts) {
			const detail = await admin<{
				result: { dashboards?: { id: number }[] };
			}>("GET", `/api/v1/chart/${chart}`).catch(() => null);
			for (const dashboard of detail?.result.dashboards ?? []) {
				await ifPresent("DELETE", `/api/v1/dashboard/${dashboard.id}`);
			}
			await ifPresent("DELETE", `/api/v1/chart/${chart}`);
		}
		await ifPresent("DELETE", `/api/v1/dataset/${dataset}`);
	}
}

export const removeOrg = (slug: string) =>
	serial(async () => {
		const org = orgs.get(slug);
		if (!org) return;
		if (org.databaseId) {
			await removeContent(org.databaseId);
			await ifPresent("DELETE", `/api/v1/database/${org.databaseId}`);
		}
		for (const name of users.of(slug)) {
			const id = await findUserId(name);
			if (id !== undefined) {
				await admin("PUT", `/api/v1/security/users/${id}`, {
					active: false,
					roles: [],
				});
			}
		}
		await ifPresent("DELETE", `/api/v1/security/roles/${org.editorsRoleId}`);
		await ifPresent("DELETE", `/api/v1/security/roles/${org.viewersRoleId}`);
		if (org.adminsRoleId)
			await ifPresent("DELETE", `/api/v1/security/roles/${org.adminsRoleId}`);
		users.removeOrg(slug);
		emails.removeOrg(slug);
		orgs.remove(slug);
	});

const findUserId = async (name: string) => {
	const found = await admin<{ result: { id: number }[] }>(
		"GET",
		`/api/v1/security/users/?${query({ filters: [{ col: "username", opr: "eq", value: name }] })}`,
	);
	return found.result[0]?.id;
};

/** Turn a user off and take its roles, as when an organization is removed. */
export const deactivateUser = (name: string): Promise<void> =>
	serial(async () => {
		const id = await findUserId(name);
		if (id !== undefined) {
			await admin("PUT", `/api/v1/security/users/${id}`, {
				active: false,
				roles: [],
			});
		}
	});

/** One Superset user per person per organization; its name is opaque, and it holds only that organization's role. */
export const ensureUser = (
	slug: string,
	sub: string,
	display: string,
	role: Person["role"],
): Promise<string> =>
	serial(async () => {
		const org = orgs.get(slug) as OrgState;
		const key = `${slug}:${sub}`;
		const name = username(slug, sub);
		const roleId =
			role === "viewer"
				? org.viewersRoleId
				: role === "admin"
					? (org.adminsRoleId ?? org.editorsRoleId)
					: org.editorsRoleId;
		const known = await findUserId(name);
		if (known === undefined) {
			await admin("POST", "/api/v1/security/users/", {
				username: name,
				first_name: display || "Member",
				last_name: `(${slug})`,
				email: `${name}@superset.invalid`,
				password: `${derive(`user:${name}`)}!Aa1`,
				active: true,
				roles: [roleId],
			});
		} else {
			await admin("PUT", `/api/v1/security/users/${known}`, {
				active: true,
				roles: [roleId],
			});
		}
		users.set(key, name);
		return name;
	});
