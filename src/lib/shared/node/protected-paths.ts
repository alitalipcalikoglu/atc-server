// Paths that no operation deletes, moves or replaces. The agent refuses them; the panel asks first, so
// that nothing is begun that the agent would refuse half way.
import { resolve } from 'node:path';
import { DEFAULT_REPO_PATH } from '../agent/ops.ts';

const PROTECTED = new Set([
	'/',
	'/bin',
	'/boot',
	'/dev',
	'/etc',
	'/lib',
	'/lib64',
	'/proc',
	'/root',
	'/run',
	'/sbin',
	'/sys',
	'/usr',
	'/var',
	'/opt',
	'/home',
	'/opt/atc-server',
	'/etc/atc-server',
	'/var/lib/atc-server'
]);
const SYSTEM = [
	'/bin',
	'/boot',
	'/dev',
	'/etc',
	'/lib',
	'/lib64',
	'/proc',
	'/root',
	'/run',
	'/sbin'
];
/** A folder of the system or anything in one: where a link of a backup is not followed to. */
export const isSystem = (path: string): boolean =>
	isProtected(path) ||
	[...SYSTEM, '/sys', '/usr', '/opt/atc-server'].some((dir) =>
		`${resolve(path)}/`.startsWith(`${dir}/`)
	);

/** System roots, and the default backup repository with everything in it and above it. */
export function isProtected(path: string): boolean {
	const p = resolve(path);
	return (
		PROTECTED.has(p) ||
		`${p}/`.startsWith(`${DEFAULT_REPO_PATH}/`) ||
		DEFAULT_REPO_PATH.startsWith(`${p}/`)
	);
}
