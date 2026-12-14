import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import pg from "pg";
import { config } from "./config";

export interface OrgState {
	installationId: string;
	name: string;
	databaseId: number;
	editorsRoleId: number;
	viewersRoleId: number;
	/** Absent in state written before organizations had admins; filled in at the next start. */
	adminsRoleId?: number;
	ready: boolean;
}

interface Shape {
	orgs: Record<string, OrgState>;
	users: Record<string, string>;
	/** Each person's address as the platform last named it, so an alert can tell its owner. */
	emails: Record<string, string>;
}

const current: Shape = existsSync(config.stateFile)
	? (JSON.parse(readFileSync(config.stateFile, "utf8")) as Shape)
	: { orgs: {}, users: {}, emails: {} };

current.users ??= {};
current.emails ??= {};

export const orgs = {
	get: (slug: string) => current.orgs[slug],
	all: () => Object.entries(current.orgs),
	set(slug: string, value: OrgState) {
		current.orgs[slug] = value;
		persist();
	},
	remove(slug: string) {
		delete current.orgs[slug];
		persist();
	},
};

const keyByUsername = new Map<string, string>();
const indexUsers = () => {
	keyByUsername.clear();
	for (const [key, username] of Object.entries(current.users)) {
		keyByUsername.set(username, key);
	}
};
indexUsers();

/**
 * On the Apps Platform a built service has no volume, so with `DATABASE_URL` set the state
 * lives in the app's Postgres, as one row; the file is only for local runs and is read once
 * to move an earlier installation over.
 */
const pool = config.databaseUrl
	? new pg.Pool({ connectionString: config.databaseUrl, max: 2 })
	: null;

export async function loadState(): Promise<void> {
	if (!pool) return;
	await pool.query(
		"CREATE TABLE IF NOT EXISTS sidecar_state (id int PRIMARY KEY, data jsonb NOT NULL)",
	);
	const { rows } = await pool.query("SELECT data FROM sidecar_state WHERE id = 1");
	if (rows[0]) {
		const stored = rows[0].data as Shape;
		current.orgs = stored.orgs ?? {};
		current.users = stored.users ?? {};
		current.emails = stored.emails ?? {};
		indexUsers();
	} else if (Object.keys(current.orgs).length) {
		await save();
	}
}

let writing: Promise<unknown> = Promise.resolve();
const save = () => {
	const body = JSON.stringify(current);
	writing = writing
		.then(() =>
			pool?.query(
				"INSERT INTO sidecar_state (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data",
				[body],
			),
		)
		.catch((error) => console.error("state not saved", error));
	return writing;
};

export const users = {
	get: (key: string) => current.users[key],
	keyOf: (username: string) => keyByUsername.get(username),
	set(key: string, username: string) {
		current.users[key] = username;
		keyByUsername.set(username, key);
		persist();
	},
	of: (slug: string) =>
		Object.entries(current.users)
			.filter(([key]) => key.startsWith(`${slug}:`))
			.map(([, username]) => username),
	removeOrg(slug: string) {
		for (const [key, username] of Object.entries(current.users)) {
			if (!key.startsWith(`${slug}:`)) continue;
			delete current.users[key];
			keyByUsername.delete(username);
		}
		persist();
	},
};

export const emails = {
	get: (key: string) => current.emails[key],
	set(key: string, email: string) {
		if (current.emails[key] === email) return;
		current.emails[key] = email;
		persist();
	},
	remove(key: string) {
		if (!(key in current.emails)) return;
		delete current.emails[key];
		persist();
	},
	removeOrg(slug: string) {
		for (const key of Object.keys(current.emails))
			if (key.startsWith(`${slug}:`)) delete current.emails[key];
		persist();
	},
};

function persist() {
	if (pool) {
		void save();
		return;
	}
	const temp = `${config.stateFile}.tmp`;
	writeFileSync(temp, JSON.stringify(current, null, "\t"));
	renameSync(temp, config.stateFile);
}
