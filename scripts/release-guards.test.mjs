import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judge } from './release-guards.mjs';

const reviewers = (more = {}) => ({
	type: 'required_reviewers',
	prevent_self_review: true,
	reviewers: [{ type: 'User' }],
	...more
});
const tagRules = (more = {}) => ({
	target: 'tag',
	enforcement: 'active',
	bypass_actors: [],
	conditions: { ref_name: { include: ['refs/tags/v*'], exclude: [] } },
	rules: [{ type: 'update' }, { type: 'deletion' }],
	...more
});
const good = {
	environment: {
		can_admins_bypass: false,
		deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
		protection_rules: [{ type: 'branch_policy' }, reviewers()]
	},
	policies: [{ name: 'v*', type: 'tag' }],
	keys: ['RELEASE_SIGNING_KEY'],
	repoKeys: [],
	rulesets: [tagRules()],
	workflow: { default_workflow_permissions: 'read' },
	people: 1
};
const environment = (more) => ({ environment: { ...good.environment, ...more } });

test('settings as they should be hold nothing back', () => {
	assert.deepEqual(judge(good), { wrong: [], known: [] });
});

for (const [what, change, says] of [
	['no approval', environment({ protection_rules: [] }), /without anybody/],
	[
		'an approval of nobody',
		environment({ protection_rules: [reviewers({ reviewers: [] })] }),
		/without anybody/
	],
	['a way around for administrators', environment({ can_admins_bypass: true }), /pass over/],
	['every branch', environment({ deployment_branch_policy: null }), /more than the tags/],
	[
		'a branch beside the tags',
		{ policies: [...good.policies, { name: 'main', type: 'branch' }] },
		/more than the tags/
	],
	['no key', { keys: [] }, /is not in the environment/],
	['the key for every workflow', { repoKeys: ['RELEASE_SIGNING_KEY'] }, /every workflow/],
	['tokens that write', { workflow: { default_workflow_permissions: 'write' } }, /may write/],
	[
		'tags that move',
		{ rulesets: [tagRules({ rules: [{ type: 'deletion' }] })] },
		/moved or deleted/
	],
	['rules that are off', { rulesets: [tagRules({ enforcement: 'evaluate' })] }, /moved or deleted/],
	['rules some are free of', { rulesets: [tagRules({ bypass_actors: [{}] })] }, /moved or deleted/]
])
	test(`${what} holds the release back`, () => {
		const { wrong } = judge({ ...good, ...change });
		assert.equal(wrong.length, 1);
		assert.match(wrong[0], says);
	});

test('what one account cannot close is said, and is no reason to stop', () => {
	const own = environment({ protection_rules: [reviewers({ prevent_self_review: false })] });
	const alone = judge({ ...good, ...own });
	assert.deepEqual(alone.wrong, []);
	assert.match(alone.known[0], /nobody else to ask/);
	assert.match(judge({ ...good, ...own, people: 2 }).known[0], /Prevent self-review/);
	const spare = judge({ ...good, keys: ['RELEASE_SIGNING_KEY', 'RELEASE_SIGNING_KEY_NEXT'] });
	assert.match(spare.known[0], /RELEASE_SIGNING_KEY_NEXT/);
});
