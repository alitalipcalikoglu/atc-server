// audit 2026-12-23: the app's live log lost the lines written while its connection was away
import { describe, expect, it } from 'vitest';
import { replayThenFollow } from './log-replay.js';

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('a live log that begins with its recent lines', () => {
	it('sends the end of the log, then what is written from then on', async () => {
		const sent: string[] = [];
		let emit: (line: string) => void = () => {};
		replayThenFollow(
			() => Promise.resolve({ out: ['listening', 'GET /'], err: ['warn: slow'] }),
			(l) => sent.push(`${l.stream}:${l.line}`),
			() => {
				emit = (line) => sent.push(`live:${line}`);
				return () => {};
			}
		);
		expect(sent).toEqual([]);
		await settle();
		emit('GET /about');
		expect(sent).toEqual(['out:listening', 'out:GET /', 'err:warn: slow', 'live:GET /about']);
	});

	it('follows from here on when the recent lines cannot be read', async () => {
		let following = false;
		replayThenFollow(
			() => Promise.reject(new Error('pm2 does not answer')),
			() => {
				throw new Error('nothing to send');
			},
			() => {
				following = true;
				return () => {};
			}
		);
		await settle();
		expect(following).toBe(true);
	});

	it('never starts to follow a stream that was closed meanwhile, and stops one that follows', async () => {
		let started = 0;
		let stopped = 0;
		const follow = () => {
			started++;
			return () => void stopped++;
		};
		const recent = () => Promise.resolve({ out: ['a'], err: [] });
		replayThenFollow(recent, () => {}, follow)();
		await settle();
		expect(started).toBe(0);
		const stop = replayThenFollow(recent, () => {}, follow);
		await settle();
		stop();
		expect([started, stopped]).toEqual([1, 1]);
	});
});
