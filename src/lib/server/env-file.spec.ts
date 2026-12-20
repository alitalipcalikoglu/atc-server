import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ENV_KEYS_VAR, envFileStep } from './env-file.js';

describe('env file of a release', () => {
	let dir: string;
	beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'atc-env-'))));
	afterEach(() => rmSync(dir, { recursive: true, force: true }));
	const step = () => envFileStep(process.execPath, dir);
	const write = (env: Record<string, string>) =>
		execFileSync(step().cmd, step().args, {
			cwd: dir,
			env: { ...env, [ENV_KEYS_VAR]: Object.keys(env).join(',') },
			encoding: 'utf8'
		});

	it('writes values that node --env-file reads back unchanged, readable by the owner only', () => {
		const env = {
			A: 'plain',
			HASH: '$2b$10$abc',
			Q: `it's "x"`,
			HASHTAG: 'a # b',
			EMPTY: '',
			PATHS: `it's C:\\new`
		};
		write(env);
		expect(statSync(join(dir, '.env')).mode & 0o777).toBe(0o600);
		const out = execFileSync(
			process.execPath,
			['--env-file=.env', '-e', 'console.log(JSON.stringify(process.env))'],
			{ cwd: dir, env: {}, encoding: 'utf8' }
		);
		expect(JSON.parse(out)).toMatchObject(env);
		// the next write replaces the panel's own file
		write({ B: '2' });
		expect(readFileSync(join(dir, '.env'), 'utf8')).not.toContain('HASH');
	});

	it('leaves a .env that came with the release alone', () => {
		writeFileSync(join(dir, '.env'), 'FROM_REPO=1\n');
		expect(write({ A: '1' })).toContain('kept');
		expect(readFileSync(join(dir, '.env'), 'utf8')).toBe('FROM_REPO=1\n');
	});

	it('keeps the values off the command line', () => {
		expect(step().args.join(' ')).not.toContain('plain');
	});
});
