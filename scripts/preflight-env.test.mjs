// The trial start of a new release (install.sh `preflight`): what the other accounts of the server can
// see of it. Every account reads the arguments of every process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = readFileSync(new URL('../install.sh', import.meta.url), 'utf8');
const preflight = /^preflight\(\) \{[\s\S]*?^\}$/m.exec(SCRIPT)?.[0];

test('the keys of the panel reach the trial start through its environment, not its arguments', () => {
	assert.ok(preflight, 'preflight not found in install.sh');
	const dir = mkdtempSync(join(tmpdir(), 'preflight-'));
	try {
		for (const d of ['bin', 'conf', 'app', 'release']) mkdirSync(join(dir, d));
		writeFileSync(
			join(dir, 'conf/panel.env'),
			'APP_KEY=se cret$x==\n# note\nORIGIN=https://p.test\n'
		);
		// what is started: notes its arguments and its environment
		const stub = join(dir, 'bin/runuser');
		writeFileSync(stub, `#!/bin/sh\nprintf '%s\\n' "$@" > ${dir}/args\nenv > ${dir}/env\n`);
		chmodSync(stub, 0o755);
		execFileSync(
			'bash',
			[
				'-c',
				`set -euo pipefail
APP_DIR=${dir}/app CONF_DIR=${dir}/conf NODE_DIR=/node PANEL_USER=panel DB=x PREV=x version=1 SCRATCH=()
with_node_before() { :; }; chown() { :; }; panel_answers() { return 1; }; sleep() { command sleep 0.3; }
${preflight}
preflight ${dir}/release || true`
			],
			{ env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}` }, stdio: 'pipe' }
		);
		const args = readFileSync(join(dir, 'args'), 'utf8');
		const env = readFileSync(join(dir, 'env'), 'utf8');
		assert.ok(!args.includes('cret'), args);
		assert.match(args, /^-u\npanel\n--\n\/node\/bin\/node\n/);
		assert.match(env, /^APP_KEY=se cret\$x==$/m);
		assert.match(env, /^ORIGIN=https:\/\/p\.test$/m);
		assert.match(env, /^ATC_PREFLIGHT=1$/m);
		assert.match(env, /^DATABASE_URL=.*panel\.db$/m);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
