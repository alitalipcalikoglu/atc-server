// A file of `docker save`, looked into before the engine loads it. Loading gives every name in the
// file to an image, also one that is taken: a file with `postgres:17` in it would put its own image
// in the place of that one. The engine reads the file with other code than ours, so what two readers
// could take differently (a link, an extended header, a key in another spelling) is refused, not
// weighed: an image that does not come out of a backup is built again. That the lists read well says
// nothing of the layers: saved-content.ts looks at those.
import { open } from 'node:fs/promises';
import { z } from 'zod';
import { errMessage } from '../../src/lib/shared/error-message.ts';
import { contentIn, type Entry } from './saved-content.ts';

const BLOCK = 512;
const LIST_MAX = 1024 * 1024;
/** Entries of a file: each layer is one, and Docker allows 127 of them. */
const ENTRIES_MAX = 5000;
/** What `docker save` writes, and nothing else. */
const NAMES =
	/^(manifest\.json|index\.json|oci-layout|repositories|blobs\/(sha256\/([0-9a-f]{64})?)?|[0-9a-f]{64}(\.json|\/(VERSION|json|layer\.tar)?))$/;

const savedList = z
	.array(
		z.strictObject({
			Config: z.string(),
			RepoTags: z.array(z.string()).nullish(),
			Layers: z.array(z.string()).nullish(),
			Parent: z.string().optional(),
			LayerSources: z.unknown().optional()
		})
	)
	.length(1);
const savedIndex = z.strictObject({
	schemaVersion: z.number(),
	mediaType: z.string().optional(),
	manifests: z
		.array(
			z.strictObject({
				mediaType: z.string(),
				digest: z.string(),
				size: z.number(),
				platform: z.unknown().optional(),
				annotations: z.record(z.string(), z.string()).optional()
			})
		)
		.max(50)
});

/** The value of a text the engine cannot read as another one: a key written twice is no such text. */
function plainJson(text: string): unknown {
	try {
		const value = JSON.parse(text) as unknown;
		return JSON.stringify(value) === text.trim() ? value : undefined;
	} catch {
		return undefined;
	}
}

/** The entries of the file, with the text of the two lists; null for one with anything else in it. */
async function entriesOf(path: string): Promise<Map<string, Entry> | null> {
	const found = new Map<string, Entry>();
	await using file = await open(path, 'r');
	const { size: end } = await file.stat();
	const head = Buffer.alloc(BLOCK);
	for (let at = 0; found.size <= ENTRIES_MAX;) {
		if (at + BLOCK > end || (await file.read(head, 0, BLOCK, at)).bytesRead !== BLOCK) return null;
		if (head.every((b) => b === 0)) return found;
		const name = head.toString('latin1', 0, 100).replace(/\0.*$/s, '');
		const size = /^([0-7]{1,11})[\0 ]/.exec(head.toString('latin1', 124, 136))?.[1];
		const type = head.toString('latin1', 156, 157);
		// the rest of a long name
		const prefix = head.subarray(345, 500).some((b) => b !== 0);
		// a plain file or a folder, and called like one. The oldest form, without a type, is a folder
		// to some readers when its name ends with a slash, and what follows its header an entry
		const folder = name.endsWith('/');
		if (!NAMES.test(name) || found.has(name) || !size || type !== (folder ? '5' : '0') || prefix)
			return null;
		const bytes = parseInt(size, 8);
		const list = name === 'manifest.json' || name === 'index.json';
		if (bytes > (folder ? 0 : list ? LIST_MAX : Infinity)) return null;
		const text = Buffer.alloc(list ? bytes : 0);
		if (list) await file.read(text, 0, bytes, at + BLOCK);
		found.set(name, { at: at + BLOCK, bytes, text: text.toString('utf8') });
		at += BLOCK + Math.ceil(bytes / BLOCK) * BLOCK;
	}
	return null;
}

type Listed = z.infer<typeof savedList>[number];
/** The only name of the one image the lists tell of; null for lists with anything else in them. */
function nameIn(entries: Map<string, Entry>, image: Listed): string | null {
	const [tag, ...more] = image.RepoTags ?? [];
	if (tag === undefined || more.length > 0) return null;
	// what an engine with a containerd store reads
	const index = entries.get('index.json')?.text;
	if (index === undefined) return tag;
	const read = savedIndex.safeParse(plainJson(index));
	if (!read.success) return null;
	const short = tag.slice(tag.lastIndexOf(':') + 1);
	const same = read.data.manifests.every(({ annotations: a = {} }) => {
		const name = a['io.containerd.image.name'];
		const ref = a['org.opencontainers.image.ref.name'];
		return (
			(name === undefined || name === tag) && (ref === undefined || ref === tag || ref === short)
		);
	});
	return same ? tag : null;
}

/** `tag`: null for a file the engine is not given. `problem`: why its image cannot be made whole. */
export type SavedImage = { tag: string | null; content: string | null; problem: string | null };
/** Reads a file of `docker save` to its end: what it is called, and what is in it (`contentOf`). */
export async function readSaved(path: string): Promise<SavedImage> {
	const entries = await entriesOf(path);
	const list = savedList.safeParse(plainJson(entries?.get('manifest.json')?.text ?? ''));
	const tag = entries && list.success ? nameIn(entries, list.data[0]!) : null;
	if (!entries || !list.success || tag === null) return { tag: null, content: null, problem: null };
	return contentIn(path, entries, list.data[0]!).then(
		(content) => ({ tag, content, problem: null }),
		(e: unknown) => ({ tag, content: null, problem: errMessage(e).slice(0, 300) })
	);
}
