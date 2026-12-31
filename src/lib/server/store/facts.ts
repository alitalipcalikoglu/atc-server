// How an installed app stands, each thing by itself: its containers, what their health checks say,
// its page asked from this server, and its address asked the way a visitor comes.
import { type Db, getDb } from '#lib/server/db/index.js';
import { shownContainers } from '#lib/server/docker/docker.js';
import { keptCopies } from '#lib/server/docker/stack-plan.js';
import { listStacks } from '#lib/server/docker/stacks.js';
import { askHttp, containerAddress, leadsHere } from '#lib/server/sites/container-sites.js';
import { mapLimit } from '#lib/shared/limit.js';
import { type InstallRow, stillWanted } from '#lib/server/store/store.js';
import { findTemplate, templateRef } from '#lib/server/store/templates.js';
import { siteAnswers, webNow } from '#lib/server/store/web-target.js';
import type { StoreFacts, StoreSource } from '#lib/store.js';

export async function installFacts(row: InstallRow, db: Db = getDb()): Promise<StoreFacts> {
	const all = (await shownContainers()).filter((c) => c.composeProject === row.stack);
	const own = stillWanted(all);
	const up = own.filter((c) => c.state === 'running');
	const copies = keptCopies(
		listStacks(db).find((s) => s.name === row.stack),
		all
	);
	const meant = copies && Object.values(copies).reduce((sum, n) => sum + n, 0);
	const said = (what: string): number => up.filter((c) => c.status.includes(what)).length;
	const t = findTemplate(templateRef(row.source as StoreSource, row.templateId), db)?.template;
	const web = webNow(row, t ?? { web: undefined }, db);
	const at = web && containerAddress(`${row.stack}/${web.service}`, web.port, all);
	const none = { ok: false, status: null, trusted: null };
	const [page, sites] = await Promise.all([
		at
			? askHttp(
					{ host: at.slice(0, at.lastIndexOf(':')), port: Number(at.split(':').at(-1)) },
					at,
					false
				)
			: none,
		siteAnswers(row.stack, db)
	]);
	return {
		running: up.length,
		// a first step whose work is over is not waited for
		meant: Math.max(own.length, (meant ?? 0) - (all.length - own.length)),
		healthy: said('(healthy)'),
		unhealthy: said('(unhealthy)'),
		starting: said('(health: starting)'),
		page: web ? { at: `${web.service}:${web.port}`, ok: page.ok, status: page.status } : null,
		sites: await mapLimit(sites, 8, async ({ domain, tls, ...answer }) => ({
			at: `${tls ? 'https' : 'http'}://${domain}`,
			...answer,
			dns: await leadsHere(domain)
		}))
	};
}
