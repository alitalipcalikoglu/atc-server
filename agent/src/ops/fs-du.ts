// How much a folder takes.
import { lstat } from 'node:fs/promises';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { exec } from '../exec.ts';
import { defineOp } from './registry.ts';

defineOp('fs.du', async ({ path, files, onDisk }) => {
	// a path that is not there is that, not a folder of 0 bytes
	if (!(await lstat(path).catch(() => null)))
		throw new AgentError('not_found', `${path}: no such file or folder`);
	const r = await exec('du', [...(onDisk ? ['-sx', '-B1'] : ['-sb']), '--', path], {
		timeoutMs: 600_000,
		worker: true,
		okCodes: [0, 1]
	});
	const size = duSize(r, path);
	if (files === false) return { ...size, files: 0 };
	const f = await exec('find', [path, '-type', 'f', '-printf', '.'], {
		timeoutMs: 600_000,
		worker: true,
		maxOutputBytes: 64 * 1024 * 1024,
		okCodes: [0, 1]
	});
	const incomplete = size.incomplete === true || f.code !== 0;
	return { bytes: size.bytes, files: f.stdout.length, ...(incomplete ? { incomplete } : {}) };
});

/**
 * What `du` measured. It ends with 1 when it could not read a part of the tree (a folder it may
 * not open, a file that went while it counted): the figure is then what it did read, and is marked
 * so. No figure at all is an error; it used to be "0 bytes" (audit 2026-12-23).
 */
export function duSize(
	r: { code: number; stdout: string; stderr: string },
	path: string
): { bytes: number; incomplete?: true } {
	const first = r.stdout.split('\t')[0] ?? '';
	if (!/^\d+$/.test(first.trim()))
		throw new AgentError(
			'exec_failed',
			`${path}: its size could not be measured: ${r.stderr.trim().split('\n').pop() || `du exited with ${r.code}`}`
		);
	return { bytes: Number(first), ...(r.code !== 0 ? { incomplete: true as const } : {}) };
}
