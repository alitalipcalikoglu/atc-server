import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

it("puts the app's folders in front of a PATH that the start files set anew", () => {
	const home = mkdtempSync(join(tmpdir(), 'terminal-rc-'));
	writeFileSync(join(home, '.bashrc'), 'PATH=/usr/bin:/bin\n');
	try {
		const out = execFileSync(
			'/bin/bash',
			['--rcfile', resolve('install/terminal-rc'), '-i', '-c', 'echo "$PATH|$ATC_SHELL_PATH"'],
			{ env: { HOME: home, PATH: '/bin', ATC_SHELL_PATH: '/x/node/bin:/x/pm-bin' }, stdio: 'pipe' }
		);
		expect(String(out).trim().split('\n').at(-1)).toBe('/x/node/bin:/x/pm-bin:/usr/bin:/bin|');
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
