import { tempDir } from '#lib/shared/temp-dir-testing.js';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

it("puts the app's folders in front of a PATH that the start files set anew", () => {
	const home = tempDir('terminal-rc-');
	writeFileSync(join(home, '.bashrc'), 'PATH=/usr/bin:/bin\n');
	const out = execFileSync(
		'/bin/bash',
		['--rcfile', resolve('install/terminal-rc'), '-i', '-c', 'echo "$PATH|$ATC_SHELL_PATH"'],
		{ env: { HOME: home, PATH: '/bin', ATC_SHELL_PATH: '/x/node/bin:/x/pm-bin' }, stdio: 'pipe' }
	);
	expect(String(out).trim().split('\n').at(-1)).toBe('/x/node/bin:/x/pm-bin:/usr/bin:/bin|');
});
