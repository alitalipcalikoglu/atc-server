import { requireSudoApi } from '#lib/server/auth/guard.js';
import { audit } from '#lib/server/audit.js';
import { auditCsv, parseAuditFilter } from '#lib/server/audit-view.js';
import type { RequestHandler } from './$types';

/** The audit log with the page's filter, as a CSV download. */
export const GET: RequestHandler = (event) => {
	requireSudoApi(event);
	const filter = parseAuditFilter(event.url.searchParams);
	const csv = auditCsv(filter);
	audit(
		event.locals.user!.username,
		'settings.audit.export',
		undefined,
		undefined,
		event.getClientAddress()
	);
	const day = new Date().toISOString().slice(0, 10);
	return new Response(csv, {
		headers: {
			'content-type': 'text/csv; charset=utf-8',
			'content-disposition': `attachment; filename="audit-${day}.csv"`,
			'cache-control': 'no-store'
		}
	});
};
