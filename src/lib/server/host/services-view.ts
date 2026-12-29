// The Services and Journal tabs of the Server page: one of the services' three views is loaded at
// a time (`?view=`); the form actions of both tabs.
import { signedIn } from '#lib/server/auth/signed-in.js';
import { errText } from '#lib/server/platform/error-text.js';
import { errMessage } from '#lib/shared/error-message.js';
import { z } from 'zod';
import { audit } from '#lib/server/platform/audit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { config } from '#lib/server/config.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { JobConflictError, runningJob, startJob } from '#lib/server/platform/jobs.js';
import { journalClearAction } from '#lib/server/panel/log-actions.js';
import { logUsage } from '#lib/server/panel/log-maintenance.js';
import { serviceActionHandler } from '#lib/server/apps/service-form.js';
import {
	APT_JOB,
	agentReady,
	killProcess,
	listProcesses,
	listServices,
	listUpdates,
	queryJournal,
	runUpgrade,
	type JournalFilter
} from '#lib/server/host/system.js';
import { defaultOrder, PROCESS_SORTS, type ProcessSort, type SortOrder } from '#lib/processes.js';
import { JOURNAL_LINE_OPTIONS } from '#lib/services.js';
import { unitName } from '#lib/shared/agent/ops.js';
import * as m from '#lib/paraglide/messages.js';
import type { RequestEvent } from '@sveltejs/kit';

const VIEWS = ['services', 'processes', 'updates'] as const;
const PROCESS_LIMIT = 100;

const filterSchema = z.object({
	unit: unitName.optional().catch(undefined),
	priority: z.coerce.number().int().min(0).max(7).optional().catch(undefined),
	lines: z.coerce
		.number()
		.int()
		.refine((n) => (JOURNAL_LINE_OPTIONS as readonly number[]).includes(n))
		.catch(JOURNAL_LINE_OPTIONS[0]),
	grep: z.string().trim().max(200).optional().catch(undefined),
	boot: z.enum(['1']).optional().catch(undefined)
});

export async function loadServices(url: URL) {
	const requested = url.searchParams.get('view');
	const view = VIEWS.find((t) => t === requested) ?? 'services';
	const agentUp = agentReady();
	const base = {
		view,
		agentUp,
		socketPath: config.AGENT_SOCKET,
		loadError: null as string | null,
		services: null as Awaited<ReturnType<typeof listServices>> | null,
		sort: 'cpu' as ProcessSort,
		order: 'desc' as SortOrder,
		processLimit: PROCESS_LIMIT,
		processes: null as Awaited<ReturnType<typeof listProcesses>> | null,
		updates: null as Awaited<ReturnType<typeof listUpdates>> | null,
		upgradeJobId: null as string | null
	};
	if (!agentUp) return base;

	try {
		if (view === 'services') base.services = await listServices();
		else if (view === 'processes') {
			const sortParam = url.searchParams.get('sort') as ProcessSort | null;
			base.sort = sortParam && PROCESS_SORTS.includes(sortParam) ? sortParam : 'cpu';
			base.order =
				url.searchParams.get('order') === 'asc'
					? 'asc'
					: url.searchParams.get('order') === 'desc'
						? 'desc'
						: defaultOrder(base.sort);
			// the agent ranks by the chosen column, so the top rows are the right ones for every sort
			base.processes = await listProcesses(base.sort, base.order, PROCESS_LIMIT);
		} else {
			base.updates = await listUpdates(false);
			base.upgradeJobId = runningJob(APT_JOB)?.id ?? null;
		}
	} catch (err) {
		base.loadError = errText(err);
	}
	return base;
}
export type ServicesView = Awaited<ReturnType<typeof loadServices>>;

/** The Journal tab: the system journal, filtered by the address (`unit`, `priority`, `grep`…). */
export async function loadJournal(url: URL) {
	const agentUp = agentReady();
	const f = filterSchema.parse(
		Object.fromEntries([...url.searchParams].filter(([, v]) => v !== ''))
	);
	const filter: JournalFilter = {
		unit: f.unit,
		priority: f.priority,
		grep: f.grep || undefined,
		lines: f.lines,
		boot: f.boot === '1'
	};
	const base = {
		agentUp,
		socketPath: config.AGENT_SOCKET,
		loadError: null as string | null,
		filter,
		journal: null as Awaited<ReturnType<typeof queryJournal>> | null,
		journalBytes: null as number | null
	};
	if (!agentUp) return base;
	try {
		[base.journal, base.journalBytes] = await Promise.all([
			queryJournal(filter),
			logUsage(['journal']).then(
				(u) => u.journalBytes,
				() => null
			)
		]);
	} catch (err) {
		base.loadError = errText(err);
	}
	return base;
}
export type JournalView = Awaited<ReturnType<typeof loadJournal>>;

const killSchema = z
	.object({
		pid: z.coerce.number().int().min(2),
		signal: z.enum(['TERM', 'KILL']),
		start: z
			.string()
			.regex(/^\d{0,20}$/)
			.optional()
	})
	.strict();

export const serviceActions = {
	action: serviceActionHandler,
	journalClear: journalClearAction,

	kill: async (event: RequestEvent) => {
		requireSudo(event);
		const parsed = await parseForm(event.request, killSchema);
		if (!parsed.data)
			return { kind: 'kill' as const, ok: false as const, error: m.services_error_invalid() };
		const { pid, signal, start } = parsed.data;
		const actor = signedIn(event).username;
		try {
			await killProcess(pid, signal, start);
			audit(actor, 'process.kill', String(pid), { signal }, event.getClientAddress());
			return { kind: 'kill' as const, ok: true as const, pid, signal };
		} catch (err) {
			audit(
				actor,
				'process.kill.failed',
				String(pid),
				{ signal, error: errMessage(err) },
				event.getClientAddress()
			);
			return { kind: 'kill' as const, ok: false as const, error: errText(err) };
		}
	},

	refreshUpdates: async () => {
		try {
			await listUpdates(true);
			return { kind: 'refresh' as const, ok: true as const };
		} catch (err) {
			return { kind: 'refresh' as const, ok: false as const, error: errText(err) };
		}
	},

	upgrade: (event: RequestEvent) => {
		requireSudo(event);
		const actor = signedIn(event).username;
		try {
			const job = startJob(APT_JOB, (emit) => runUpgrade(emit), { exclusive: true });
			audit(actor, 'apt.upgrade', job.id, undefined, event.getClientAddress());
			return { kind: 'upgrade' as const, ok: true as const, jobId: job.id };
		} catch (err) {
			if (err instanceof JobConflictError) {
				return {
					kind: 'upgrade' as const,
					ok: false as const,
					error: m.updates_error_running(),
					jobId: err.jobId
				};
			}
			return { kind: 'upgrade' as const, ok: false as const, error: errText(err) };
		}
	}
};
