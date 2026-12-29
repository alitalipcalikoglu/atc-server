// What stands between a stolen token and a signed release is set on GitHub, not in this repository:
// asked of GitHub itself before every tag (scripts/release.sh), since a setting changed by hand there
// leaves no trace here. `node scripts/release-guards.mjs` tells it at any time.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ENVIRONMENT = 'release';
const KEY = 'RELEASE_SIGNING_KEY';

/**
 * `wrong`: what holds the release back. `known`: what stands open and cannot be closed by a setting
 * alone, said at every release so that nobody takes it for closed.
 */
export function judge({ environment, policies, keys, repoKeys, rulesets, workflow, people }) {
	const wrong = [];
	const known = [];
	const review = environment.protection_rules?.find((r) => r.type === 'required_reviewers');
	if (!review?.reviewers?.length) wrong.push('a release is signed without anybody approving it');
	if (environment.can_admins_bypass !== false)
		wrong.push('an administrator of the repository can pass over the approval');
	const custom = environment.deployment_branch_policy?.custom_branch_policies === true;
	if (!custom || !policies.length || policies.some((p) => p.type !== 'tag' || p.name !== 'v*'))
		wrong.push(`the environment ${ENVIRONMENT} is open to more than the tags v*`);
	if (!keys.includes(KEY)) wrong.push(`${KEY} is not in the environment ${ENVIRONMENT}`);
	const loose = repoKeys.filter((name) => name.startsWith(KEY));
	if (loose.length)
		wrong.push(`${loose.join(', ')} can be read by every workflow of the repository`);
	if (workflow.default_workflow_permissions !== 'read')
		wrong.push('the token of a workflow may write to the repository unless it says otherwise');
	const tags = rulesets.filter(
		(r) =>
			r.target === 'tag' &&
			r.enforcement === 'active' &&
			!r.bypass_actors?.length &&
			r.conditions?.ref_name?.include?.includes('refs/tags/v*') &&
			!r.conditions.ref_name.exclude?.length
	);
	const types = new Set(tags.flatMap((r) => r.rules.map((x) => x.type)));
	if (!types.has('update') || !types.has('deletion'))
		wrong.push('the tag of a release can be moved or deleted');

	if (review && !review.prevent_self_review)
		known.push(
			people > 1
				? 'whoever sends the tag can approve it too, though the repository has other people: turn "Prevent self-review" on'
				: 'whoever sends the tag approves it too: with one account there is nobody else to ask'
		);
	const spare = keys.filter((name) => name.startsWith(KEY) && name !== KEY);
	if (spare.length)
		known.push(`${spare.join(', ')} is on GitHub too: a spare key belongs somewhere else alone`);
	return { wrong, known };
}

function ask() {
	const api = (path) =>
		JSON.parse(execFileSync('gh', ['api', `repos/{owner}/{repo}/${path}`], { encoding: 'utf8' }));
	const names = (path) => api(path).secrets.map((s) => s.name);
	const environment = api(`environments/${ENVIRONMENT}`);
	return {
		environment,
		policies: environment.deployment_branch_policy?.custom_branch_policies
			? api(`environments/${ENVIRONMENT}/deployment-branch-policies`).branch_policies
			: [],
		keys: names(`environments/${ENVIRONMENT}/secrets?per_page=100`),
		repoKeys: names('actions/secrets?per_page=100'),
		rulesets: api('rulesets?per_page=100').map((r) => api(`rulesets/${r.id}`)),
		workflow: api('actions/permissions/workflow'),
		people: api('collaborators?per_page=100').length
	};
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	const { wrong, known } = judge(ask());
	for (const line of known) console.log(`release guards: known: ${line}`);
	for (const line of wrong) console.error(`release guards: ${line}`);
	if (wrong.length) process.exit(1);
	console.log('release guards: the settings on GitHub are as they should be');
}
