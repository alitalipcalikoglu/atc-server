import { describe, expect, it } from 'vitest';
import { baseEnv, commandLine } from './jobs.ts';
import { parsePasswd } from '../passwd.ts';
import { satisfies } from './runtime.ts';
import { toProcess } from '../pm2-client.ts';

describe('jobs/users/runtime helpers', () => {
	it('builds a clean env with the runtime first in PATH', () => {
		const e = baseEnv('app', '/srv/apps/app', [
			'/opt/atc-server/runtimes/node-v26.15.0-linux-arm64/bin'
		]);
		expect(e.PATH!.startsWith('/opt/atc-server/runtimes/node-v26.15.0-linux-arm64/bin:')).toBe(
			true
		);
		expect(e).toMatchObject({
			HOME: '/srv/apps/app',
			USER: 'app',
			CI: 'true',
			GIT_TERMINAL_PROMPT: '0'
		});
		expect(e).not.toHaveProperty('DATABASE_URL');
	});
	it('shows a multi-line panel script by its step name', () => {
		expect(commandLine({ name: 'build', cmd: 'npm', args: ['run', 'build'] })).toBe(
			'$ npm run build'
		);
		expect(commandLine({ name: 'install', cmd: 'bash', args: ['-c', 'a\nb'] })).toBe('$ install');
	});
	it('parses /etc/passwd', () => {
		const u = parsePasswd(
			'root:x:0:0:root:/root:/bin/bash\natc:x:1000:1000::/home/atc:/bin/bash\nnobody:x:65534:65534::/nonexistent:/usr/sbin/nologin\n'
		);
		expect(u.map((x) => [x.name, x.system])).toEqual([
			['root', true],
			['atc', false],
			['nobody', true]
		]);
	});
	it('matches semver ranges used in engines fields', () => {
		expect(satisfies('v22.12.0', '>=22.12')).toBe(true);
		expect(satisfies('v22.11.0', '>=22.12')).toBe(false);
		expect(satisfies('v24.1.0', '^22.0.0')).toBe(false);
		expect(satisfies('v22.5.0', '22.x')).toBe(true);
		expect(satisfies('v26.15.0', '22 || 24 || 26')).toBe(true);
		expect(satisfies('v26.15.0', '*')).toBe(true);
		expect(satisfies('v26.15.0', '>=22 <26')).toBe(false);
	});
	it('maps a pm2 description', () => {
		const p = toProcess({
			name: 'web',
			pm_id: 3,
			pid: 100,
			monit: { memory: 1024, cpu: 2.5 },
			pm2_env: {
				status: 'online',
				pm_uptime: Date.now() - 5000,
				restart_time: 1,
				exec_mode: 'cluster_mode',
				instances: 2,
				username: 'web',
				pm_cwd: '/srv/apps/web'
			}
		});
		expect(p).toMatchObject({
			name: 'web',
			pmId: 3,
			pid: 100,
			status: 'online',
			restarts: 1,
			execMode: 'cluster',
			instances: 2,
			user: 'web',
			memoryBytes: 1024
		});
		expect(p.uptimeMs).toBeGreaterThanOrEqual(5000);
		expect(p.php).toBeUndefined();
	});
	it('names the PHP a process was started with', () => {
		const php = (args?: string[]) =>
			toProcess({ name: 'a', pm_id: 1, pm2_env: { status: 'online', args } }).php;
		expect(php(['/opt/x/php-server.sh', '8.4', '/srv/a/public'])).toBe('8.4');
		expect(php(['/srv/a/server.sh', '8.4'])).toBeUndefined();
		expect(php()).toBeUndefined();
	});
});
