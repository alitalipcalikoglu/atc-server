import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	containerActionAction,
	installAction,
	pruneAction,
	pullAction,
	removeImageAction,
	removeVolumeAction,
	statusFor
} from '#lib/server/docker-actions.js';
import {
	containerSummaries,
	imageSummaries,
	pruneImpact,
	volumeSummaries
} from '#lib/server/docker-view.js';
import type { Actions, PageServerLoad } from './$types';

const TABS = ['containers', 'images', 'volumes', 'settings'] as const;

export const load: PageServerLoad = async (event) => {
	requireSudo(event);
	const tab = z
		.enum(TABS)
		.catch('containers')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	const status = await statusFor(event).catch(() => null);
	const ready = status?.installed === true && status.running;
	// a stopped or unreachable engine shows its own state instead of failing the page
	const guard = <T>(work: Promise<T>, fallback: T): Promise<T> => work.catch(() => fallback);
	return {
		tab,
		status,
		containers: ready && tab === 'containers' ? await guard(containerSummaries(), []) : [],
		images: ready && tab === 'images' ? await guard(imageSummaries(), []) : [],
		volumes: ready && tab === 'volumes' ? await guard(volumeSummaries(), []) : [],
		impact: ready && tab === 'settings' ? await guard(pruneImpact(), null) : null
	};
};

export const actions: Actions = {
	install: installAction,
	container: containerActionAction,
	pull: pullAction,
	removeImage: removeImageAction,
	removeVolume: removeVolumeAction,
	prune: pruneAction
};
