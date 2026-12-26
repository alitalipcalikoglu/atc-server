// GET /api/git/repos?account=<id>[&force=1]: the repositories an account can see (cached 60 s).
import type { Replies } from '#lib/api-replies.js';
import { json, error, type RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { gitMessage } from '#lib/server/git/git-account-actions.js';
import { accountRepos, getGitAccount } from '#lib/server/git/git-accounts.js';

const query = z
	.object({ account: z.string().min(1).max(64), force: z.enum(['0', '1']).optional() })
	.strict();

export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const q = query.safeParse(Object.fromEntries(event.url.searchParams));
	if (!q.success) error(400, 'bad query');
	const row = getGitAccount(q.data.account);
	if (!row) error(404, 'account not found');
	try {
		const repos = await accountRepos(row, { force: q.data.force === '1' });
		return json({
			repos: repos.map((r) => ({
				fullName: r.fullName,
				private: r.private,
				defaultBranch: r.defaultBranch,
				description: r.description,
				pushedAt: r.pushedAt
			}))
		} satisfies Replies['git/repos']);
	} catch (e) {
		return json({ error: gitMessage(e) }, { status: 502 });
	}
};
