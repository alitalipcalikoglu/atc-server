// Restarting and switching off the server.
import { exec } from '../exec.ts';
import { defineOp } from './registry.ts';

defineOp('system.reboot', async () => {
	await exec('systemctl', ['reboot', '--no-wall'], { timeoutMs: 10_000 });
	return { ok: true as const };
});

defineOp('system.poweroff', async () => {
	await exec('systemctl', ['poweroff'], { timeoutMs: 10_000 });
	return { ok: true as const };
});
