import { error } from '@sveltejs/kit';
import { config } from '#lib/server/config.js';
import { journalClearAction } from '#lib/server/panel/log-actions.js';
import { logUsage } from '#lib/server/panel/log-maintenance.js';
import { serviceActionHandler } from '#lib/server/apps/service-form.js';
import { agentReady, getService, queryJournal } from '#lib/server/host/system.js';
import { unitName } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

const JOURNAL_LINES = 100;

export const load: PageServerLoad = async ({ params, depends }) => {
	depends(REFRESH.service);
	const name = unitName.safeParse(params.name);
	if (!name.success) error(404, 'unit not found');
	if (!agentReady()) {
		return {
			name: name.data,
			agentUp: false,
			socketPath: config.AGENT_SOCKET,
			service: null,
			journal: [],
			journalBytes: null
		};
	}
	try {
		const [service, journal, journalBytes] = await Promise.all([
			getService(name.data),
			queryJournal({ unit: name.data, lines: JOURNAL_LINES, boot: false }),
			logUsage(['journal']).then(
				(u) => u.journalBytes,
				() => null
			)
		]);
		return {
			name: name.data,
			agentUp: true,
			socketPath: config.AGENT_SOCKET,
			service,
			journal: journal.entries,
			journalBytes
		};
	} catch (err) {
		if (err instanceof AgentError && err.code === 'not_found') error(404, 'unit not found');
		throw err;
	}
};

export const actions: Actions = { action: serviceActionHandler, journalClear: journalClearAction };
