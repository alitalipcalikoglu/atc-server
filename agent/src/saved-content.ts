// The layers and the config in a file of `docker save`: each is held to the sum its image names it by.
// The lists of the file read well while a layer is cut short, and the engine says so only at a restore.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { Writable, type Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createZstdDecompress } from 'node:zlib';
import { z } from 'zod';
import { contentOf } from './image-content.ts';

/** Where an entry lies in the file; `text`: of the two lists. */
export type Entry = { at: number; bytes: number; text: string };
const CONFIG_MAX = 4 * 1024 * 1024;

/** What an image is made of, as its config in the file tells it. */
const savedConfig = z.object({
	architecture: z.string(),
	os: z.string(),
	config: z
		.object({
			Env: z.array(z.string()).nullish(),
			Entrypoint: z.array(z.string()).nullish(),
			Cmd: z.array(z.string()).nullish(),
			User: z.string().optional(),
			WorkingDir: z.string().optional(),
			ExposedPorts: z.record(z.string(), z.unknown()).nullish(),
			Volumes: z.record(z.string(), z.unknown()).nullish()
		})
		.nullish(),
	rootfs: z.object({ diff_ids: z.array(z.string()).nullish() })
});

/** The sum of an entry, as it lies in the file or unpacked. */
async function sumOf(path: string, { at, bytes }: Entry, unpack?: Transform): Promise<string> {
	const hash = createHash('sha256');
	if (bytes === 0) return hash.digest('hex');
	const into = new Writable({
		write: (chunk: Buffer, _enc, done) => {
			hash.update(chunk);
			done();
		}
	});
	const from = createReadStream(path, { start: at, end: at + bytes - 1, highWaterMark: 1 << 20 });
	await (unpack ? pipeline(from, unpack, into) : pipeline(from, into));
	return hash.digest('hex');
}
async function startOf(path: string, { at }: Entry): Promise<Buffer> {
	await using file = await open(path, 'r');
	const head = Buffer.alloc(4);
	await file.read(head, 0, 4, at);
	return head;
}
/** Docker's own store saves layers unpacked, the one of containerd as the registry had them. */
async function unpackedSum(path: string, layer: Entry): Promise<string | null> {
	const head = (await startOf(path, layer)).toString('hex');
	if (head.startsWith('1f8b')) return sumOf(path, layer, createGunzip());
	if (head === '28b52ffd') return sumOf(path, layer, createZstdDecompress());
	return null;
}

/** Holds every part of the image to its sum; throws in words what is not as it should be. */
export async function contentIn(
	path: string,
	entries: Map<string, Entry>,
	image: { Config: string; Layers?: string[] | null }
): Promise<string> {
	const sums = new Map<string, string>();
	for (const [name, entry] of entries) {
		if (name.endsWith('/') || !name.startsWith('blobs/')) continue;
		const sum = await sumOf(path, entry);
		if (!name.endsWith(`/${sum}`)) throw new Error(`${name} is damaged`);
		sums.set(name, sum);
	}
	const own = entries.get(image.Config);
	if (!own || own.bytes > CONFIG_MAX) throw new Error('its config is missing');
	const raw = Buffer.alloc(own.bytes);
	await using file = await open(path, 'r');
	await file.read(raw, 0, own.bytes, own.at);
	const named = /([0-9a-f]{64})(\.json)?$/.exec(image.Config)?.[1];
	if (createHash('sha256').update(raw).digest('hex') !== named)
		throw new Error('its config is damaged');
	const config = savedConfig.parse(JSON.parse(raw.toString('utf8')));
	const layers = config.rootfs.diff_ids ?? [];
	const files = image.Layers ?? [];
	if (files.length !== layers.length)
		throw new Error(`it names ${layers.length} layers and holds ${files.length}`);
	for (const [i, layer] of layers.entries()) {
		const entry = entries.get(files[i]!);
		if (!entry) throw new Error(`layer ${i + 1} of ${layers.length} is missing`);
		const wanted = layer.replace(/^sha256:/, '');
		const sum = sums.get(files[i]!) ?? (await sumOf(path, entry));
		if (sum !== wanted && (await unpackedSum(path, entry)) !== wanted)
			throw new Error(`layer ${i + 1} of ${layers.length} is damaged`);
	}
	return contentOf({
		Architecture: config.architecture,
		Os: config.os,
		RootFS: { Layers: layers },
		Config: config.config
	});
}
