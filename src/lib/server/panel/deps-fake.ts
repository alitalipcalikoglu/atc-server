// The panel's own dependencies on the made-up server of the browser tests: Caddy has an update,
// and so has curl.
import { answering } from '#lib/server/agent/checked.js';
import { upgradedPackages } from '#lib/server/host/system-fake.js';
import { CURRENT_VERSION } from '#lib/server/panel/updates.js';
import type { OpResult } from '#lib/shared/agent/ops.js';
import { SYSTEM_PACKAGE_IDS } from '#lib/shared/deps.js';

type RawItem = OpResult<'deps.status'>['items'][number];

const itemsNow = (upgraded: ReadonlySet<string>): RawItem[] => [
	{
		id: 'agent',
		source: 'panel',
		package: null,
		installed: true,
		version: CURRENT_VERSION,
		candidate: null,
		unit: 'atc-agent',
		active: true
	},
	{
		id: 'node',
		source: 'panel',
		package: null,
		installed: true,
		version: 'v26.15.0',
		candidate: null,
		unit: null,
		active: null
	},
	{
		id: 'pm2',
		source: 'panel',
		package: null,
		installed: true,
		version: '6.0.14',
		candidate: null,
		unit: 'pm2-root.service',
		active: true
	},
	{
		id: 'caddy',
		source: 'package',
		package: 'caddy',
		installed: true,
		version: upgraded.has('caddy') ? '2.10.2' : '2.10.0',
		candidate: '2.10.2',
		unit: 'caddy',
		active: true
	},
	{
		id: 'docker',
		source: 'package',
		package: 'docker-ce',
		installed: true,
		version: '5:28.3.2-1~ubuntu.22.04~jammy',
		candidate: '5:28.3.2-1~ubuntu.22.04~jammy',
		unit: 'docker',
		active: true
	},
	{
		id: 'fail2ban',
		source: 'package',
		package: 'fail2ban',
		installed: true,
		version: '0.11.2-6',
		candidate: '0.11.2-6',
		unit: 'fail2ban',
		active: false
	},
	{
		id: 'firewall',
		source: 'package',
		package: 'ufw',
		installed: true,
		version: '0.36.1-4ubuntu0.1',
		candidate: '0.36.1-4ubuntu0.1',
		unit: 'ufw',
		active: true
	},
	{
		id: 'git',
		source: 'package',
		package: 'git',
		installed: true,
		version: '1:2.34.1-1ubuntu1.15',
		candidate: '1:2.34.1-1ubuntu1.15',
		unit: null,
		active: null
	},
	{
		id: 'restic',
		source: 'release',
		package: null,
		installed: false,
		version: null,
		candidate: '0.20.0',
		unit: null,
		active: null
	},
	...SYSTEM_PACKAGE_IDS.map((id): RawItem => ({
		id,
		source: 'package',
		package: id,
		installed: true,
		version: id === 'curl' && !upgraded.has(id) ? '1.0-1' : '1.0-1ubuntu1',
		candidate: '1.0-1ubuntu1',
		unit: null,
		active: null
	}))
];

export const fakeAgent = answering({
	'deps.status': ({ refresh }) => {
		// a refresh "finds" the update again, so each run of the tests starts the same
		if (refresh) upgradedPackages.clear();
		return {
			items: itemsNow(upgradedPackages),
			checkedAt: new Date().toISOString()
		};
	}
});
