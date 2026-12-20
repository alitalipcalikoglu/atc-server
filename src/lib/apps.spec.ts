import { describe, expect, it } from 'vitest';
import {
	isPm2Variable,
	canControl,
	canReload,
	commitState,
	joinArgs,
	memoryToMb,
	diskLimitMb,
	diskLimitValue,
	moveStep,
	runtimeUsage,
	statusKey,
	statusTone
} from './apps.js';

const proc = (status: string) => ({ status });

describe('statusKey / statusTone', () => {
	it('maps pm2 states to badge states', () => {
		expect(statusKey(proc('online'))).toBe('online');
		expect(statusKey(proc('launching'))).toBe('starting');
		expect(statusKey(proc('waiting restart'))).toBe('starting');
		expect(statusKey(proc('stopping'))).toBe('stopping');
		expect(statusKey(proc('stopped'))).toBe('stopped');
		expect(statusKey(proc('errored'))).toBe('errored');
		expect(statusKey(proc('one-launch-status'))).toBe('errored');
	});

	it('tells never-deployed from a failed pm2 query', () => {
		expect(statusKey(null)).toBe('none');
		expect(statusKey(undefined)).toBe('unknown');
	});

	it('uses a tone per state', () => {
		expect(statusTone('online')).toBe('ok');
		expect(statusTone('errored')).toBe('err');
		expect(statusTone('stopping')).toBe('warn');
		expect(statusTone('none')).toBe('muted');
	});

	it('only an existing process can be controlled', () => {
		expect(canControl('online')).toBe(true);
		expect(canControl('stopped')).toBe(true);
		expect(canControl('none')).toBe(false);
		expect(canControl('unknown')).toBe(false);
	});
});

describe('canReload', () => {
	it('needs cluster mode with several instances', () => {
		expect(canReload({ execMode: 'cluster', instances: 2 })).toBe(true);
		expect(canReload({ execMode: 'cluster', instances: 1 })).toBe(false);
		expect(canReload({ execMode: 'fork', instances: 4 })).toBe(false);
	});
});

describe('joinArgs', () => {
	it('quotes words with spaces, quotes and backslashes', () => {
		expect(joinArgs([])).toBe('');
		expect(joinArgs(['--port', '80'])).toBe('--port 80');
		expect(joinArgs(['a b', 'c"d', ''])).toBe('"a b" "c\\"d" ""');
	});
});

describe('commitState', () => {
	it('compares the remote head with the last deployed commit', () => {
		expect(commitState(null, 'abc')).toBe('unknown');
		expect(commitState('abc', null)).toBe('never');
		expect(commitState('abc', 'abc')).toBe('current');
		expect(commitState('def', 'abc')).toBe('behind');
	});
});

describe('runtimeUsage', () => {
	it('counts apps per Node version and ignores the system default', () => {
		expect(
			runtimeUsage([{ nodeVersion: 'v24.1.0' }, { nodeVersion: 'v24.1.0' }, { nodeVersion: null }])
		).toEqual({ 'v24.1.0': 2 });
	});
});

describe('moveStep', () => {
	it('swaps neighbours and clamps at the ends', () => {
		expect(moveStep(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c']);
		expect(moveStep(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b']);
		expect(moveStep(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
		expect(moveStep(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
	});
});

describe('memoryToMb', () => {
	it('shows pm2 memory limits in whole megabytes', () => {
		expect(memoryToMb('512M')).toBe('512');
		expect(memoryToMb('2G')).toBe('2048');
		expect(memoryToMb('2048K')).toBe('2');
		expect(memoryToMb(null)).toBe('');
	});
	it('shows a disk limit in whole gigabytes when it is one, and reads the form back', () => {
		expect(diskLimitValue(null)).toEqual({ diskLimit: '', diskLimitUnit: 'GB' });
		expect(diskLimitValue(2048)).toEqual({ diskLimit: '2', diskLimitUnit: 'GB' });
		expect(diskLimitValue(500)).toEqual({ diskLimit: '500', diskLimitUnit: 'MB' });
		expect(diskLimitMb('', 'GB')).toBeNull();
		expect(diskLimitMb(' 2 ', 'GB')).toBe(2048);
		expect(diskLimitMb('500', 'MB')).toBe(500);
		expect(diskLimitMb('1.5', 'GB')).toBeNaN();
		expect(diskLimitMb(3, 'GB')).toBe(3072);
		expect(diskLimitMb(null, 'GB')).toBeNull();
	});
});

describe('pm2 variables', () => {
	it('tells pm2 bookkeeping from the app environment', () => {
		for (const k of ['pm_id', 'exec_mode', 'app-shop:web', 'NODE_APP_INSTANCE', 'PM2_HOME'])
			expect(isPm2Variable(k), k).toBe(true);
		for (const k of ['PORT', 'NODE_ENV', 'DATABASE_URL', 'PATH', 'API_TOKEN'])
			expect(isPm2Variable(k), k).toBe(false);
	});
});

// regression (user report): a new Node app that was never deployed said its last deploy came
// from an archive
describe('source card without a repository', () => {
	it('names an archive only after a release went live', async () => {
		const { archiveSource } = await import('./apps.js');
		expect(archiveSource(false)).toBeNull();
		expect(archiveSource(true)).toEqual({ kind: 'archive' });
	});
});
