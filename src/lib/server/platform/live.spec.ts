import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	liveListeners,
	publishScopes,
	publishUnit,
	resetLive,
	scopesOfAction,
	scopesOfJob,
	subscribeLive,
	type LiveEvent
} from './live.js';

beforeEach(() => {
	process.env.ATC_E2E_FAKE_STATS = '1';
	vi.useFakeTimers();
	resetLive();
});
afterEach(() => {
	resetLive();
	vi.useRealTimers();
});

describe('the live hub', () => {
	it('tells every listener, and nobody once they left', () => {
		const a: LiveEvent[] = [];
		const b: LiveEvent[] = [];
		const stopA = subscribeLive((e) => a.push(e));
		const stopB = subscribeLive((e) => b.push(e));
		publishUnit({ name: 'caddy.service', active: 'failed', sub: 'failed', enabled: 'enabled' });
		expect(a).toEqual([
			{ type: 'unit', name: 'caddy.service', active: 'failed', sub: 'failed', enabled: 'enabled' }
		]);
		expect(b).toHaveLength(1);
		stopA();
		stopB();
		expect(liveListeners()).toBe(0);
		publishUnit({ name: 'caddy.service', active: 'active', sub: 'running', enabled: 'enabled' });
		expect(a).toHaveLength(1);
	});

	it('sends scopes published close together as one event', () => {
		const got: LiveEvent[] = [];
		subscribeLive((e) => got.push(e));
		publishScopes(['sites', 'home']);
		publishScopes(['home', 'apps']);
		expect(got).toEqual([]);
		vi.advanceTimersByTime(200);
		expect(got).toEqual([{ type: 'scopes', scopes: ['sites', 'home', 'apps'], self: false }]);
	});

	it('keeps going when one listener throws', () => {
		const got: LiveEvent[] = [];
		subscribeLive(() => {
			throw new Error('a closed stream');
		});
		subscribeLive((e) => got.push(e));
		publishUnit({ name: 'x.service', active: 'active', sub: '', enabled: 'enabled' });
		expect(got).toHaveLength(1);
	});

	it('knows which pages an action or a job changes', () => {
		expect(scopesOfAction('service.start')).toContain('service');
		expect(scopesOfAction('site.create')).toEqual(expect.arrayContaining(['sites', 'site']));
		expect(scopesOfAction('docker.container.stop')).toContain('container');
		expect(scopesOfAction('auth.login')).toEqual([]);
		expect(scopesOfJob('backup.run')).toContain('backups');
		expect(scopesOfJob('docker.stack:shop')).toContain('docker');
		expect(scopesOfJob('caddy.cert')).toContain('sites');
		// regression: the open page of a site did not follow its deploy, and nothing followed a dump
		expect(scopesOfJob('deploy:site:blog')).toEqual(expect.arrayContaining(['site', 'sites']));
		expect(scopesOfJob('deploy:app:shop')).toContain('app');
		expect(scopesOfJob('deploy:stack:shop')).toContain('docker');
		expect(scopesOfJob('db.dump:x')).toContain('database');
		expect(scopesOfJob('something.new')).toEqual([]);
	});

	// a change another session made right after this page reloaded for its own action was dropped
	// with the echo of that action: the page stayed stale
	it('tells each page whether the changes came from its own session alone', () => {
		const mine: LiveEvent[] = [];
		const theirs: LiveEvent[] = [];
		subscribeLive((e) => mine.push(e), 'session-a');
		subscribeLive((e) => theirs.push(e), 'session-b');
		publishScopes(['sites'], 'session-a');
		vi.advanceTimersByTime(200);
		expect(mine.at(-1)).toMatchObject({ type: 'scopes', self: true });
		expect(theirs.at(-1)).toMatchObject({ type: 'scopes', self: false });
		// another session (or a job) in the same window: nobody's own alone
		publishScopes(['sites'], 'session-a');
		publishScopes(['apps'], undefined);
		vi.advanceTimersByTime(200);
		expect(mine.at(-1)).toMatchObject({ type: 'scopes', self: false });
	});
});
