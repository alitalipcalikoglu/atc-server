// The agent of the browser tests for the panel's own updates: runs end after a moment, releases are
// a list in memory. The configured repository says how the next run goes.
import { setTimeout as sleep } from 'node:timers/promises';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { OpParams, OpResult } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { CURRENT_VERSION, type UpdateStatus } from './updates.js';

const FIRST_RELEASE = `/opt/atc-server/releases/${CURRENT_VERSION}-20261214100000`;
const fakeState = {
	/** The next started run ends rolled back (steered by the e2e/failing repository). */
	failNext: false,
	/** The next started run takes seconds, not 1.5 s (e2e/slow): time to close and reopen its dialog. */
	slowNext: false,
	updates: new Map<string, UpdateStatus>(),
	releases: [
		{
			path: FIRST_RELEASE,
			version: CURRENT_VERSION,
			installedAt: '2026-12-14T10:00:00Z'
		}
	],
	current: FIRST_RELEASE,
	/** pm2 stays on the release it was started from until it is restarted, as on a server. */
	pm2: FIRST_RELEASE
};
export const fakeUpdates = () => fakeState;

export const fakeAgent: AgentLike = {
	async call(op, params) {
		await sleep(10);
		if (op === 'panel.update.start') {
			const { source } = params as OpParams<'panel.update.start'>;
			const repo = source.kind === 'url' ? source.chain?.repo : undefined;
			if (repo === 'e2e/failing') fakeState.failNext = true;
			if (repo === 'e2e/slow') fakeState.slowNext = true;
			const id = `fake-${fakeState.updates.size + 1}`;
			const st: UpdateStatus = {
				id,
				status: 'running',
				phase: 'build',
				previous: fakeState.current,
				release: null,
				error: null,
				at: new Date().toISOString(),
				log: ['==> downloading', '==> building']
			};
			fakeState.updates.set(id, st);
			const failing = fakeState.failNext;
			fakeState.failNext = false;
			const duration = fakeState.slowNext ? 8000 : 1500;
			fakeState.slowNext = false;
			setTimeout(() => {
				const p = params as OpParams<'panel.update.start'>;
				if (failing) {
					Object.assign(st, {
						status: 'rolled_back',
						phase: 'verify',
						error: 'new release failed the health check; previous release restored',
						log: [...st.log, '==> new panel unhealthy; rolling back']
					});
					return;
				}
				const release =
					p.source.kind === 'release'
						? p.source.path
						: '/opt/atc-server/releases/9.9.9-20261214120000';
				Object.assign(st, {
					status: 'done',
					phase: 'verify',
					release,
					log: [...st.log, '==> update verified']
				});
				if (p.source.kind !== 'release' && !fakeState.releases.some((r) => r.path === release))
					fakeState.releases.unshift({
						path: release,
						version: '9.9.9',
						installedAt: new Date().toISOString()
					});
				fakeState.current = release;
			}, duration);
			return { ok: true, id } as OpResult<typeof op>;
		}
		if (op === 'panel.update.status') {
			const p = params as OpParams<'panel.update.status'>;
			return (fakeState.updates.get(p.id) ?? {
				id: p.id,
				status: 'unknown',
				phase: '',
				previous: null,
				release: null,
				error: null,
				at: null,
				log: []
			}) as OpResult<typeof op>;
		}
		if (op === 'panel.releases')
			return {
				current: fakeState.current,
				pm2: fakeState.pm2,
				releases: fakeState.releases
			} as OpResult<typeof op>;
		if (op === 'pm2.renew') {
			fakeState.pm2 = fakeState.current;
			return { restored: 2, missing: [] } as unknown as OpResult<typeof op>;
		}
		if (op === 'panel.release.remove') {
			const p = params as OpParams<'panel.release.remove'>;
			if (p.path === fakeState.current) throw new Error('the active release cannot be removed');
			fakeState.releases = fakeState.releases.filter((r) => r.path !== p.path);
			return { ok: true } as OpResult<typeof op>;
		}
		throw new AgentError('unknown_op', `no stand-in for ${op}`);
	}
};
