// regression: a new role or a deleted account was told to nobody, unlike an invitation
import { beforeEach, expect, it, vi } from 'vitest';

const told = vi.hoisted(() => [] as { kind: string; title: { key: string } }[]);
vi.mock('#lib/server/notify/events.js', async (actual) => ({
	...(await actual<object>()),
	notify: (kind: string, e: { title: { key: string } }) => void told.push({ kind, title: e.title })
}));

const { tellAccountChange } = await import('./account-notices.js');
beforeEach(() => void told.splice(0));

it.each(['admin', 'viewer', 'deleted'] as const)('tells that an account became %s', (what) => {
	tellAccountChange(what, 'ali', '203.0.113.9', 'veli', {} as never);
	expect(told).toHaveLength(1);
	expect(JSON.stringify(told[0])).toContain(`account_${what}`);
	expect(JSON.stringify(told[0])).toContain('veli');
});
