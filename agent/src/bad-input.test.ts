// The same as src/lib/server/bad-input.spec.ts for what the agent reads: the frames of its socket,
// the listings of archives, and the parameters of every operation.
import { describe, expect, it } from 'vitest';
import { troubles } from '../../src/lib/shared/bad-input-testing.ts';
import { FrameReader, frameIdOf, requestFrame } from '../../src/lib/shared/agent/protocol.ts';
import { parseJsonLog } from './json-log.ts';
import { ArchiveListing, escapes } from './ops/archives.ts';
import { parseMultiplexed } from './ops/docker-engine.ts';
import { getOp } from './ops/registry.ts';
import { ops as all } from '../../src/lib/shared/agent/ops.ts';
import { parseCrontab } from './ops/tasks.ts';
import { parseUfwAdded, parseUfwNumbered } from './os/ufw.ts';
import { parseKeygenLine } from './sshd-settings.ts';
import './ops/all.ts';

const FRAMES = [
	`{"id":"1","op":"fs.list","params":{"path":"/srv"}}\n{"id":"2","op":"agent.cancel","params":{"id":"1"}}\n`,
	`{"id":"a","op":"docker.containers"}\n\n`
];
const ZIP = '     1234  2026-01-02 10:00   site/index.html\n        0  2026-01-02 10:00   site/\n';
const TAR =
	'-rw-r--r-- 0/0            1234 2026-01-02 10:00 ./site/index.html\ndrwxr-xr-x 0/0 0 2026-01-02 10:00 ./site/\n';
const PARAMS = [
	'{"path":"/srv/apps/a","to":"/srv/apps/b","name":"x","id":"web","lines":100}',
	'{"id":"web","action":"start","env":{"A":"1"},"port":8080,"active":true,"list":["a"]}',
	'[]',
	'null',
	'7',
	'"x"'
];

describe('what reaches the agent, broken in every way', () => {
	it('reads the same frames however they are cut into pieces', () => {
		const read = (text: string, size: number): string[] => {
			const got: string[] = [];
			const r = new FrameReader();
			for (let i = 0; i < text.length; i += size)
				r.push(text.slice(i, i + size), (l) => got.push(l));
			return got;
		};
		expect(
			troubles(
				FRAMES,
				(t) => [read(t, 1), read(t, 7), read(t, 20_001)],
				(all) => new Set(all.map((x) => JSON.stringify(x))).size !== 1 && 'depends on the pieces'
			)
		).toEqual([]);
		expect(troubles(FRAMES, frameIdOf)).toEqual([]);
	});

	it('lets no name out of an archive', () => {
		for (const [kind, text] of [
			['zip', ZIP],
			['tar', TAR]
		] as const)
			expect(
				troubles(
					[text],
					(t) => {
						const l = new ArchiveListing(kind);
						t.split('\n').every((line) => l.take(line));
						return l;
					},
					(l) =>
						(l.topFolder !== null &&
							(escapes(l.topFolder) || l.topFolder.includes('/')) &&
							'names a folder outside') ||
						(!Number.isSafeInteger(l.entries) && 'counts wrongly')
				),
				kind
			).toEqual([]);
	});

	it('stands broken output of the programs it runs', () => {
		expect(
			troubles(['{"log":"a\\n","stream":"stdout","time":"2026-01-02T00:00:00Z"}\n'], parseJsonLog)
		).toEqual([]);
		expect(
			troubles(['\u0001\0\0\0\0\0\0\u0002ab'], (t) => parseMultiplexed(Buffer.from(t, 'latin1')))
		).toEqual([]);
		expect(
			troubles(['# x\nPATH=/bin\n*/5 * * * * root cd / && x\n@daily y\n'], (t) =>
				parseCrontab(t, true)
			)
		).toEqual([]);
		expect(
			troubles(
				['[ 1] 22/tcp                     ALLOW IN    Anywhere                   # ssh\n'],
				parseUfwNumbered
			)
		).toEqual([]);
		expect(
			troubles(["ufw allow from 10.0.0.0/8 to any port 22 proto tcp comment 'x'\n"], parseUfwAdded)
		).toEqual([]);
		expect(troubles(['256 SHA256:abc user@host (ED25519)'], parseKeygenLine)).toEqual([]);
	});

	it('checks the parameters of every operation without throwing', () => {
		const ops = (Object.keys(all) as (keyof typeof all)[]).filter((op) => getOp(op));
		expect(ops.length).toBeGreaterThan(100);
		for (const op of ops)
			expect(
				troubles(PARAMS, (t) => {
					let given: unknown;
					try {
						given = JSON.parse(t);
					} catch {
						return null;
					}
					requestFrame.safeParse({ id: '1', op, params: given });
					return getOp(op)!.params.safeParse(given ?? {});
				}),
				op
			).toEqual([]);
	});
});
