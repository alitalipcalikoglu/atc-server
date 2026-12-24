// Asked before a deploy, a backup or a stack begins, so that it does not stop half way: the agent
// refuses and watches each operation itself (agent/src/disk-guard.ts), this says it at the start.
import { fake } from '#lib/server/fake.js';
import { formatBytes } from '#lib/format.js';
import { lacking } from '#lib/shared/disk-room.js';
import * as m from '#lib/paraglide/messages.js';

export const noSpaceText = (d: {
	path: string;
	free: number;
	need: number;
	tight?: 'inodes';
}): string =>
	d.tight === 'inodes'
		? m.agent_error_no_inodes({ path: d.path })
		: m.agent_error_no_space({
				path: d.path,
				free: formatBytes(d.free),
				need: formatBytes(d.need)
			});

/** Throws when one of the disks these paths lie on has no room for work that fills it. */
export async function needRoom(...paths: string[]): Promise<void> {
	if (fake()) return;
	const short = await lacking(paths);
	if (short) throw new Error(noSpaceText(short));
}
