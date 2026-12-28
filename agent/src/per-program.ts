// What a program says of itself (its version, its modules) changes only with its file. Pages ask for it
// at every load, and each answer started a program of tens of megabytes.
import { stat } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

/** The file a name on the search path stands for; null when there is none. */
async function fileOf(bin: string): Promise<string | null> {
	const tried = bin.includes('/')
		? [bin]
		: (process.env.PATH ?? '').split(delimiter).map((dir) => join(dir, bin));
	for (const path of tried) {
		const s = await stat(path).catch(() => null);
		if (s?.isFile()) return [path, s.dev, s.ino, s.size, s.mtimeMs].join(':');
	}
	return null;
}

/** `ask`, asked again only when the program is another file. An answer that failed is not kept. */
export function perProgram<T>(ask: (bin: string) => Promise<T>): (bin: string) => Promise<T> {
	const said = new Map<string, { file: string; answer: T }>();
	return async (bin) => {
		const file = await fileOf(bin);
		const before = said.get(bin);
		if (before && before.file === file) return before.answer;
		const answer = await ask(bin);
		if (file) said.set(bin, { file, answer });
		return answer;
	};
}
