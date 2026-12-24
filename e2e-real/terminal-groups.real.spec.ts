// A shell the panel opens for an account, on a real system as root: which groups it has.
// Review (whole-project analysis): node-pty sets the uid and the gid only, and the shell of an app
// account still had root's group (`groups=1000(app),0(root)`).
import { spawn } from 'node-pty';
import { describe, expect, it } from 'vitest';
import { asAccount } from '../agent/src/ops/terminal.ts';
import { needs } from './lib.js';

describe('a terminal opened as another account', () => {
	it.skipIf(!needs(process.getuid?.() === 0, 'terminal-groups.real: skipped, it needs root'))(
		'has the groups of that account and none of root',
		async () => {
			const started = asAccount(
				{ file: '/usr/bin/id', args: ['-G'] },
				{ name: 'nobody', gid: 65534 }
			);
			const out = await new Promise<string>((resolve) => {
				let text = '';
				const pty = spawn(started.file, started.args, {
					name: 'xterm',
					cols: 80,
					rows: 24,
					cwd: '/'
				});
				pty.onData((d) => (text += d));
				pty.onExit(() => resolve(text));
			});
			expect(out.trim().split(/\s+/)).toEqual(['65534']);
		}
	);
});
