import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const unit = (name) => readFileSync(new URL(`../install/${name}`, import.meta.url), 'utf8');
const mb = (text, key) => {
	const m = new RegExp(`^${key}=(\\d+)([MG])$`, 'm').exec(text);
	return m ? Number(m[1]) * (m[2] === 'G' ? 1024 : 1) : null;
};

// review (whole-project analysis): only V8's heap was capped; what is outside it had no ceiling
test('the panel has a memory ceiling above its budget and below a small server', () => {
	const panel = unit('atc-panel.service');
	const budget = JSON.parse(
		readFileSync(new URL('./resource-budget.json', import.meta.url), 'utf8')
	);
	const high = mb(panel, 'MemoryHigh');
	const max = mb(panel, 'MemoryMax');
	assert.ok(high && max, 'MemoryHigh and MemoryMax are set');
	assert.ok(high > budget.panel.memoryMb * 2, 'room over the idle budget');
	assert.ok(max > high && max <= 1024);
});

// review (whole-project analysis): the security scan ran every five minutes past its cache
test('the security findings are refreshed on their own half-hourly turn', () => {
	const rules = readFileSync(new URL('../src/lib/server/notify/rules.ts', import.meta.url), 'utf8');
	assert.match(rules, /schedule\('rules\.security', '7,37 \* \* \* \*'/);
	const fiveMinutes = rules.slice(
		rules.indexOf("schedule('rules.disks-services'"),
		rules.indexOf("schedule('rules.security'")
	);
	assert.ok(!fiveMinutes.includes('refreshFindings'), 'not in the five-minute run');
});

// every toast goes through src/lib/toast.ts, which decides how long an error stays
test("nothing shows a toast past the panel's own toast module", () => {
	const hits = execFileSync(
		'grep',
		['-rlE', "import \\{[^}]*\\btoast\\b[^}]*\\} from 'svelte-sonner'", 'src'],
		{ cwd: new URL('..', import.meta.url), encoding: 'utf8' }
	)
		.split('\n')
		.filter(Boolean);
	assert.deepEqual(hits, ['src/lib/toast.ts']);
});
