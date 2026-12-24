// audit 2026-12-23: `docker events` and `tail -F` were programs of their own for as long as a page
// was open; the same is read from the engine's socket and from the file
import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { followContainerEvents, followFile, type ContainerChange } from './follow.ts';

const dir = mkdtempSync(join(tmpdir(), 'atc-follow-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const until = async (ok: () => boolean, ms = 4000): Promise<void> => {
	const end = Date.now() + ms;
	while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
	expect(ok()).toBe(true);
};
const event = (action: string, name: string): string =>
	JSON.stringify({
		Type: 'container',
		Action: action,
		Actor: { ID: 'abc', Attributes: { name } }
	}) + '\n';

describe("the engine's container events, from its socket", () => {
	it('tells the changes, says when the stream opens and opens it again after it ended', async () => {
		const socketPath = join(dir, 'docker.sock');
		const asked: string[] = [];
		let n = 0;
		const engine = http.createServer((req, res) => {
			asked.push(decodeURIComponent(req.url ?? ''));
			res.writeHead(200, { 'content-type': 'application/json' });
			// in pieces, as the engine sends them; then the daemon "stops"
			const line = event(n++ === 0 ? 'die' : 'start', 'web');
			res.write(line.slice(0, 20));
			res.write(line.slice(20) + event('exec_start: sh', 'web'));
			setTimeout(() => res.destroy(), 30);
		});
		await new Promise<void>((r) => engine.listen(socketPath, r));
		const stop = new AbortController();
		const changes: ContainerChange[] = [];
		let opened = 0;
		try {
			followContainerEvents(socketPath, (c) => changes.push(c), stop.signal, {
				onOpen: () => opened++,
				backoffMs: [20, 40],
				steadyMs: 60_000
			});
			await until(() => changes.length >= 2);
			expect(changes.slice(0, 2).map((c) => `${c.name} ${c.action}`)).toEqual([
				'web die',
				'web start'
			]);
			expect(opened).toBeGreaterThanOrEqual(2);
			expect(asked[0]).toBe('/events?filters={"type":["container"]}');
		} finally {
			stop.abort();
			engine.closeAllConnections();
			await new Promise((r) => engine.close(r));
		}
		const after = asked.length;
		await new Promise((r) => setTimeout(r, 120));
		expect(asked.length).toBe(after);
	});

	// audit 2026-12-23: a Docker installed while a page was open was not followed
	it('follows an engine that is installed later as soon as its socket is there', async () => {
		const socketPath = join(dir, 'later.sock');
		const stop = new AbortController();
		let opened = 0;
		// the wait between tries is far longer than the test: only the socket's appearing brings it in
		followContainerEvents(socketPath, () => undefined, stop.signal, {
			onOpen: () => opened++,
			backoffMs: [60_000, 60_000],
			appearMs: 20
		});
		await new Promise((r) => setTimeout(r, 100));
		const engine = http.createServer((_req, res) => {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.write(event('start', 'web'));
		});
		await new Promise<void>((r) => engine.listen(socketPath, r));
		try {
			await until(() => opened === 1);
		} finally {
			stop.abort();
			engine.closeAllConnections();
			await new Promise((r) => engine.close(r));
		}
	});

	it('waits and tries again where no Docker is, and ends with its signal', async () => {
		const stop = new AbortController();
		const changes: ContainerChange[] = [];
		followContainerEvents(join(dir, 'none.sock'), (c) => changes.push(c), stop.signal, {
			backoffMs: [10, 20]
		});
		await new Promise((r) => setTimeout(r, 80));
		stop.abort();
		expect(changes).toEqual([]);
	});
});

describe('the lines added to a file', () => {
	it('are told from the moment it is followed, through a rotation too', async () => {
		const own = mkdtempSync(join(dir, 'log-'));
		const path = join(own, 'pm2.log');
		writeFileSync(path, 'old line\n');
		const stop = new AbortController();
		const lines: string[] = [];
		followFile(path, (l) => lines.push(l), stop.signal, { retryMs: 20 });
		await new Promise((r) => setTimeout(r, 60));
		appendFileSync(path, 'first\nsec');
		appendFileSync(path, 'ond\n');
		await until(() => lines.length >= 2);
		expect(lines).toEqual(['first', 'second']);
		// rotated: the old file is moved away and a new, shorter one takes its name
		renameSync(path, `${path}.1`);
		writeFileSync(path, 'new\n');
		await until(() => lines.includes('new'));
		stop.abort();
		appendFileSync(path, 'after the end\n');
		await new Promise((r) => setTimeout(r, 80));
		expect(lines).not.toContain('after the end');
		expect(lines).not.toContain('old line');
	});

	it('waits for a folder that is not there yet', async () => {
		const stop = new AbortController();
		const lines: string[] = [];
		followFile(join(dir, 'later', 'pm2.log'), (l) => lines.push(l), stop.signal, { retryMs: 20 });
		await new Promise((r) => setTimeout(r, 50));
		stop.abort();
		expect(lines).toEqual([]);
	});
});
