import { isIP } from 'node:net';

/** Whether `address` is this machine and nothing outside it. */
export function isLoopback(address: string): boolean {
	const a = address.startsWith('::ffff:') ? address.slice(7) : address;
	return isIP(a) === 4 ? a.startsWith('127.') : a === '::1';
}
