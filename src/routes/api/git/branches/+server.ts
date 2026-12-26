// GET /api/git/branches?account=<id>&repo=<owner/name>: the branches of a repository.
import type { Replies } from '#lib/api-replies.js';
import { json, error, type RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { gitMessage } from '#lib/server/git/git-account-actions.js';
import { accountBranches, getGitAccount, REPO_RE } from '#lib/server/git/git-accounts.js';

const query = z
	.object({ account: z.string().min(1).max(64), repo: z.string().regex(REPO_RE) })
	.strict();

export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const q = query.safeParse(Object.fromEntries(event.url.searchParams));
	if (!q.success) error(400, 'bad query');
	const row = getGitAccount(q.data.account);
	if (!row) error(404, 'account not found');
	try {
		return json({
			branches: await accountBranches(row, q.data.repo)
		} satisfies Replies['git/branches']);
	} catch (e) {
		return json({ error: gitMessage(e) }, { status: 502 });
	}
};
