// State of one self-update run, polled by the progress dialog (also while the panel restarts).
import { error, json } from '@sveltejs/kit';
import { lastUpdate, updateStatus } from '#lib/server/panel/updates.js';
import type { RequestHandler } from './$types';

const ID = /^[0-9a-z-]{1,40}$/;

export const GET: RequestHandler = async ({ params }) => {
	if (!ID.test(params.id)) error(400, 'invalid update id');
	try {
		const st = await updateStatus(params.id);
		const last = lastUpdate();
		return json(
			{ ...st, version: last?.id === st.id ? last.version : '' },
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	} catch {
		// the agent restarts together with the panel: report it as unavailable, not as a server error page
		return json(
			{ error: 'agent unavailable' },
			{ status: 503, headers: { 'Cache-Control': 'no-store' } }
		);
	}
};
