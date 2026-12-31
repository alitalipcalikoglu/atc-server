// The images a compose file names, held to a digest and let go again.
import {
	blockEnd,
	children,
	keyOf,
	toLines,
	unquote,
	valueOf
} from '#lib/server/docker/compose-lines.js';

/**
 * The file with the `image:` of each pinned service replaced by its digest reference
 * (`repo@sha256:…`); comments and every other line stay. A service without a pin keeps its line.
 * A pinned service without an `image:` line of its own (it comes from a `<<: *anchor` merge or an
 * `extends`, or the service only builds) gets one: a key of its own wins over both. `missed`: the
 * services of the file it could not pin (written on one line as `web: *base` or `web: {…}`); a
 * caller stops on them rather than start the tag's image. A pin for a service the file
 * does not have changes nothing: compose makes no container for it.
 */
export function pinImages(
	yaml: string,
	pins: Readonly<Record<string, string>>
): { yaml: string; missed: string[]; lines: PinnedLine[] } {
	const lines = toLines(yaml);
	const top = lines.findIndex((l) => !l.blank && l.indent === 0 && keyOf(l) === 'services');
	if (top < 0) return { yaml, missed: [], lines: [] };
	const changed: PinnedLine[] = [];
	const out: string[][] = lines.map((l) => [l.text]);
	const missed: string[] = [];
	for (const [service, at] of children(lines, top, blockEnd(lines, top, 0))) {
		const pin = pins[service];
		if (!pin) continue;
		const end = blockEnd(lines, at, lines[at].indent);
		const own = children(lines, at, end);
		const image = own.get('image');
		if (image !== undefined) {
			const now = `${' '.repeat(lines[image].indent)}image: ${pin}`;
			if (now !== lines[image].text) changed.push({ was: lines[image].text, now });
			out[image] = [now];
			continue;
		}
		// `web: *base` or `web: { … }`: nothing to add a key to
		if (valueOf(lines[at]) !== '') {
			missed.push(service);
			continue;
		}
		const first = lines.slice(at + 1, end).find((l) => !l.blank);
		const indent = first ? first.indent : lines[at].indent + 2;
		const now = `${' '.repeat(indent)}image: ${pin}`;
		changed.push({ was: null, now });
		out[at] = [lines[at].text, now];
	}
	return { yaml: out.flat().join('\n'), missed, lines: changed };
}

/** A line `pinImages` wrote and the one it stood for; null: there was none. */
export type PinnedLine = { was: string | null; now: string };

/**
 * The file with the lines from before the pins again. Everything else stays as it is now: what was
 * edited meanwhile, a pin the admin wrote or changed included.
 */
export function unpinned(yaml: string, pinned: readonly PinnedLine[]): string {
	const lines = yaml.split('\n');
	let from = 0;
	for (const { was, now } of pinned) {
		// in the order of the file; from the start again when the services were moved around
		const next = lines.indexOf(now, from);
		const at = next < 0 ? lines.indexOf(now) : next;
		if (at < 0) continue;
		lines.splice(at, 1, ...(was === null ? [] : [was]));
		from = at + (was === null ? 0 : 1);
	}
	return lines.join('\n');
}

/** Service → the image its own line names; one that reads a variable, or has no such line, is left out. */
export function serviceImages(yaml: string): Record<string, string> {
	const lines = toLines(yaml);
	const top = lines.findIndex((l) => !l.blank && l.indent === 0 && keyOf(l) === 'services');
	if (top < 0) return {};
	const out: Record<string, string> = {};
	for (const [service, at] of children(lines, top, blockEnd(lines, top, 0))) {
		const image = children(lines, at, blockEnd(lines, at, lines[at].indent)).get('image');
		const ref = image === undefined ? '' : unquote(valueOf(lines[image]));
		if (ref && !ref.includes('$')) out[service] = ref;
	}
	return out;
}
