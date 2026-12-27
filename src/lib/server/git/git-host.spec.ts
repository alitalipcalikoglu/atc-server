import { beforeEach, describe, expect, it, vi } from 'vitest';

const answers = vi.hoisted(() => ({
	calls: [] as { url: string; method?: string; headers: Record<string, string>; body?: string }[],
	next: [] as { status: number; body: unknown; link?: string }[]
}));
vi.mock('#lib/server/platform/safe-fetch.js', () => ({
	safeFetch: (
		url: string,
		init: { method?: string; headers: Record<string, string>; body?: string }
	) => {
		answers.calls.push({ url, ...init });
		const a = answers.next.shift()!;
		return Promise.resolve({
			status: a.status,
			headers: new Headers(a.link ? { link: a.link } : {}),
			text: JSON.stringify(a.body)
		});
	}
}));
const { createPushHook, deletePushHook, getUser, listBranches, listRepos } =
	await import('./git-host.js');

const gitlab = { provider: 'gitlab', baseUrl: 'https://git.test', token: 'tok-12345' } as const;
const gitea = { provider: 'gitea', baseUrl: 'https://tea.test/git', token: 'tok-12345' } as const;
beforeEach(() => {
	answers.calls.length = 0;
	answers.next.length = 0;
});

describe('GitLab', () => {
	it('reads the user and the projects in any depth of groups', async () => {
		answers.next.push(
			{ status: 200, body: { id: 4, username: 'ada', name: 'Ada' } },
			{
				status: 200,
				link: '<https://git.test/api/v4/projects?page=2>; rel="next"',
				body: [
					{
						path_with_namespace: 'a/b/web',
						path: 'web',
						visibility: 'internal',
						default_branch: 'dev'
					}
				]
			},
			{ status: 200, body: [{ path_with_namespace: 'a/pub', path: 'pub', visibility: 'public' }] }
		);
		expect(await getUser(gitlab)).toMatchObject({ login: 'ada', id: 4 });
		expect(await listRepos(gitlab)).toMatchObject([
			{ fullName: 'a/b/web', owner: 'a/b', private: true, defaultBranch: 'dev' },
			{ fullName: 'a/pub', private: false, defaultBranch: 'main' }
		]);
		expect(answers.calls.every((c) => c.headers['private-token'] === 'tok-12345')).toBe(true);
	});
	it('adds and removes the push webhook with its secret', async () => {
		answers.next.push({ status: 201, body: { id: 9 } }, { status: 404, body: {} });
		expect(await createPushHook(gitlab, 'a/b/web', { url: 'https://p/x', secret: 's' })).toBe(9);
		expect(answers.calls[0].url).toBe('https://git.test/api/v4/projects/a%2Fb%2Fweb/hooks');
		expect(JSON.parse(answers.calls[0].body!)).toMatchObject({ token: 's', push_events: true });
		// a hook that is gone already is not an error
		await deletePushHook(gitlab, 'a/b/web', 9);
	});
	it('never follows a next page to another server with the token', async () => {
		answers.next.push({
			status: 200,
			link: '<https://evil.test/api/v4/x?page=2>; rel="next"',
			body: [{ name: 'main' }]
		});
		await expect(listBranches(gitlab, 'a/b')).rejects.toThrow(/another server/);
		expect(answers.calls).toHaveLength(1);
	});
	it('says which server refused, with its own words', async () => {
		answers.next.push({ status: 422, body: { message: { url: ['is blocked'] } } });
		await expect(createPushHook(gitlab, 'a/b', { url: 'x', secret: 's' })).rejects.toMatchObject({
			host: 'git.test',
			message: expect.stringContaining('is blocked') as string
		});
	});
});

describe('Gitea and Forgejo', () => {
	it('works under a path of the server, newest repository first', async () => {
		answers.next.push({
			status: 200,
			body: [
				{ full_name: 'a/old', name: 'old', private: false, updated_at: '2020-01-01' },
				{ full_name: 'a/new', name: 'new', private: true, updated_at: '2026-01-01' }
			]
		});
		expect((await listRepos(gitea)).map((r) => r.fullName)).toEqual(['a/new', 'a/old']);
		expect(answers.calls[0].url).toBe('https://tea.test/git/api/v1/user/repos?limit=50');
		expect(answers.calls[0].headers.authorization).toBe('token tok-12345');
	});
});
