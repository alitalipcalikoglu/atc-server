// The swap file of the server and its line in fstab.
import type { OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { cleanup } from '../cancel.ts';
import { exec } from '../exec.ts';
import { serverMemory } from '../os/memory.ts';
import { rewriteSystemFile } from '../os/system-file.ts';
import { defineOp } from './registry.ts';
import { readFile, statfs } from 'node:fs/promises';

/** /proc/swaps → totals in bytes and the first swap file (not partition), if any. */
export function parseProcSwaps(text: string): OpResult<'system.settings'>['swap'] {
	let totalBytes = 0;
	let usedBytes = 0;
	let file: string | null = null;
	for (const line of text.split('\n').slice(1)) {
		const parts = line.trim().split(/\s+/);
		if (parts.length < 4) continue;
		const [name, type, size, used] = parts;
		totalBytes += Number(size) * 1024;
		usedBytes += Number(used) * 1024;
		if (type === 'file' && !file && name) file = name;
	}
	return { totalBytes, usedBytes, file };
}

/** Inside a container /proc/swaps lists the swap of the machine below, of which this server may
 * have none. */
export function swapOfServer(
	listed: OpResult<'system.settings'>['swap'],
	own: { swapTotalBytes: number; swapFreeBytes: number }
): OpResult<'system.settings'>['swap'] {
	if (own.swapTotalBytes >= listed.totalBytes) return listed;
	return {
		totalBytes: own.swapTotalBytes,
		usedBytes: own.swapTotalBytes - own.swapFreeBytes,
		file: own.swapTotalBytes > 0 ? listed.file : null
	};
}

/** Where the next swap file goes: never the name in use, so the old one can stay on meanwhile. */
export const nextSwapFile = (current: string | null): string =>
	current === '/swapfile' ? '/swapfile2' : '/swapfile';

/** fstab without the swap lines of `drop`, plus one for `add`. */
export function fstabWithSwap(fstab: string, drop: (string | null)[], add: string | null): string {
	const kept = fstab
		.split('\n')
		.filter((l) => !drop.includes(l.trim().split(/\s+/)[0] ?? ''))
		.join('\n')
		.replace(/\n+$/, '');
	return `${kept}\n${add ? `${add} none swap sw 0 0\n` : ''}`;
}

/** Left free on the disk and in memory by a swap change. */
const SWAP_MARGIN = 512 * 1024 ** 2;

const mb = (bytes: number): string => `${Math.round(bytes / 1024 ** 2)} MB`;

const SWAP_OFF_MS = 25 * 60_000;
const swapOff = (file: string) => exec('swapoff', [file], { timeoutMs: SWAP_OFF_MS });
/** Turns a new file off again: with the time `swapoff` needs, not the one of a short step. */
const backOff = (fn: () => Promise<void>) => cleanup(fn, SWAP_OFF_MS + 60_000);

const removeFile = (file: string) => exec('rm', ['-f', file], { timeoutMs: 60_000 });

// Any swap file can be replaced, whatever the installer called it; a swap partition is left alone.
// The new file is in use before the old one is turned off: its pages need somewhere to go, and a
// failure leaves the server with the swap it had.
defineOp('system.setSwap', async ({ sizeBytes }) => {
	const current = parseProcSwaps(await readFile('/proc/swaps', 'utf8').catch(() => ''));
	const old = current.file;
	const next = sizeBytes > 0 ? nextSwapFile(old) : null;
	if (next) {
		const disk = await statfs('/');
		const free = disk.bavail * disk.bsize;
		if (free < sizeBytes + SWAP_MARGIN)
			throw new AgentError(
				'conflict',
				`not enough disk space: ${mb(sizeBytes + SWAP_MARGIN)} needed, ${mb(free)} free`
			);
		await removeFile(next);
		try {
			await exec('fallocate', ['-l', String(sizeBytes), next], { timeoutMs: 600_000 });
			await exec('chmod', ['600', next], { timeoutMs: 10_000 });
			await exec('mkswap', [next], { timeoutMs: 120_000 });
			await exec('swapon', [next], { timeoutMs: 120_000 });
		} catch (e) {
			// in use already when the failure came after `swapon` (a cancel right behind it)
			await backOff(async () => {
				await swapOff(next).catch(() => undefined);
				await removeFile(next);
			});
			throw e;
		}
	} else if (old) {
		const free = (await serverMemory()).availableBytes;
		if (free < current.usedBytes + SWAP_MARGIN)
			throw new AgentError(
				'conflict',
				`not enough free memory to turn swap off: ${mb(current.usedBytes)} of swap is in use, ${mb(free)} of memory is free`
			);
	}
	if (old) {
		try {
			await swapOff(old);
		} catch (e) {
			if (next)
				await backOff(async () => {
					await swapOff(next);
					await removeFile(next);
				});
			throw e;
		}
	}
	// whole or not at all, and never from a file that could not be read
	await rewriteSystemFile(
		'/etc/fstab',
		(fstab) => fstabWithSwap(fstab, [old, next], next),
		(path) =>
			readFile(path, 'utf8').catch((e: unknown) => {
				// a server without the file has no line to lose
				if ((e as NodeJS.ErrnoException).code === 'ENOENT') return '';
				throw e;
			})
	);
	if (old) await removeFile(old);
	return { ok: true as const, totalBytes: sizeBytes };
});
