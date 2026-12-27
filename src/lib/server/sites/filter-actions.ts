// The panel's own build of Caddy as the page of a site shows, installs and removes it.
import type { RequestEvent } from '@sveltejs/kit';
import { requireSudo } from '#lib/server/auth/guard.js';
import { signedIn } from '#lib/server/auth/signed-in.js';
import {
	installFilter,
	lookAtFilter,
	removeFilter,
	sitesWithFilter
} from '#lib/server/caddy/filter.js';
import { applyCaddy } from '#lib/server/caddy/load.js';
import { audit } from '#lib/server/platform/audit.js';
import { errText } from '#lib/server/platform/error-text.js';
import type { Job } from '#lib/server/platform/jobs.js';
import { CADDY_FILTER } from '#lib/shared/caddy-filter.js';
import type { FilterView } from '#lib/site-rules.js';
import * as m from '#lib/paraglide/messages.js';

export async function filterView(): Promise<FilterView> {
	const read = await lookAtFilter().then(
		(active) => ({ active, reachable: true }),
		() => ({ active: null, reachable: false })
	);
	return { ...read, newest: CADDY_FILTER.version, sites: sitesWithFilter() };
}

type Outcome =
	{ kind: string; ok: true; jobId: string } | { kind: string; ok: false; error: string };

function start(event: RequestEvent, kind: string, job: () => Job): Outcome {
	requireSudo(event);
	try {
		const { id } = job();
		audit(
			signedIn(event).username,
			`sites.${kind}`,
			undefined,
			undefined,
			event.getClientAddress()
		);
		return { kind, ok: true, jobId: id };
	} catch (err) {
		return { kind, ok: false, error: errText(err) };
	}
}

export function filterActions() {
	return {
		filterInstall: (event: RequestEvent): Outcome =>
			start(event, 'filter.install', () => installFilter(applyCaddy)),
		filterRemove: (event: RequestEvent): Outcome => {
			const sites = sitesWithFilter();
			if (sites.length)
				return {
					kind: 'filter.remove',
					ok: false,
					error: m.siteshield_remove_in_use({ sites: sites.join(', ') })
				};
			return start(event, 'filter.remove', () => removeFilter(applyCaddy));
		}
	};
}
