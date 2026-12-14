import { error } from '@sveltejs/kit';
import { sudoActive } from '#lib/server/auth/sessions.js';
import { config } from '#lib/server/config.js';
import { serviceActionHandler } from '#lib/server/service-form.js';
import { agentReady, getService, queryJournal } from '#lib/server/system.js';
import { unitName } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import type { Actions, PageServerLoad } from './$types';

const JOURNAL_LINES = 100;

export const load: PageServerLoad = async ({ params, locals }) => {
	const name = unitName.safeParse(params.name);
	if (!name.success) error(404, 'unit not found');
	if (!agentReady()) {
		return {
			name: name.data,
			sudo: sudoActive(locals.session),
			agentUp: false,
			socketPath: config.AGENT_SOCKET,
			service: null,
			journal: []
		};
	}
	try {
		const [service, journal] = await Promise.all([
			getService(name.data),
			queryJournal({ unit: name.data, lines: JOURNAL_LINES, boot: false })
		]);
		return {
			name: name.data,
			sudo: sudoActive(locals.session),
			agentUp: true,
			socketPath: config.AGENT_SOCKET,
			service,
			journal: journal.entries
		};
	} catch (err) {
		if (err instanceof AgentError && err.code === 'not_found') error(404, 'unit not found');
		throw err;
	}
};

export const actions: Actions = { action: serviceActionHandler };
