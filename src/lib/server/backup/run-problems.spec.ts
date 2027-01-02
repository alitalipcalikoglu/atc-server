import { describe, expect, it } from 'vitest';
import { partsLog, type BackupPart } from './backup-runs.js';
import { type MarkCode, type MarkLabel, partLabel } from './part-labels.js';
import { readProblems } from './run-problems.js';

const T = '2026-12-28T00:00:00.000Z';
const part = (
	label: string,
	status: BackupPart['status'] = 'warning',
	inconsistent = false
): BackupPart => ({ label, status, startedAt: T, finishedAt: T, inconsistent });
const child = (kind: string, status: 'warning' | 'failed', log: string, error = '') => ({
	kind,
	status,
	log,
	error: error || null
});
const COUNTS = 'new 1, changed 0, unchanged 0, added 5 bytes';

describe('readProblems', () => {
	it('says nothing of parts that went well', () => {
		expect(readProblems(partsLog([part('files', 'ok')], 'kept 3'), [], {})).toEqual([]);
	});

	it('gives each part the lines its own record has', () => {
		const log = partsLog(
			[
				part('files'),
				part('db Shop'),
				part('docker gitea', 'warning', true),
				part('docker wiki/db', 'failed')
			],
			'kept 3'
		);
		const children = [
			child('files', 'warning', `${COUNTS}\nerror: open /srv/a: permission denied`),
			child('db:d1', 'warning', `${COUNTS}\nsubprocess docker: notice`),
			child('stack:gitea', 'warning', `copy of live database files (no dump): x\n${COUNTS}`),
			child('stack:wiki', 'failed', '', 'no such container')
		];
		expect(readProblems(log, children, { d1: 'Shop' })).toEqual([
			{
				code: 'unread',
				name: 'files',
				failed: false,
				detail: ['error: open /srv/a: permission denied']
			},
			{ code: 'dumpNotes', name: 'Shop', failed: false, detail: ['subprocess docker: notice'] },
			{ code: 'liveCopy', name: 'gitea', failed: false, detail: [] },
			{ code: 'partFailed', name: 'wiki/db', failed: true, detail: ['no such container'] }
		]);
	});

	// regression: six of the labels were written and never read, so an image that was not saved was
	// shown as "some files could not be read"
	const examples: Record<MarkCode, [MarkLabel, string]> = {
		notStopped: [partLabel.notStopped('Shop'), 'Shop'],
		databaseBusy: [partLabel.databaseBusy('Shop'), 'Shop'],
		databaseWaits: [partLabel.databaseWaits('Shop'), 'Shop'],
		notStarted: [partLabel.notStarted('Blog'), 'Blog'],
		stopTooLong: [partLabel.stopTooLong(), 'stopped apps'],
		settings: [partLabel.settings(2), '2'],
		notCovered: [partLabel.notCovered('/mnt/photos'), '/mnt/photos'],
		docker: [partLabel.docker(), 'docker'],
		volume: [partLabel.volume('wiki', 'data'), 'wiki: volume data'],
		upload: [partLabel.upload(7), '7'],
		image: [partLabel.image('wiki'), 'wiki'],
		notEvery: [partLabel.notEvery('wiki', 'db'), 'wiki/db'],
		unseen: [partLabel.unseen('wiki', '/v/data'), 'wiki: /v/data'],
		gapsUnread: [partLabel.gapsUnread(), 'what is in no backup'],
		kindsUnread: [partLabel.kindsUnread(), 'databases in volumes'],
		partsList: [partLabel.partsList(), 'list of parts']
	};
	it('reads back every label that is written', () => {
		expect(Object.keys(examples).sort()).toEqual(Object.keys(partLabel).sort());
		for (const [code, [label, name]] of Object.entries(examples))
			expect(readProblems(partsLog([part(label)], ''), [], {}), label).toEqual([
				{ code, name, failed: false, detail: [] }
			]);
	});

	it('says why an image was not saved, and leaves the record of the app to the app', () => {
		const log = partsLog([part('docker wiki'), part(partLabel.image('wiki'), 'failed')], '');
		const children = [
			child('stack:wiki', 'warning', `${COUNTS}\nerror: open /v/a: denied`),
			child('stack:wiki', 'failed', '', 'no space left on device')
		];
		expect(readProblems(log, children, {})).toEqual([
			{ code: 'unread', name: 'wiki', failed: false, detail: ['error: open /v/a: denied'] },
			{ code: 'image', name: 'wiki', failed: true, detail: ['no space left on device'] }
		]);
	});
});
