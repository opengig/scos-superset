import { backend } from "./platform";
import { deactivateUser, ensureUser } from "./provision";
import { emails, orgs, users } from "./state";

export interface Member {
	id: string;
	name: string;
	email: string;
	role: "viewer" | "editor" | "admin";
	disabled: boolean;
}

export interface MemberSource {
	list(query: {
		limit: number;
		offset: number;
	}): Promise<{ total: number; members: Member[] }>;
}

interface Deps {
	ensureUser: typeof ensureUser;
	deactivateUser: typeof deactivateUser;
	setEmail: (key: string, email: string) => void;
	knownUsers: (slug: string) => { name: string; sub: string }[];
}

const PAGE = 200;
/** An organization this large is read in part, and nobody is deactivated on a partial read. */
const MAX_MEMBERS = 5000;

const defaults: Deps = {
	ensureUser,
	deactivateUser,
	setEmail: (key, email) => emails.set(key, email),
	knownUsers: (slug) =>
		users
			.of(slug)
			.flatMap((name) => {
				const key = users.keyOf(name);
				return key ? [{ name, sub: key.slice(slug.length + 1) }] : [];
			}),
};

/**
 * Make a Superset user for every member of the organization, and turn off the users of
 * anyone who is gone or turned off, so owner pickers list everyone and an alert can reach
 * an owner who has never opened Superset. `null` when the installation was not approved to
 * read members (its manifest's `requires.members`): people are then made as they sign in.
 */
export async function syncMembers(
	slug: string,
	source: MemberSource,
	deps: Deps = defaults,
): Promise<{ made: number; turnedOff: number } | null> {
	const active = new Set<string>();
	let made = 0;
	let offset = 0;
	let total = 0;
	try {
		do {
			const page = await source.list({ limit: PAGE, offset });
			total = page.total;
			for (const member of page.members) {
				if (member.disabled) continue;
				active.add(member.id);
				await deps.ensureUser(
					slug,
					member.id,
					member.name || member.email,
					member.role,
				);
				deps.setEmail(`${slug}:${member.id}`, member.email);
				made++;
			}
			offset += PAGE;
			if (page.members.length === 0) break;
		} while (offset < Math.min(total, MAX_MEMBERS));
	} catch (error) {
		if ((error as { status?: number }).status === 403) return null;
		throw error;
	}
	let turnedOff = 0;
	if (total <= MAX_MEMBERS) {
		for (const known of deps.knownUsers(slug)) {
			if (active.has(known.sub)) continue;
			await deps.deactivateUser(known.name);
			turnedOff++;
		}
	}
	return { made, turnedOff };
}

const EVERY = 10 * 60_000;
const lastRun = new Map<string, number>();
const running = new Set<string>();

/** In the background, and at most every ten minutes for an organization. */
export function syncMembersSoon(slug: string, force = false) {
	const org = orgs.get(slug);
	if (!org || running.has(slug)) return;
	if (!force && Date.now() - (lastRun.get(slug) ?? 0) < EVERY) return;
	running.add(slug);
	lastRun.set(slug, Date.now());
	syncMembers(slug, backend.forInstallation(org.installationId).members)
		.catch((error) => {
			lastRun.delete(slug);
			console.error(`members of ${slug} not synced`, error);
		})
		.finally(() => running.delete(slug));
}
