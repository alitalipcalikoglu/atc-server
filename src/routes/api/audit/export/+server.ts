import { requireSudoApi } from '#lib/server/auth/guard.js';
import { auditRead } from '#lib/server/platform/action-kit.js';
import { auditCsvStream, parseAuditFilter } from '#lib/server/platform/audit-view.js';
import type { RequestHandler } from './$types';

/** The audit log with the page's filter, as a CSV download. */
export const GET: RequestHandler = (event) => {
	requireSudoApi(event);
	const filter = parseAuditFilter(event.url.searchParams);
	const csv = auditCsvStream(filter);
	auditRead(event, 'settings.audit.export');
	const day = new Date().toISOString().slice(0, 10);
	return new Response(csv, {
		headers: {
			'content-type': 'text/csv; charset=utf-8',
			'content-disposition': `attachment; filename="audit-${day}.csv"`,
			'cache-control': 'no-store'
		}
	});
};
