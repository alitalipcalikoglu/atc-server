// Mounts of a stack that have come to lead out of its folder: Docker follows the links on the way at
// every start of a container, so a start needs the same look as the file had.
import { isUtf8 } from 'node:buffer';
import { readlink, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { resolveIn } from '../../../src/lib/shared/compose-risk.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { api, json } from './docker-engine.ts';

export type Mount = { Type?: string; Name?: string; Source?: string };

/**
 * Where a path leads once every link in it is followed, one name at a time as the kernel does: `..`
 * counts from the folder really stood in. A name that is not there yet is taken as it is and the
 * walk goes on: Docker makes a missing folder of a mount itself, as root, behind whatever link
 * stands on the way. Null: a link that leads round in a circle, or a name that cannot be looked at.
 */
async function leadsTo(path: string): Promise<string | null> {
	const names = path.split('/');
	let at = '/';
	for (let links = 0; names.length > 0;) {
		const name = names.shift()!;
		if (name === '' || name === '.') continue;
		if (name === '..') {
			at = dirname(at);
			continue;
		}
		const next = join(at, name);
		try {
			const raw = await readlink(next, { encoding: 'buffer' });
			// read as text it would name another file than the one the kernel goes to
			if (!isUtf8(raw)) return null;
			const target = raw.toString();
			if (++links > 40) return null;
			if (target.startsWith('/')) at = '/';
			names.unshift(...target.split('/'));
		} catch (e) {
			// EINVAL: there, and no link
			if (!['EINVAL', 'ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? ''))
				return null;
			at = next;
		}
	}
	return at;
}

/**
 * Whether a path ends outside `root` (itself followed already). Read both ways: Docker tidies the
 * source of a bind mount before it follows it, the kernel takes the folder of a volume as written,
 * where `link/../x` is beside what the link leads to.
 */
export async function leavesFolder(path: string, root: string): Promise<boolean> {
	for (const p of new Set([path, resolveIn('/', path)])) {
		const real = await leadsTo(p);
		if (real === null || (real !== root && !real.startsWith(`${root}/`))) return true;
	}
	return false;
}

/** The folder of the server a named volume stands for, when it is set up as one. */
async function deviceOf(name: string): Promise<string | undefined> {
	const v = json<{ Driver?: string; Options?: Record<string, string> | null }>(
		await api('GET', `/volumes/${encodeURIComponent(name)}`, undefined, 20_000)
	);
	const { type = '', o = '', device } = v.Options ?? {};
	const bind = ['', 'none'].includes(type.toLowerCase()) || /(^|,)r?bind(,|$)/.test(o);
	return bind ? device : undefined;
}

/**
 * The mounts of a project's containers that lead out of its folder by now. A mount that never was
 * in the folder is what the file asked for and was judged with it.
 */
export async function strayMounts(mounts: readonly Mount[], dir: string): Promise<string[]> {
	const root = await realpath(dir).catch(() => dir.replace(/\/+$/, ''));
	const roots = [dir, root].map((d) => resolveIn('/', d));
	const out = new Set<string>();
	const volumes = new Set<string>();
	const look = async (what: string, path: string | undefined): Promise<void> => {
		if (!path) return;
		// compared the way the file was judged: `//`, `/./` and `/../` must not take a path out of the
		// look (security review of 1.68.11).
		const at = resolveIn('/', path);
		if (!roots.some((d) => at === d || at.startsWith(`${d}/`))) return;
		if (await leavesFolder(path, root)) out.add(`${what} is a link out of the project (${path})`);
	};
	for (const { Type, Source, Name } of mounts)
		if (Type === 'bind') await look('bind mount', Source);
		else if (Type === 'volume' && Name && !volumes.has(Name)) {
			volumes.add(Name);
			await look(`volume ${Name}`, await deviceOf(Name));
		}
	return [...out];
}

/** The folder of a stack of the panel: `<its data>/stacks/<project>`. */
const isStack = (dir: string, project: string): boolean => dir.endsWith(`/stacks/${project}`);

/**
 * The same look for one container of a stack, by the folder Compose wrote on it. A project started
 * outside the panel is not judged: its file never was either.
 *
 * `stops`: it is about to be stopped and started again, which one that Docker deletes when it ends
 * (`--rm`) would not survive.
 */
export async function containerStaysIn(id: string, stops = false): Promise<void> {
	const c = json<{
		Mounts?: Mount[];
		HostConfig?: { AutoRemove?: boolean };
		State?: { Running?: boolean };
		Config?: { Labels?: Record<string, string> | null };
	}>(await api('GET', `/containers/${encodeURIComponent(id)}/json`, undefined, 20_000));
	if (stops && c.HostConfig?.AutoRemove && c.State?.Running)
		throw new AgentError(
			'conflict',
			'not stopped: Docker deletes this container when it ends (--rm)',
			{
				reason: 'auto_remove'
			}
		);
	const labels = c.Config?.Labels ?? {};
	const dir = labels['com.docker.compose.project.working_dir'];
	const project = labels['com.docker.compose.project'];
	if (!dir || !project || !isStack(dir, project)) return;
	const dangers = await strayMounts(c.Mounts ?? [], dir);
	if (dangers.length)
		throw new AgentError('forbidden', `not started: ${dangers.join('; ')}`, { dangers });
}
