// Which lines of the source the browser tests ran on the server. V8 writes what each built module
// ran; the source maps of the build lead back to the files a person edits.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The lines of one file that the map of Istanbul has statements on: `{ "<line>": times }`. */
export function linesOf({ statementMap, s }) {
	const lines = {};
	for (const [id, at] of Object.entries(statementMap)) {
		const line = at.start.line;
		lines[line] = Math.max(lines[line] ?? 0, s[id]);
	}
	return lines;
}

/** Several `{ file: { line: times } }` as one: a line counts when any of them ran it. */
export function joined(parts) {
	const out = {};
	for (const part of parts)
		for (const [file, lines] of Object.entries(part)) {
			const into = (out[file] ??= {});
			for (const [line, times] of Object.entries(lines)) into[line] = (into[line] ?? 0) + times;
		}
	return out;
}

/** The shape of vitest's `json-summary`, which the report reads. */
export const summaryOf = (files) =>
	Object.fromEntries(
		Object.entries(files).map(([file, lines]) => {
			const times = Object.values(lines);
			return [file, { lines: { total: times.length, covered: times.filter((n) => n > 0).length } }];
		})
	);

const measured = (file) =>
	/^src\/.*\.ts$/.test(file) &&
	!/^src\/lib\/paraglide\/|\.spec\.ts$|(^|[/-])fake[\w-]*\.ts$/.test(file);

/** A module no test loaded: nothing of it was run. */
const untouched = (path) => ({
	scriptId: '0',
	url: pathToFileURL(path).href,
	functions: [
		{
			functionName: '',
			isBlockCoverage: true,
			ranges: [{ startOffset: 0, endOffset: readFileSync(path, 'utf8').length, count: 0 }]
		}
	]
});

/** Reads the folder `NODE_V8_COVERAGE` was set to; `convert` and `parse` come from the test runner. */
export async function readRaw(folder, root, { convert, parse }) {
	const parts = [];
	const built = join(root, 'build/server/');
	const modules = readdirSync(built, { recursive: true })
		.filter((name) => name.endsWith('.js') && existsSync(join(built, `${name}.map`)))
		.map((name) => join(built, name));
	const ran = readdirSync(folder).map(
		(name) => JSON.parse(readFileSync(join(folder, name), 'utf8')).result
	);
	for (const scripts of [...ran, modules.map(untouched)]) {
		for (const script of scripts) {
			if (!script.url.startsWith('file://')) continue;
			const path = fileURLToPath(script.url);
			if (!modules.includes(path)) continue;
			const code = readFileSync(path, 'utf8');
			const map = await convert({
				ast: parse(code),
				code,
				coverage: script,
				sourceMap: JSON.parse(readFileSync(`${path}.map`, 'utf8'))
			});
			parts.push(
				Object.fromEntries(
					Object.entries(map)
						.map(([file, data]) => [relative(root, file), linesOf(data)])
						.filter(([file]) => measured(file))
				)
			);
		}
	}
	return joined(parts);
}
