// A Compose file as it is written, before Compose resolves it. Two things are read here that the
// resolved file no longer shows: which other files it takes in (`include`, `extends`), and from
// where. Compose fetches a remote one over the network and reads any file as root; the values of an
// `env_file` of an `include` are put in place of `${VARIABLES}` and leave no trace of where they
// came from. Pure: no file is read here; the caller reads the files named and
// asks again for each of them.
import { errMessage } from '#lib/shared/error-message.js';
import { parseAllDocuments } from 'yaml';
import { resolveIn } from './compose-risk.ts';

type Dict = Record<string, unknown>;
const dict = (v: unknown): Dict =>
	typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Dict) : {};
const list = (v: unknown): unknown[] =>
	Array.isArray(v) ? v : v === undefined || v === null ? [] : [v];

/** The longest file that is parsed, and the most aliases one may resolve (a "billion laughs"). */
export const RAW_MAX_BYTES = 256 * 1024;
const MAX_ALIASES = 200;

/**
 * The documents of a file as plain values, anchors and `<<` merges resolved. A file this reader and
 * Compose could read differently (a key written twice, a syntax error) is not read at all.
 */
export function parseCompose(text: string): { docs: unknown[]; error: string | null } {
	if (text.length > RAW_MAX_BYTES) return { docs: [], error: 'the file is too long' };
	try {
		const docs = parseAllDocuments(text, { merge: true, uniqueKeys: true, version: '1.2' });
		if (!Array.isArray(docs)) return { docs: [], error: null };
		const out: unknown[] = [];
		for (const d of docs) {
			const first = d.errors[0];
			if (first) return { docs: [], error: first.message.split('\n')[0] ?? 'syntax error' };
			out.push(d.toJS({ maxAliasCount: MAX_ALIASES }));
		}
		return { docs: out, error: null };
	} catch (e) {
		return { docs: [], error: errMessage(e) };
	}
}

/**
 * Why a path to another file of the project is not taken; null: it is one. Written out in full: a
 * variable in it would be filled in by Compose after this was read.
 */
function strayPath(path: unknown, from: string, root: string, yaml: boolean): string | null {
	if (typeof path !== 'string' || path === '') return 'not a path';
	if (path.includes('$')) return 'has a variable in it';
	// an address: Compose fetches Git repositories and registry artifacts
	if (/[:@#]/.test(path) || /^(github\.com|gitlab\.com|bitbucket\.org)\//i.test(path))
		return 'not a file of the project';
	if (path.startsWith('~')) return 'outside the project';
	if (!(resolveIn(from, path) + '/').startsWith(root)) return 'outside the project';
	if (yaml && !/\.ya?ml$/i.test(path)) return 'not a .yaml file';
	return null;
}

const dirOf = (path: string): string => path.slice(0, path.lastIndexOf('/'));

export type RawRefs = {
	/** What is refused, in the words of `composeDangers`. */
	dangers: string[];
	/**
	 * Other Compose files of the project this one takes in, resolved: to be read the same way.
	 * `base`: the folder the relative paths in it start at, which an `include` may choose.
	 */
	files: { path: string; base: string }[];
	/** Files whose values are put into the file, resolved: they must be files of the project too. */
	envFiles: string[];
	/**
	 * `env_file` and `label_file` of a service whose path has a variable in it: which file that is,
	 * only the resolved file says, and only a Compose that leaves these entries in it.
	 */
	vague: string[];
};

/**
 * What one document of a Compose file takes from other files. `base`: the folder its relative paths
 * start at; `projectDir`: the folder nothing may leave.
 */
export function composeRefs(doc: unknown, base: string, projectDir: string): RawRefs {
	const root = projectDir.replace(/\/+$/, '') + '/';
	const out: RawRefs = { dangers: [], files: [], envFiles: [], vague: [] };
	const top = dict(doc);
	/** The path resolved; null when it is refused. */
	const take = (what: string, path: unknown, yaml = false): string | null => {
		const why = strayPath(path, base, root, yaml);
		if (!why) return resolveIn(base, path as string);
		out.dangers.push(`${what}: ${why} (${typeof path === 'string' ? path : typeof path})`);
		return null;
	};
	const takeValues = (what: string, path: unknown): void => {
		const at = take(what, path);
		if (at !== null) out.envFiles.push(at);
	};
	for (const entry of list(top.include)) {
		const long = typeof entry === 'object' && entry !== null;
		const inc = dict(entry);
		const paths = (long ? list(inc.path) : [entry]).map((path) => take('include', path, true));
		if (long && paths.length === 0) out.dangers.push('include: names no file');
		// the folder the paths of the included files start at: the one named, or that of the first
		const [first] = paths;
		const from =
			inc.project_directory === undefined
				? first && dirOf(first)
				: take('include: project_directory', inc.project_directory);
		if (!from) continue;
		for (const path of paths) if (path) out.files.push({ path, base: from });
		const values = list(inc.env_file);
		for (const path of values) takeValues('include: env_file', path);
		// without a file of its own it gets the values of that folder
		if (values.length === 0) out.envFiles.push(`${from}/.env`);
	}
	for (const section of ['services', 'jobs'])
		for (const [name, raw] of Object.entries(dict(top[section]))) {
			// Files Compose reads as root and hands to the container. Judged here as well as in the
			// resolved file: a Compose that resolves them away leaves nothing there to judge.
			for (const key of ['env_file', 'label_file'])
				for (const entry of list(dict(raw)[key])) {
					const path = typeof entry === 'object' && entry !== null ? dict(entry).path : entry;
					if (typeof path === 'string' && path.includes('$')) out.vague.push(`${name}: ${key}`);
					else takeValues(`${name}: ${key}`, path);
				}
			const ext = dict(raw).extends;
			// a service of the same file, by its name
			if (ext === undefined || ext === null || typeof ext === 'string') continue;
			const file = dict(ext).file;
			if (file === undefined || file === null) continue;
			const path = take(`${name}: extends`, file, true);
			if (path) out.files.push({ path, base: dirOf(path) });
		}
	return out;
}

/** Whether a document takes anything from another file: a file that stands alone has no such key. */
export function standsAlone(doc: unknown): boolean {
	const top = dict(doc);
	if (list(top.include).length > 0) return false;
	return ['services', 'jobs'].every((section) =>
		Object.values(dict(top[section])).every((svc) => {
			const ext = dict(svc).extends;
			return ext === undefined || ext === null || typeof ext === 'string';
		})
	);
}
