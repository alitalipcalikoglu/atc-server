// Git LFS for repositories that keep files in it; installed the first time one is deployed.
import { defineOp } from './registry.ts';
import { ensurePackage } from './remote-disks.ts';

defineOp('git.lfs.ensure', async (_p, ctx) => {
	await ensurePackage('git-lfs', ctx.emit);
	return { ok: true as const };
});
