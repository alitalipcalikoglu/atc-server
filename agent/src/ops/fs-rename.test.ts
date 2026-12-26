import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const points = vi.hoisted((): string[] => []);
vi.mock('../mounts.ts', async (original) => ({
	...(await original<Record<string, unknown>>()),
	mountPoints: () => Promise.resolve(['/', ...points])
}));
const { callOp } = await import('./op-call.ts');
await import('./fs.ts');

const dir = mkdtempSync(join(tmpdir(), 'fs-rename-'));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// audit 2026-12-26: a rename took a disk mounted below the folder along to the new name
it('moves no folder a disk is mounted in', async () => {
	mkdirSync(join(dir, 'app/files'), { recursive: true });
	points.push(join(dir, 'app/files'));
	const move = () =>
		callOp('fs.rename', { from: join(dir, 'app'), to: join(dir, 'old'), overwrite: false });
	await expect(move()).rejects.toMatchObject({ code: 'forbidden' });
	expect(existsSync(join(dir, 'app/files'))).toBe(true);
	points.length = 0;
	await move();
	expect(existsSync(join(dir, 'old/files'))).toBe(true);
});
