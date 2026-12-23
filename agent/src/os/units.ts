// Starts of system services that an administrator ordered.
import { exec } from '../exec.ts';

/**
 * systemd counts the starts of a unit (five in ten seconds unless the unit says otherwise) and
 * refuses the next one: its guard against a service that keeps falling over. Settings saved a few
 * times in a row are not that, and the refused start leaves the service down: SSH with nobody able
 * to sign in, the VPN with the panel behind it. Called before a start or restart that a person
 * ordered, the count begins anew.
 */
export async function forgetStarts(...units: string[]): Promise<void> {
	if (units.length === 0) return;
	// a name systemd has not loaded is an error of its own (1), the others are still dealt with
	await exec('systemctl', ['reset-failed', '--', ...units], {
		timeoutMs: 30_000,
		okCodes: [0, 1]
	}).catch(() => undefined);
}
