import type { OpResult } from '#lib/shared/agent/ops.js';

export type PatchRun = OpResult<'system.patchRuns'>['runs'][number];
export type KeptPackage = PatchRun['kept'][number];

/** "curl, openssl, sudo +12": the first names and how many more there are. */
export function nameList(names: readonly string[], max = 5): string {
	const shown = names.slice(0, max).join(', ');
	return names.length > max ? `${shown} +${names.length - max}` : shown;
}

/** How urgent the end of the security updates is. */
export function supportTone(end: string, now: number = Date.now()): 'ok' | 'warn' | 'err' {
	const days = (Date.parse(`${end}T23:59:59Z`) - now) / 86_400_000;
	return days < 0 ? 'err' : days < 180 ? 'warn' : 'ok';
}
