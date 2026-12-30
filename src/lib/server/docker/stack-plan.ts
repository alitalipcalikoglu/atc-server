// What a stack is to look like once it is up, read from its file as compose resolves it.
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { type Db, getDb } from '#lib/server/db/index.js';
import { stack } from '#lib/server/db/schema.js';
import { serviceCopies } from '#lib/server/store/compose-import.js';

export type StackPlan = {
	/** How many containers each service has. */
	copies: Map<string, number>;
	/** The services that never end by themselves: one that did, even well, is not there any more. */
	lasting: Set<string>;
};

type Part = {
	restart?: unknown;
	ports?: unknown;
	expose?: unknown;
	depends_on?: Record<string, { condition?: unknown } | null>;
};
const filled = (v: unknown): boolean => Array.isArray(v) && v.length > 0;

/**
 * A service somebody connects to (it publishes or exposes a port), or one that is to be started
 * again however it ended, is meant to stay. One another service waits for to end has a work that ends.
 */
export function stackPlan(config: string): StackPlan {
	const services = Object.entries(
		(JSON.parse(config) as { services?: Record<string, Part> }).services ?? {}
	);
	const ends = new Set(
		services.flatMap(([, s]) =>
			Object.entries(s.depends_on ?? {})
				.filter(([, d]) => d?.condition === 'service_completed_successfully')
				.map(([name]) => name)
		)
	);
	const lasting = services
		.filter(
			([name, s]) =>
				!ends.has(name) &&
				(filled(s.ports) ||
					filled(s.expose) ||
					s.restart === 'always' ||
					s.restart === 'unless-stopped')
		)
		.map(([name]) => name);
	return { copies: serviceCopies(config), lasting: new Set(lasting) };
}

const kept = z.record(z.string(), z.number());

/** Keeps what the last start was checked against, for the pages that show the stack later. */
export function keepCopies(name: string, copies: Map<string, number>, db: Db = getDb()): void {
	db.update(stack)
		.set({
			copies: JSON.stringify(Object.fromEntries(copies)),
			copiesAt: new Date().toISOString()
		})
		.where(eq(stack.name, name))
		.run();
}

/**
 * How many containers each service of a stack is to have; null: not known. Containers made after the
 * panel looked (somebody ran compose by hand) may be of another file: then nothing is claimed.
 */
export function keptCopies(
	row: Pick<typeof stack.$inferSelect, 'copies' | 'copiesAt'> | undefined,
	containers: readonly { created: string }[]
): Record<string, number> | null {
	if (!row?.copies || !row.copiesAt) return null;
	const at = Date.parse(row.copiesAt);
	if (containers.some((c) => Date.parse(c.created) > at)) return null;
	return kept.parse(JSON.parse(row.copies));
}
