import { describe, expect, it } from 'vitest';
import { diagnose, failsAgain } from './deploy-diagnosis.js';

describe('diagnose', () => {
	it('knows a Docker that has no room for another network', () => {
		expect(
			diagnose('Error response from daemon: all predefined address pools have been fully subnetted')
		).toEqual({ code: 'networks' });
	});
	it('names the missing variable', () => {
		expect(
			diagnose('error: Environment variable not found: DATABASE_URL.\n  -->  schema.prisma:10')
		).toEqual({ code: 'env_missing', name: 'DATABASE_URL' });
		expect(diagnose('Error: Missing required environment variable: SESSION_SECRET')).toEqual({
			code: 'env_missing',
			name: 'SESSION_SECRET'
		});
		expect(diagnose('Error: process.env.STRIPE_KEY is not set')?.code).toBe('env_missing');
		// not every capital word before "is required" is a variable
		expect(diagnose('A is required')).toBeNull();
	});

	it('reads the Node version a package wants', () => {
		expect(
			diagnose(
				"npm warn EBADENGINE Unsupported engine {\nnpm warn EBADENGINE   required: { node: '>=20.9.0' },"
			)
		).toEqual({ code: 'node_version', want: '>=20.9.0' });
		expect(
			diagnose(
				'error next@15.0.0: The engine "node" is incompatible with this module. Expected version "^18.18.0 || >=20".'
			)
		).toEqual({ code: 'node_version', want: '^18.18.0 || >=20' });
	});

	it('knows a lock file out of step with package.json', () => {
		expect(
			diagnose(
				'npm error `npm ci` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are in sync.'
			)
		).toEqual({ code: 'lockfile' });
		expect(
			diagnose(' ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with "frozen-lockfile"')?.code
		).toBe('lockfile');
	});

	it('tells memory, disk, port and access problems apart', () => {
		expect(
			diagnose('FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory')
		).toEqual({ code: 'memory' });
		expect(diagnose('-- build: failed (exit 137, 80 s)')?.code).toBe('memory');
		expect(diagnose('npm error nospc ENOSPC: no space left on device')?.code).toBe('disk');
		expect(diagnose('npm error code EDQUOT\nnpm error syscall write')?.code).toBe('disk_limit');
		expect(diagnose('tar: x: Cannot write: Disk quota exceeded')?.code).toBe('disk_limit');
		expect(diagnose('Error: listen EADDRINUSE: address already in use :::4003')).toEqual({
			code: 'port_busy',
			port: '4003'
		});
		expect(diagnose('git@github.com: Permission denied (publickey).')?.code).toBe('git_access');
		expect(diagnose('fatal: repository not found')?.code).toBe('git_access');
	});

	it('names a module the build or the install left out', () => {
		expect(diagnose("Error: Cannot find module '.prisma/client/default'")).toEqual({
			code: 'module_missing',
			name: '.prisma/client/default'
		});
	});

	it('explains a process that never answered on its port, from the error line too', () => {
		expect(diagnose('-- starting', 'health check failed (status none after 30 s)')).toEqual({
			code: 'not_listening'
		});
		// a server error is no "not listening"
		expect(diagnose('', 'health check failed (status 500 after 2 s)')).toBeNull();
	});

	it('says nothing when it does not know', () => {
		expect(diagnose('step "build" failed')).toBeNull();
	});
});

// regression: which failed builds are worth another try
describe('failsAgain', () => {
	it('knows an error of the code from a host that did not answer', () => {
		expect(failsAgain('Type error: Property "id" does not exist')).toBe(true);
		expect(failsAgain("Module not found: Can't resolve './cart'")).toBe(true);
		expect(failsAgain('npm error code ECONNRESET')).toBe(false);
		expect(failsAgain('GET https://registry.example/x 503 Service Unavailable')).toBe(false);
		// both in one output: the host may be the cause of the rest
		expect(failsAgain('ETIMEDOUT\nerror TS2307: Cannot find module')).toBe(false);
		expect(failsAgain('')).toBe(false);
	});
});
