// The unit tests of one run make their temporary folders inside one, which goes with the run: they
// had left gigabytes in a /tmp that is held in memory.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export default function setup() {
	// each project of the configuration calls this; the first one's folder is everyone's
	if (process.env.ATC_TEST_TMP) return;
	const before = process.env.TMPDIR;
	const dir = mkdtempSync(join(tmpdir(), 'atc-t-'));
	process.env.TMPDIR = process.env.ATC_TEST_TMP = dir;
	return () => {
		delete process.env.ATC_TEST_TMP;
		if (before === undefined) delete process.env.TMPDIR;
		else process.env.TMPDIR = before;
		rmSync(dir, { recursive: true, force: true });
	};
}
