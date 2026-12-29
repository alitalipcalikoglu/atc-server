// Work that takes much memory is not begun when the server has too little left for it. Out of memory
// a server does not only end a process: with no swap it reads the same programs from the disk again
// and again and answers nobody, SSH and this panel included. (Found on a server at its limit: an
// update of the panel held it for eight minutes.) Stopping, deleting and going back are never
// refused: they are the way out.
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import type { OpName, OpParams } from '../../src/lib/shared/agent/ops.ts';
import { TRIAL_LABEL } from '../../src/lib/shared/trial-label.ts';
import { serverMemory, type ServerMemory } from './os/memory.ts';

const MB = 1024 ** 2;
const share = (total: number, part: number, low: number, high: number): number =>
	Math.min(Math.max(total * part, low * MB), high * MB);

/**
 * The panel's own build, measured at its peak: 1.4 GB, with the heap install.sh gives it. The rest is
 * what the server keeps while it runs. As in install.sh.
 */
export const UPDATE_BYTES = 1792 * MB;
/** Building an app or an image: small servers build small apps, so it goes by their size. */
export const buildBytes = (total: number): number => share(total, 0.08, 96, 640);
/** Caddy with the firewall holds 110 to 140 MB, the packaged one a fifth of it. */
export const FILTER_BYTES = 256 * MB;
/** Containers that start. */
export const startBytes = (total: number): number => share(total, 0.04, 48, 320);

type Needs = {
	[N in OpName]?: (p: OpParams<N>, memory: ServerMemory) => number;
};
/**
 * A release built for servers of this kind (scripts/prebuilt.sh) builds nothing. Where it does not
 * run after all, install.sh asks for the memory itself before it builds.
 */
const cameBuilt = (s: OpParams<'panel.update.start'>['source']): boolean =>
	s.kind === 'url' && s.prebuilt === true;
export const HUNGRY: Needs = {
	// a server that may have swap gets a swap file for the build from the installer
	'panel.update.start': (p, m) =>
		p.source.kind === 'release' || cameBuilt(p.source) || !m.limited ? 0 : UPDATE_BYTES,
	// the firewall's rules stay in Caddy's memory
	'caddy.filter.install': () => FILTER_BYTES,
	// a rollback runs the same operation without these steps
	'job.runSteps': (p, m) =>
		p.steps.some((s) => s.name === 'install' || s.name === 'build') ? buildBytes(m.totalBytes) : 0,
	'docker.image.build': (_p, m) => buildBytes(m.totalBytes),
	// a trial of a dump is never worth the memory the server's own databases need
	'docker.container.create': (p, m) =>
		p.labels?.[TRIAL_LABEL] ? (p.memoryBytes ?? 0) + startBytes(m.totalBytes) : 0,
	'docker.compose': (p, m) =>
		p.verb === 'build' ? buildBytes(m.totalBytes) : p.verb === 'up' ? startBytes(m.totalBytes) : 0
};

/** Throws when the server has less memory and swap left than this operation needs to begin. */
export async function guardMemory<N extends OpName>(
	op: N,
	params: OpParams<N>,
	read: () => Promise<ServerMemory> = serverMemory
): Promise<void> {
	const needs = HUNGRY[op];
	if (!needs) return;
	const m = await read();
	const need = Math.round(needs(params, m));
	const free = m.availableBytes + m.swapFreeBytes;
	if (free >= need) return;
	throw new AgentError(
		'no_memory',
		`${Math.round(free / MB)} MB of memory left, ${Math.round(need / MB)} MB needed`,
		{ memory: { free, need, total: m.totalBytes } }
	);
}
