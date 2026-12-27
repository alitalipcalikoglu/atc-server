// A file root writes for an account inside that account's own folder (`~/.ssh/authorized_keys`).
// The account can put a link where the folder or the file is expected; root following it would hand
// the account a folder or a file of the server (before: `~/.ssh -> /etc` made /etc the account's).
// So the folder is opened without following a link and everything after goes through that handle.
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rename, rm, type FileHandle } from 'node:fs/promises';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';

const codeOf = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;
const link = (path: string) =>
	new AgentError('forbidden', `${path} is a link or not what it should be: left untouched`);

/** More than any list of keys: a file that never ends must not fill the agent's memory. */
const OWN_TEXT_MAX = 1024 * 1024;

/** The whole text, counted as it is read: a file of the kernel says 0 bytes and may have no end. */
async function textOf(file: FileHandle): Promise<string | null> {
	const buf = Buffer.alloc(OWN_TEXT_MAX + 1);
	let at = 0;
	while (at < buf.length) {
		const { bytesRead } = await file.read(buf, at, buf.length - at);
		if (bytesRead === 0) return buf.toString('utf8', 0, at);
		at += bytesRead;
	}
	return null;
}

/**
 * Reads a file an account keeps in its own folder, as the SSH server would: a link is followed, but
 * what it leads to must be a plain file of the account or of root. A pipe left under the name held
 * the reader for ever, an endless device filled its memory. Empty when there is nothing of the kind.
 */
export async function readOwnFile(path: string, uid: number): Promise<string> {
	// not blocking: opening a pipe nobody writes to would wait
	const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => null);
	if (!file) return '';
	try {
		const st = await file.stat();
		if (!st.isFile() || (st.uid !== uid && st.uid !== 0)) return '';
		return (await textOf(file)) ?? '';
	} finally {
		await file.close();
	}
}

/**
 * Rewrites `folder/name` as `change` says, both owned by the account afterwards (0700 and 0600).
 * A missing folder is made, a missing file reads as empty. Refuses a link in either place.
 */
export async function rewriteOwnFile(
	folder: string,
	name: string,
	owner: { uid: number; gid: number },
	change: (old: string) => string | Promise<string>
): Promise<void> {
	await mkdir(folder, { mode: 0o700 }).catch((e: unknown) => {
		if (codeOf(e) === 'ENOENT') throw new AgentError('not_found', `${folder}: no home folder`);
		if (codeOf(e) !== 'EEXIST') throw e;
	});
	const dir = await open(
		folder,
		constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
	).catch((e: unknown) => {
		throw ['ELOOP', 'ENOTDIR'].includes(codeOf(e) ?? '') ? link(folder) : e;
	});
	try {
		await dir.chown(owner.uid, owner.gid);
		await dir.chmod(0o700);
		// the folder as it is open here, whatever its name points at by now
		const at = `/proc/self/fd/${dir.fd}`;
		let old = '';
		const file = await open(
			`${at}/${name}`,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
		).catch((e: unknown) => {
			if (codeOf(e) === 'ENOENT') return null;
			throw codeOf(e) === 'ELOOP' ? link(`${folder}/${name}`) : e;
		});
		if (file)
			try {
				if (!(await file.stat()).isFile()) throw link(`${folder}/${name}`);
				const text = await textOf(file);
				if (text === null)
					throw new AgentError('forbidden', `${folder}/${name} is too large: left untouched`);
				old = text;
			} finally {
				await file.close();
			}
		const text = await change(old);
		// a new file under a name nobody knows, then put in place: a link there is replaced, not followed
		const fresh = `${at}/.${name}.${randomBytes(6).toString('hex')}`;
		const out = await open(fresh, 'wx', 0o600);
		try {
			await out.writeFile(text);
			await out.chown(owner.uid, owner.gid);
			await out.chmod(0o600);
			await out.sync();
		} catch (e) {
			await rm(fresh, { force: true });
			throw e;
		} finally {
			await out.close();
		}
		await rename(fresh, `${at}/${name}`);
	} finally {
		await dir.close();
	}
}
