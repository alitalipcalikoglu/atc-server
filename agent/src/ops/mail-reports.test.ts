import { describe, expect, it, vi } from 'vitest';
import { listReports, readReports } from './mail-reports.ts';

const FOLDER = '1005a51d7cc82e6bbb060000ef3f8157';

describe('the mail with reports', () => {
	it('is looked for in every folder of the mailbox by the address it was sent to', async () => {
		const run = vi.fn(() =>
			Promise.resolve(
				`[{"mailbox-guid":"${FOLDER}","uid":"7","guid":"17.M1P2.host","size.physical":"1556"}]`
			)
		);
		const p = { box: 'a@x.test', to: 'mailreports@x.test', days: 30 };
		expect(await listReports(p, run)).toEqual({
			mails: [{ folder: FOLDER, uid: 7, guid: '17.M1P2.host', size: 1556 }]
		});
		expect(run).toHaveBeenCalledWith([
			...[
				'doveadm',
				'-f',
				'json',
				'fetch',
				'-u',
				'a@x.test',
				'mailbox-guid uid guid size.physical'
			],
			...['mailbox', '*', 'HEADER', 'To', 'mailreports@x.test', 'SAVEDSINCE', '30d']
		]);
	});
	it('is read by its number, and none is no error', async () => {
		const p = { box: 'a@x.test', folder: FOLDER, uids: [7, 9] };
		const run = vi.fn(() => Promise.resolve('[{"uid":"7","text":"From: b\\n\\nhi"}]'));
		expect(await readReports(p, run)).toEqual({ mails: [{ uid: 7, text: 'From: b\n\nhi' }] });
		expect(run.mock.calls[0]).toEqual([expect.arrayContaining(['uid', '7,9'])]);
		expect(await readReports(p, () => Promise.resolve(''))).toEqual({ mails: [] });
	});
});
