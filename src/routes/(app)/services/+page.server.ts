import { z } from 'zod';
import { audit } from '#lib/server/audit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { config } from '#lib/server/config.js';
import { parseForm } from '#lib/server/forms.js';
import { JobConflictError, runningJob, startJob } from '#lib/server/jobs.js';
import { journalClearAction } from '#lib/server/log-actions.js';
import { logUsage } from '#lib/server/log-maintenance.js';
import { serviceActionHandler } from '#lib/server/service-form.js';
import {
	APT_JOB,
	agentReady,
	killProcess,
	listProcesses,
	listServices,
	listUpdates,
	queryJournal,
	reboot,
	runUpgrade,
	type JournalFilter
} from '#lib/server/system.js';
import { defaultOrder, PROCESS_SORTS, type ProcessSort, type SortOrder } from '#lib/processes.js';
import { JOURNAL_LINE_OPTIONS } from '#lib/services.js';
import { unitName } from '#lib/shared/agent/ops.js';
import * as m from '#lib/paraglide/messages.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

const TABS = ['services', 'processes', 'journal', 'updates'] as const;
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

const errMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export const load: PageServerLoad = async ({ url, depends }) => {
	depends(REFRESH.services);
	const requested = url.searchParams.get('tab');
	const tab = TABS.find((t) => t === requested) ?? 'services';
	const agentUp = agentReady();
	const base = {
		tab,
		agentUp,
		socketPath: config.AGENT_SOCKET,
		loadError: null as string | null,
		services: null as Awaited<ReturnType<typeof listServices>> | null,
		sort: 'cpu' as ProcessSort,
		order: 'desc' as SortOrder,
		processLimit: PROCESS_LIMIT,
		processes: null as Awaited<ReturnType<typeof listProcesses>> | null,
		filter: { lines: JOURNAL_LINE_OPTIONS[0], boot: false } as JournalFilter,
		journal: null as Awaited<ReturnType<typeof queryJournal>> | null,
		journalBytes: null as number | null,
		updates: null as Awaited<ReturnType<typeof listUpdates>> | null,
		upgradeJobId: null as string | null
	};
	if (!agentUp) return base;

	try {
		if (tab === 'services') base.services = await listServices();
		else if (tab === 'processes') {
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
		} else if (tab === 'journal') {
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
			base.filter = filter;
			[base.journal, base.journalBytes] = await Promise.all([
				queryJournal(filter),
				logUsage(['journal']).then(
					(u) => u.journalBytes,
					() => null
				)
			]);
		} else {
			base.updates = await listUpdates(false);
			base.upgradeJobId = runningJob(APT_JOB)?.id ?? null;
		}
	} catch (err) {
		base.loadError = errMessage(err);
	}
	return base;
};

const killSchema = z
	.object({ pid: z.coerce.number().int().min(2), signal: z.enum(['TERM', 'KILL']) })
	.strict();

export const actions: Actions = {
	action: serviceActionHandler,
	journalClear: journalClearAction,

	kill: async (event) => {
		requireSudo(event);
		const parsed = await parseForm(event.request, killSchema);
		if (!parsed.data)
			return { kind: 'kill' as const, ok: false as const, error: m.services_error_invalid() };
		const { pid, signal } = parsed.data;
		const actor = event.locals.user!.username;
		try {
			await killProcess(pid, signal);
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
			return { kind: 'kill' as const, ok: false as const, error: errMessage(err) };
		}
	},

	refreshUpdates: async () => {
		try {
			await listUpdates(true);
			return { kind: 'refresh' as const, ok: true as const };
		} catch (err) {
			return { kind: 'refresh' as const, ok: false as const, error: errMessage(err) };
		}
	},

	upgrade: (event) => {
		requireSudo(event);
		const actor = event.locals.user!.username;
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
			return { kind: 'upgrade' as const, ok: false as const, error: errMessage(err) };
		}
	},

	reboot: async (event) => {
		requireSudo(event);
		const actor = event.locals.user!.username;
		audit(actor, 'system.reboot', undefined, undefined, event.getClientAddress());
		try {
			await reboot();
			return { kind: 'reboot' as const, ok: true as const };
		} catch (err) {
			return { kind: 'reboot' as const, ok: false as const, error: errMessage(err) };
		}
	}
};
