import { describe, expect, it } from 'vitest';
import { homeAttention } from './home-attention.js';

const quiet = {
	securityFindings: 0,
	unreadableSettings: [],
	backupIssues: [],
	openAlerts: 0,
	brokenChannels: [],
	panelUpdate: null
};

describe('homeAttention', () => {
	it('is empty when nothing needs a look', () => {
		expect(homeAttention(quiet)).toEqual([]);
	});

	it('names everything, the most serious first and the update last', () => {
		const list = homeAttention({
			securityFindings: 2,
			unreadableSettings: ['nightly'],
			backupIssues: ['failed'],
			openAlerts: 1,
			brokenChannels: ['E-posta'],
			panelUpdate: { version: '9.9.9' }
		});
		expect(list.map((a) => a.testid)).toEqual([
			'home-findings',
			'home-settings-unreadable',
			'home-backup',
			'home-alerts',
			'home-channels',
			'home-update'
		]);
		// only the update opens where it is; everything else says where it is dealt with
		expect(list.filter((a) => !a.link).map((a) => a.testid)).toEqual(['home-update']);
	});
});
