// The names and numbers of the accounts and groups of the server, read once for many files.
import { youngerThan } from '../../src/lib/shared/age.ts';
import { readFile } from 'node:fs/promises';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';

let idCache: { users: Map<number, string>; groups: Map<number, string>; at: number } | null = null;
export async function ids() {
	if (idCache && youngerThan(idCache.at, 30_000)) return idCache;
	const parse = async (file: string) => {
		const m = new Map<number, string>();
		for (const line of (await readFile(file, 'utf8').catch(() => '')).split('\n')) {
			const [name, , id] = line.split(':');
			if (name && id) m.set(Number(id), name);
		}
		return m;
	};
	idCache = {
		users: await parse('/etc/passwd'),
		groups: await parse('/etc/group'),
		at: Date.now()
	};
	return idCache;
}
/** Drop the users/groups cache (after useradd/userdel). */
export function invalidateIds() {
	idCache = null;
}
/**
 * The number of a name. One that the remembered lists do not have is looked up once more in the
 * files themselves: an account made a moment ago by something else (`useradd` in a shell, a package)
 * exists, and "not found" would be wrong for as long as the lists are remembered.
 */
async function idOf(kind: 'users' | 'groups', name: string): Promise<number | undefined> {
	if (/^\d+$/.test(name)) return Number(name);
	const find = (list: Map<number, string>): number | undefined => {
		for (const [id, n] of list) if (n === name) return id;
		return undefined;
	};
	const known = idCache;
	const id = find((await ids())[kind]);
	// read for this question already: the answer is the one of the files
	if (id !== undefined || idCache !== known) return id;
	invalidateIds();
	return find((await ids())[kind]);
}
export async function resolveUser(name: string): Promise<number> {
	const uid = await idOf('users', name);
	if (uid === undefined) throw new AgentError('not_found', `user ${name} not found`);
	return uid;
}
export async function resolveGroup(name: string): Promise<number> {
	const gid = await idOf('groups', name);
	if (gid === undefined) throw new AgentError('not_found', `group ${name} not found`);
	return gid;
}
