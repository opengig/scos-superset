import { type Acting, backend } from "./platform";
import { users } from "./state";

export interface Person {
	slug: string;
	sub: string;
	role: "viewer" | "editor" | "admin";
	acting: Acting;
	expiresAt: number;
}

const people = new Map<string, Person>();

export const keyOf = (slug: string, sub: string) => `${slug}:${sub}`;
export function hold(
	slug: string,
	sub: string,
	role: Person["role"],
	appToken: string,
	expiresAt: number,
) {
	const person = {
		slug,
		sub,
		role,
		acting: backend.onBehalfOf(appToken),
		expiresAt,
	};
	people.set(keyOf(slug, sub), person);
	return person;
}

export const live = (key: string) => {
	const person = people.get(key);
	return person && person.expiresAt > Date.now() ? person : null;
};

export function personOfUsername(slug: string, username: string) {
	const key = users.keyOf(username);
	return key?.startsWith(`${slug}:`) ? live(key) : null;
}
