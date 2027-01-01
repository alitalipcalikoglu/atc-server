import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	addressKeys,
	answerProblems,
	fillIn,
	newerVersion,
	templateSchema,
	type StoreTemplate
} from '#lib/store.js';
import {
	generateSecret,
	envFile,
	envOfVersion,
	panelValues,
	resolveAnswers
} from '#lib/server/store/answers.js';

const tpl = (over: Partial<StoreTemplate> = {}): StoreTemplate =>
	templateSchema.parse({
		id: 'demo',
		name: 'Demo',
		description: 'A demo app.',
		category: 'other',
		version: '1.0.0',
		fields: [
			{ key: 'ADMIN_PASSWORD', label: 'Password', type: 'password', generate: true },
			{ key: 'ADMIN_USER', label: 'User', type: 'text', required: true, default: 'admin' }
		],
		web: { service: 'web', port: 80 },
		compose: 'services:\n  web:\n    image: nginx:1\n',
		...over
	});

describe('answers', () => {
	it('checks required, typed and quoted answers', () => {
		const t = tpl({
			fields: [
				{ key: 'A', label: 'A', type: 'text', required: true, generate: false },
				{ key: 'P', label: 'P', type: 'password', required: true, generate: true },
				{ key: 'D', label: 'D', type: 'domain', required: false, generate: false },
				{ key: 'N', label: 'N', type: 'port', required: false, generate: false },
				{
					key: 'S',
					label: 'S',
					type: 'select',
					required: false,
					generate: false,
					options: [{ value: 'x', label: 'X' }]
				}
			]
		});
		expect(answerProblems(t, {})).toEqual({ A: 'required' });
		expect(answerProblems(t, { A: "it's", D: 'nope', N: '70000', S: 'y' })).toEqual({
			D: 'invalid',
			N: 'invalid',
			S: 'invalid'
		});
		expect(answerProblems(t, { A: 'ok', D: 'app.example.com', N: '8080', S: 'x' })).toEqual({});
	});

	// regression: a password with a / or an @ installed an app that never reached its database
	it('takes no password an address of the app would be cut short by', () => {
		const key = (name: string) =>
			({ key: name, label: name, type: 'password', required: false, generate: true }) as const;
		const t = tpl({
			compose: `services:
  web:
    environment:
      DATABASE_URL: postgres://app:\${DB}@db:5432/app
      REDIS_URL: "redis://:\${CACHE:-x}@cache:6379"
      ADMIN: \${ADMIN}
      SITE: https://example.test/?a=\${ADMIN}&b=c@d
`,
			fields: ['DB', 'CACHE', 'ADMIN'].map(key)
		});
		const all = (v: string) => answerProblems(t, { DB: v, CACHE: v, ADMIN: v });
		for (const bad of ['a/b', 'a@b', 'a b', 'a#b', 'a%b', 'pärola'])
			expect(all(bad), bad).toEqual({ DB: 'address', CACHE: 'address' });
		expect(all('Good_one-1.~')).toEqual({});
		expect(all(generateSecret())).toEqual({});
		expect([...addressKeys('  REDISCLI_AUTH: ${CACHE}\n')]).toEqual(['CACHE']);
	});

	// what is asked of the owner is what the templates need, found without a list to keep
	it('finds them in the templates of the store', () => {
		const of = (id: string) => [
			...addressKeys(readFileSync(`src/lib/server/store/builtin/${id}/compose.yaml`, 'utf8'))
		];
		expect(of('docmost').sort()).toEqual(['CACHE_PASSWORD', 'DB_PASSWORD']);
		expect(of('nextcloud')).toEqual(['CACHE_PASSWORD']);
		expect(of('miniflux')).toEqual(['DB_PASSWORD']);
	});

	it('fills defaults, makes empty generated passwords and keeps earlier answers', () => {
		const t = tpl();
		const first = resolveAnswers(t, { ADMIN_USER: '' });
		expect(first.values.ADMIN_USER).toBe('admin');
		expect(first.values.ADMIN_PASSWORD).toMatch(/^[A-Za-z0-9_-]{32}$/);
		expect(first.generated).toEqual(['ADMIN_PASSWORD']);
		const again = resolveAnswers(t, {}, first.values);
		expect(again.values).toEqual(first.values);
		expect(again.generated).toEqual([]);
	});

	it('writes the .env literally and adds the panel keys', () => {
		expect(envFile({ A: 'p$ss w"rd', ...panelValues('blog', 'blog.example.com') })).toBe(
			"A='p$ss w\"rd'\nATC_STACK='blog'\nATC_DOMAIN='blog.example.com'\nATC_URL='https://blog.example.com'\nATC_HTTPS='true'\n"
		);
		expect(panelValues('x', null)).toEqual({
			ATC_STACK: 'x',
			ATC_DOMAIN: '',
			ATC_URL: '',
			ATC_HTTPS: 'false'
		});
		// a site without HTTPS gives the app a plain address
		expect(panelValues('x', 'a.example.com', false)).toMatchObject({
			ATC_URL: 'http://a.example.com',
			ATC_HTTPS: 'false'
		});
	});

	it('fills notes and compares versions numerically', () => {
		expect(
			fillIn('Sign in as ${USER} at ${ATC_URL}; ${MISSING}', {
				USER: 'admin',
				ATC_URL: 'https://a.b'
			})
		).toBe('Sign in as admin at https://a.b; ${MISSING}');
		expect(newerVersion('1.10.0', '1.9.3')).toBe(true);
		expect(newerVersion('1.0', '1.0.0')).toBe(false);
		expect(newerVersion('1.0.0', '1.0.1')).toBe(false);
	});

	it('refuses a panel key as a field and a generated non-password', () => {
		expect(() =>
			tpl({ fields: [{ key: 'ATC_URL', label: 'x', type: 'text' }] as never })
		).toThrow();
		expect(() =>
			tpl({ fields: [{ key: 'X', label: 'x', type: 'text', generate: true }] as never })
		).toThrow();
	});

	// regression: the file was written anew from the answers of the install: a sign-up closed in it by
	// hand was open again after the next version, and a changed password was the old one
	it('keeps the .env as it is for a new version, and adds what that brings', () => {
		const file = [
			'# mine',
			"SIGNUP='false'",
			'export SMTP_PASS="a$b"',
			"NOTE=''",
			"CLEARED=''",
			"EXTRA='1'",
			"ATC_URL='http://old.test'",
			''
		].join('\n');
		const values = {
			SIGNUP: 'true',
			SMTP_PASS: 'old',
			NOTE: 'new default',
			CLEARED: 'x',
			ADDED: 'y',
			TOLD: 'z'
		};
		const recorded = { SIGNUP: 'true', SMTP_PASS: 'old', NOTE: '', CLEARED: 'x' };
		const own = { ATC_URL: 'https://new.test' };
		const env = envOfVersion(file, { compose: '' }, { values, recorded, told: ['TOLD'] }, own);
		expect(env.trim().split('\n')).toEqual([
			'# mine',
			"SIGNUP='false'",
			'export SMTP_PASS="a$b"',
			"CLEARED=''",
			"EXTRA='1'",
			"NOTE='new default'",
			"ADDED='y'",
			"TOLD='z'",
			"ATC_URL='https://new.test'"
		]);
		// what is answered now stands over the file
		const again = envOfVersion(env, { compose: '' }, { values, recorded, told: ['SIGNUP'] }, own);
		expect(again).toContain("SIGNUP='true'");
		expect(again).not.toContain("SIGNUP='false'");
	});

	it('leaves the line of an open question out where the file makes that difference', () => {
		const t = { compose: 'x: ${NOTE-default}' };
		const answers = { values: { NOTE: '' }, recorded: {}, told: [] };
		expect(envOfVersion("NOTE=''\nA='1'\n", t, answers, {}).trim()).toBe("A='1'");
	});
});
