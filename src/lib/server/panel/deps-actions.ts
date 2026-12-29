// Form actions of Settings › Dependencies: look for newer versions, take one.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import * as m from '#lib/paraglide/messages.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { signedIn } from '#lib/server/auth/signed-in.js';
import {
	checkDependencies,
	DEPS_CHECK_JOB,
	loadDependencies,
	upgradeDependency
} from '#lib/server/panel/deps.js';
import { audit } from '#lib/server/platform/audit.js';
import { errText } from '#lib/server/platform/error-text.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { handOver, JobConflictError, runningJob } from '#lib/server/platform/jobs.js';
import { isDependency } from '#lib/shared/deps.js';

export const depsActions = {
	depsCheck: async (event: RequestEvent) => {
		requireSudo(event);
		if (runningJob(DEPS_CHECK_JOB))
			return { kind: 'deps' as const, ok: false as const, error: m.deps_check_running() };
		try {
			const followed = await handOver(checkDependencies());
			audit(
				signedIn(event).username,
				'settings.deps.check',
				undefined,
				undefined,
				event.getClientAddress()
			);
			return { kind: 'deps' as const, ok: true as const, ...followed };
		} catch (err) {
			return { kind: 'deps' as const, ok: false as const, error: errText(err) };
		}
	},
	depsUpgrade: async (event: RequestEvent) => {
		requireSudo(event);
		const parsed = await parseForm(
			event.request,
			z.object({ id: z.string().max(64).refine(isDependency) }).strict()
		);
		if (!parsed.data)
			return { kind: 'deps' as const, ok: false as const, error: m.deps_error_invalid() };
		try {
			const item = (await loadDependencies()).items.find((d) => d.id === parsed.data.id);
			if (!item?.updatable)
				return { kind: 'deps' as const, ok: false as const, error: m.deps_error_not_updatable() };
			const job = upgradeDependency(item);
			audit(
				signedIn(event).username,
				'settings.deps.upgrade',
				item.id,
				{ package: item.package, from: item.version, to: item.candidate },
				event.getClientAddress()
			);
			return { kind: 'deps' as const, ok: true as const, jobId: job.id };
		} catch (err) {
			if (err instanceof JobConflictError)
				return {
					kind: 'deps' as const,
					ok: false as const,
					error: m.updates_error_running(),
					jobId: err.jobId
				};
			return { kind: 'deps' as const, ok: false as const, error: errText(err) };
		}
	}
};
