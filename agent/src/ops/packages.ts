// The updates of the system's packages.
import { platform } from '../os/index.ts';
import type { KeptBack, PackageManager, PackageUpdate } from '../os/types.ts';
import { defineOp, type OpContext } from './registry.ts';
import { jobLines } from './stream.ts';

// ---- packages ---------------------------------------------------------------------------------------
let lastUpdates: { stamp: string; packages: PackageUpdate[] } | null = null;

/**
 * The packages that wait. The list is asked of the package manager again only when its lists or
 * what is installed changed since the last answer: the rule of every hour started `apt list` each
 * time, on a server where nothing had changed for days.
 */
export async function updatesOf(
	pm: Pick<PackageManager, 'updates' | 'stamp'>
): Promise<PackageUpdate[]> {
	const stamp = (await pm.stamp?.().catch(() => null)) ?? null;
	if (stamp !== null && lastUpdates?.stamp === stamp) return lastUpdates.packages;
	const packages = await pm.updates();
	// read again after: a change while the list was made is seen by the next question
	const after = (await pm.stamp?.().catch(() => null)) ?? null;
	lastUpdates = stamp !== null && after === stamp ? { stamp, packages } : null;
	return packages;
}

defineOp('packages.updates', async ({ refresh }) => {
	const { packages, rebootRequired } = platform();
	if (refresh) await packages.refresh();
	return {
		packages: await updatesOf(packages),
		checkedAt: new Date().toISOString(),
		rebootRequired: await rebootRequired()
	};
});

const KEPT_BACK_WHY: Record<KeptBack['reason'], string> = {
	held: 'held by the administrator (apt-mark hold)',
	removal: 'upgrading it would remove another package; do that by hand with "apt full-upgrade"',
	deferred: 'held back by the distribution for now (a phased update or a pin)'
};

/** What the log says about the packages an upgrade of everything left as they are. */
export function keptBackLines(keptBack: readonly KeptBack[]): string[] {
	if (keptBack.length === 0) return [];
	return [
		`${keptBack.length} package${keptBack.length === 1 ? ' was' : 's were'} left as ${keptBack.length === 1 ? 'it is' : 'they are'}:`,
		...keptBack.map((k) => `  ${k.name}: ${KEPT_BACK_WHY[k.reason]}`)
	];
}

defineOp('packages.upgrading', async () => ({ running: await platform().packages.upgrading() }));

defineOp('packages.upgrade', async ({ packages: names, attach }, ctx: OpContext) => {
	const { packages, rebootRequired } = platform();
	const lines = jobLines(ctx);
	const { upgraded, keptBack } = await packages
		.upgrade(names, { onLine: (line) => lines.push({ line }), signal: ctx.signal, attach })
		.finally(() => lines.flush());
	// said at the end of the log, where the result is read
	for (const line of keptBackLines(keptBack)) ctx.emit('log', { line });
	return { ok: true as const, upgraded, keptBack, rebootRequired: await rebootRequired() };
});
