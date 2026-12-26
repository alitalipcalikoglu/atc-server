import { describe, expect, it, vi } from 'vitest';

const accounts = [
	{ id: 'ada', login: 'ada', provider: 'gitlab', baseUrl: 'https://git.test:8443' },
	{ id: 'hub', login: 'hub', provider: 'github', baseUrl: 'https://github.com' }
];
vi.mock('#lib/server/git/git-accounts.js', async (original) => ({
	...(await original<typeof import('#lib/server/git/git-accounts.js')>()),
	getGitAccount: (id: string) => accounts.find((a) => a.id === id),
	listGitAccounts: () => accounts
}));
const { readSource, replaceSource, sourceView } = await import('./source-input.js');
const { baseUrlField } = await import('#lib/server/git/git-account-actions.js');

describe('where the files come from', () => {
	it('reads a repository of an account, in any depth of groups', () => {
		const read = readSource({
			sourceKind: 'account',
			accountId: 'ada',
			repo: 'team/web/shop',
			branch: 'main',
			submodules: '1'
		});
		expect(read).toEqual({
			ok: true,
			source: {
				kind: 'git',
				url: 'https://git.test:8443/team/web/shop.git',
				branch: 'main',
				accountId: 'ada',
				repo: 'team/web/shop',
				submodules: true
			}
		});
		expect(read.ok && sourceView(read.source)).toMatchObject({
			webUrl: 'https://git.test:8443/team/web/shop',
			publicKey: '',
			submodules: true
		});
	});
	it('names each field that is wrong', () => {
		const wrong = (raw: Parameters<typeof readSource>[0]) => {
			const read = readSource(raw);
			return read.ok ? [] : Object.keys(read.fieldErrors).sort();
		};
		expect(wrong({ sourceKind: 'account', accountId: 'gone', repo: 'a/../b', branch: '' })).toEqual(
			['accountId', 'branch', 'repo']
		);
		expect(wrong({ sourceKind: 'git', url: 'http://x/y.git', branch: 'main' })).toEqual(['url']);
		expect(wrong({ url: 'https://git.test:3000/a/b.git', branch: 'main' })).toEqual([]);
	});
	it('keeps the key when the source changes, and the account when only the branch does', () => {
		const url = 'git@github.com:acme/shop.git';
		const account = {
			kind: 'git',
			url,
			branch: 'main',
			accountId: 'hub',
			repo: 'acme/shop'
		} as const;
		const keyed = { ...account, publicKey: 'ssh-ed25519 A' };
		const next = { kind: 'git', url, branch: 'dev' } as const;
		expect(replaceSource(keyed, next, undefined)).toEqual({ ...keyed, branch: 'dev' });
		// the form that shows both ways was asked for the address: the account lets go
		expect(replaceSource(keyed, next, 'git')).toEqual({ ...next, publicKey: 'ssh-ed25519 A' });
	});
});

describe('address of a Git server', () => {
	it('takes https with a port and a path, and nothing that could carry a secret or another host', () => {
		expect(baseUrlField.parse(' https://Git.Test:3000/git/ ')).toBe('https://git.test:3000/git');
		expect(baseUrlField.parse('https://codeberg.org')).toBe('https://codeberg.org');
		for (const bad of [
			'http://git.test',
			'https://a:b@git.test',
			'https://git.test/?x=1',
			'https://git.test/../x',
			'https://git.test:99999',
			'git.test',
			''
		])
			expect(baseUrlField.safeParse(bad).success, bad).toBe(false);
	});
});
