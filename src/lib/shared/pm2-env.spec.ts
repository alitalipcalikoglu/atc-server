import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isPm2Name, withoutPm2Names } from './pm2-env.js';

const PM2 = join(process.cwd(), 'node_modules/pm2/lib');

describe('names pm2 reads itself', () => {
	// regression (audit): `env: { uid: 0 }` in a repository's ecosystem file started its app as root
	it('does not let a variable choose the account or the program', () => {
		const r = withoutPm2Names({
			uid: '0',
			gid: '0',
			exec_interpreter: '/bin/sh',
			node_args: 'x',
			pm_out_log_path: '/etc/cron.d/x',
			ATC_CLUSTER_INSTANCES: '2',
			API_KEY: 'k',
			port: '1'
		});
		expect(r.env).toEqual({ API_KEY: 'k', port: '1' });
		expect(r.dropped).toHaveLength(6);
	});

	// a new pm2 that reads one more field has to be looked at before it is used
	it('covers every field the daemon of the installed pm2 reads', () => {
		const files = [
			...readdirSync(join(PM2, 'God')).map((f) => join(PM2, 'God', f)),
			...['God.js', 'Worker.js', 'Watcher.js'].map((f) => join(PM2, f))
		];
		const read = new Set<string>();
		for (const f of files)
			for (const m of readFileSync(f, 'utf8').matchAll(
				/(?:pm2_env|env_copy|new_env)(?:\.|\[')([A-Za-z_]+)/g
			))
				if (m[1]) read.add(m[1]);
		expect(read.size).toBeGreaterThan(40);
		expect([...read].filter((k) => !isPm2Name(k))).toEqual([]);
	});
});
