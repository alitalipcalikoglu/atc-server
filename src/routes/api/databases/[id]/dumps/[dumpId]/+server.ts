// GET: one dump of a managed database as an attachment, streamed through the agent.
import { agentFailure } from '#lib/server/platform/failure.js';
import { fake } from '#lib/server/fake.js';
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { auditRead } from '#lib/server/platform/action-kit.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { agent } from '#lib/server/agent/client.js';
import { getDatabase } from '#lib/server/databases/rows.js';
import { getDump } from '#lib/server/databases/dumps.js';
import { contentDisposition, downloadStream } from '#lib/server/host/files.js';

export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const row = getDatabase(event.params.id);
	const dumpId = Number(event.params.dumpId);
	const dump = row && Number.isInteger(dumpId) ? getDump(row.id, dumpId) : undefined;
	if (!row || !dump || dump.status !== 'ok') error(404, 'not found');
	const headers = {
		'content-type': 'application/octet-stream',
		'content-disposition': contentDisposition(dump.path, false),
		'cache-control': 'no-store',
		'x-content-type-options': 'nosniff'
	};
	auditRead(event, 'databases.dump.download', `${row.id}: ${dump.path.split('/').at(-1)}`);
	if (fake()) return new Response(`fake dump of ${row.id}\n`, { headers });
	const st = await agent.call('fs.stat', { path: dump.path }).catch(agentFailure);
	if (st.type !== 'file') error(404, 'not found');
	return new Response(downloadStream(dump.path, { size: st.size }), {
		headers: { ...headers, 'content-length': String(st.size) }
	});
};
