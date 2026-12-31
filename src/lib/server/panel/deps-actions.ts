// Form actions of Settings › Dependencies: look for newer versions, take one.
import { guarded, refused, startAudited } from '#lib/server/platform/action-kit.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import * as m from '#lib/paraglide/messages.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	checkDependencies,
	DEPS_CHECK_JOB,
	loadDependencies,
	upgradeDependency
} from '#lib/server/panel/deps.js';
import { errText } from '#lib/server/platform/error-text.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { handOver, runningJob } from '#lib/server/platform/jobs.js';
import { isDependency, type DependencyView } from '#lib/shared/deps.js';

const AREA = 'settings.deps';
const deps = (log: string) => ({ log, as: 'deps' as const });

export const depsActions = {
	depsCheck: async (event: RequestEvent) => {
		requireSudo(event);
		if (runningJob(DEPS_CHECK_JOB)) return refused('deps', m.deps_check_running());
		return guarded(event, AREA, deps('check'), 'packages', () => handOver(checkDependencies()));
	},
	depsUpgrade: async (event: RequestEvent) => {
		requireSudo(event);
		const parsed = await parseForm(
			event.request,
			z.object({ id: z.string().max(64).refine(isDependency) }).strict()
		);
		if (!parsed.data) return refused('deps', m.deps_error_invalid());
		const { id } = parsed.data;
		let item: DependencyView | undefined;
		try {
			item = (await loadDependencies()).items.find((d) => d.id === id);
		} catch (err) {
			return refused('deps', errText(err));
		}
		if (!item?.updatable) return refused('deps', m.deps_error_not_updatable());
		const taken = item;
		return startAudited(
			event,
			AREA,
			deps('upgrade'),
			taken.id,
			() => upgradeDependency(taken),
			{ text: m.updates_error_running(), follow: true },
			{},
			{ package: taken.package, from: taken.version, to: taken.candidate }
		);
	}
};
