import { describe, expect, it } from 'vitest';
import { partsLog, type BackupPart } from './backup-runs.js';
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

	it.each([
		['db Shop: left running, not stopped again', 'notStopped', 'Shop'],
		['db Shop: busy', 'databaseBusy', 'Shop'],
		['start Blog', 'notStarted', 'Blog'],
		['stopped apps', 'stopTooLong', 'stopped apps'],
		['server settings (2 not read now)', 'settings', '2'],
		['not in the backup: /mnt/photos', 'notCovered', '/mnt/photos'],
		['docker', 'docker', 'docker'],
		['docker wiki: volume data', 'volume', 'wiki: volume data'],
		['upload to the remote disk (7 files still wait on this server)', 'upload', '7']
	])('knows "%s"', (label, code, name) => {
		expect(readProblems(partsLog([part(label)], ''), [], {})).toEqual([
			{ code, name, failed: false, detail: [] }
		]);
	});
});
