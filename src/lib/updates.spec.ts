import { describe, expect, it } from 'vitest';
import {
	notesBlocks,
	notesParts,
	changelogSection,
	cleanNotes,
	formatVersion,
	isFinished,
	keptPrevious,
	NOTES_MAX,
	pollOutcome,
	restartIsLate,
	releaseVersion,
	REPO_RE
} from './updates.js';

describe('updates helpers', () => {
	it('formats versions with exactly one v', () => {
		expect(formatVersion('1.2.3')).toBe('v1.2.3');
		expect(formatVersion('v1.2.3')).toBe('v1.2.3');
		expect(formatVersion('')).toBe('');
	});

	it('reads the version out of a release directory', () => {
		expect(releaseVersion('/opt/atc-server/releases/0.2.0-20261214100000')).toBe('0.2.0');
		expect(releaseVersion('/opt/atc-server/releases/1.0.0-rc.1-2026/')).toBe('1.0.0');
		expect(releaseVersion('')).toBe('');
	});

	it('classifies run states', () => {
		expect(isFinished('running')).toBe(false);
		expect(isFinished('unknown')).toBe(false);
		expect(isFinished('done')).toBe(true);
		expect(isFinished('rolled_back')).toBe(true);
		expect(keptPrevious('failed')).toBe(true);
		expect(keptPrevious('done')).toBe(false);
	});

	it('validates the repository shape', () => {
		expect(REPO_RE.test('owner/name')).toBe(true);
		expect(REPO_RE.test('owner')).toBe(false);
		expect(REPO_RE.test('a/b/c')).toBe(false);
		expect(REPO_RE.test('own er/name')).toBe(false);
	});

	it('normalises and bounds release notes', () => {
		expect(cleanNotes('  a\r\nb \n')).toBe('a\nb');
		expect(cleanNotes('x'.repeat(NOTES_MAX + 10))).toHaveLength(NOTES_MAX + 1);
	});

	// regression: a session that ended was shown as "the panel is restarting" without end
	it('tells a panel that refuses from one that restarts', () => {
		expect(pollOutcome(401, null)).toEqual({ kind: 'refused' });
		expect(pollOutcome(403, { error: 'forbidden' })).toEqual({ kind: 'refused' });
		expect(pollOutcome(503, { error: 'agent unavailable' })).toEqual({ kind: 'restarting' });
	});

	// regression: a panel that never came back was "restarting" for ever, with no next step
	it('calls a restart late after five minutes without an answer', () => {
		expect(restartIsLate(null, 1e12)).toBe(false);
		expect(restartIsLate(0, 4 * 60_000)).toBe(false);
		expect(restartIsLate(0, 6 * 60_000)).toBe(true);
	});

	it('treats a failed or malformed poll as a restarting panel', () => {
		expect(pollOutcome(502, null)).toEqual({ kind: 'restarting' });
		expect(pollOutcome(200, 'x')).toEqual({ kind: 'restarting' });
		expect(pollOutcome(200, { id: 'a', status: 'weird' })).toEqual({ kind: 'restarting' });
		const out = pollOutcome(200, { id: 'a', status: 'running', phase: 'build', log: ['x', 3] });
		expect(out).toEqual({
			kind: 'status',
			run: {
				id: 'a',
				status: 'running',
				phase: 'build',
				version: '',
				error: null,
				release: null,
				log: ['x']
			}
		});
	});
});

describe('changelogSection', () => {
	const log = [
		'# Changes',
		'## [Unreleased]',
		'## [1.2.0] - 2026-12-01',
		'### Added',
		'- two',
		'',
		'## [1.1.0] - 2026-11-01',
		'- one'
	].join('\r\n');
	it("takes one version's notes up to the next version", () => {
		expect(changelogSection(log, '1.2.0')).toBe('### Added\n- two');
		expect(changelogSection(log, 'v1.1.0')).toBe('- one');
	});
	it('is empty for a version the file does not list', () => {
		expect(changelogSection(log, '1.0.0')).toBe('');
		expect(changelogSection(log, '1.2')).toBe('');
	});
});

// regression: addresses and commands in the notes were shown with their backticks
describe('notesParts', () => {
	it('tells code from text and drops the marks', () => {
		expect(notesParts('`/services` is gone, see `a b`')).toEqual([
			{ text: '/services', code: true, strong: false },
			{ text: ' is gone, see ', code: false, strong: false },
			{ text: 'a b', code: true, strong: false }
		]);
		expect(notesParts('one ` alone')).toEqual([
			{ text: 'one ` alone', code: false, strong: false }
		]);
	});

	// the stars were shown as they are written
	it('tells strong text, with code in it, and leaves stars without their other end', () => {
		expect(notesParts('**Room, `a**b` too.** Rest')).toEqual([
			{ text: 'Room, ', code: false, strong: true },
			{ text: 'a**b', code: true, strong: true },
			{ text: ' too.', code: false, strong: true },
			{ text: ' Rest', code: false, strong: false }
		]);
		expect(notesParts('2 ** 3')).toEqual([
			{ text: '2 ', code: false, strong: false },
			{ text: '** 3', code: false, strong: false }
		]);
	});
});

describe('notesBlocks', () => {
	it('reads headings, bullet lists with wrapped lines and plain text', () => {
		expect(notesBlocks('### Added\n- one\n  more\n- two\n\nSee <b>x</b>')).toEqual([
			{ kind: 'heading', text: 'Added' },
			{ kind: 'list', items: ['one more', 'two'] },
			{ kind: 'text', text: 'See <b>x</b>' }
		]);
	});
});
