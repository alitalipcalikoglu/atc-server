// PUT: upload a dump file for a managed database; the raw body streams to the agent and the file
// is listed with the panel's own dumps so it can be restored.
import { fake } from '#lib/server/fake.js';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { agent } from '#lib/server/agent/client.js';
import { auditedApi } from '#lib/server/platform/action-kit.js';
import { agentFailure } from '#lib/server/platform/failure.js';
import {
	DUMPS_DIR,
	registerUploadedDump,
	uploadExtension,
	uploadedDumpPath
} from '#lib/server/databases/dumps.js';
import { getDatabase } from '#lib/server/databases/rows.js';
import { uploadFromBody } from '#lib/server/host/files.js';
import { AgentError } from '#lib/shared/agent/protocol.js';

const MAX_UPLOAD = 64 * 1024 ** 3;
const nameParam = z.string().min(1).max(255);

export const PUT: RequestHandler = async (event) => {
	requireSudoApi(event);
	const row = getDatabase(event.params.id);
	if (!row) error(404, { message: 'not found' });
	const name = nameParam.safeParse(event.url.searchParams.get('name'));
	if (!name.success) error(400, { message: 'invalid name' });
	if (!uploadExtension(row.engine, name.data)) error(400, { message: 'unsupported extension' });
	const size = Number(event.request.headers.get('content-length'));
	if (!Number.isInteger(size) || size <= 0) error(411, { message: 'content-length required' });
	if (size > MAX_UPLOAD) error(413, { message: 'too large' });
	if (!event.request.body) error(400, { message: 'empty body' });
	const path = uploadedDumpPath(row, name.data);
	const body = event.request.body;
	try {
		return json(
			await auditedApi(event, 'databases.dump.upload', row.id, async () => {
				let written = size;
				if (fake()) {
					// the fake engine has no dumps dir: drain the body and record the row
					await body.pipeTo(new WritableStream());
				} else {
					await agent.call('fs.mkdir', { path: `${DUMPS_DIR()}/${row.id}` }).catch(() => undefined);
					written = await uploadFromBody(body, { path, size, overwrite: false });
				}
				const dumpId = registerUploadedDump(row, path, written);
				return {
					answer: { ok: true, id: dumpId, size: written },
					detail: { path, size: written }
				};
			})
		);
	} catch (e) {
		if (e instanceof AgentError) agentFailure(e, e.message, 400);
		throw e;
	}
};
