// Whether the web page of an installed app answers. After an update its services stay up, and that
// alone says little: a version that ran and gave nothing but errors was recorded as installed.
import { setTimeout as sleep } from 'node:timers/promises';
import * as m from '#lib/paraglide/messages.js';
import { healthCheck } from '#lib/server/apps/deploy-checks.js';
import { listContainers } from '#lib/server/docker/docker.js';
import { containerAddress } from '#lib/server/sites/container-sites.js';
import type { StoreTemplate } from '#lib/store.js';

export type Answer = { ok: boolean; status: number | null };

/**
 * Whether a page answers as well as it did before. Any answer but an error of the server says that
 * the program runs; that a page which was there is "not found" now is no success all the same. One
 * that asks for a login meanwhile is.
 */
export const asBefore = (before: Answer, now: Answer): boolean =>
	now.ok &&
	// (behind a login one cannot see it, but "not found" is another answer than "log in")
	!([401, 403].includes(before.status ?? 0) && [404, 410].includes(now.status ?? 0)) &&
	(before.status === null || before.status >= 400 || (now.status ?? 0) < 400 || now.status === 401);

/** Asks the page once or twice; null: the app has none. */
export async function pageAnswers(
	stack: string,
	web: StoreTemplate['web'],
	f: typeof fetch = fetch
): Promise<Answer | null> {
	if (!web) return null;
	const { ok, status } = await healthCheck(
		() =>
			listContainers(true).then((all) =>
				containerAddress(`${stack}/${web.service}`, web.port, all)
			),
		'/',
		1000,
		f,
		undefined,
		// any answer but an error of the server is one: a login, a redirect, "not found" at the root
		[[100, 499]]
	);
	return { ok, status };
}

/** How long the page of a new version may take: some change their data first. */
export const pageWait = { ms: 10 * 60_000, everyMs: 2000 };

/** Waits until the page answers as it did before the update; throws when it does not in time. */
export async function pageBack(
	before: Answer,
	ask: () => Promise<Answer | null> | undefined,
	emit: (line: string) => void,
	what = 'its page'
): Promise<void> {
	const until = performance.now() + pageWait.ms;
	for (let said = false; ; said = true) {
		const now = await ask();
		if (!now) return;
		if (asBefore(before, now)) return emit(`-- ${what} answers (${now.status})`);
		if (performance.now() >= until)
			throw new Error(
				now.status === null
					? m.store_update_silent()
					: m.store_update_page_error({ status: now.status })
			);
		if (!said) emit(`-- waiting until ${what} answers`);
		await sleep(pageWait.everyMs);
	}
}
