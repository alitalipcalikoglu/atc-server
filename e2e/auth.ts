import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Database from 'better-sqlite3';
import * as OTPAuth from 'otpauth';
import type { BrowserContext, Locator, Page } from '@playwright/test';

export const DATA_DIR = resolve('test-results/e2e-data');
export const STATE_FILE = resolve(DATA_DIR, 'state.json');
const ADMIN_FILE = resolve(DATA_DIR, 'admin.json');
const TOTP_FILE = resolve(DATA_DIR, 'totp-last.json');
const TOTP_LOCK = resolve(DATA_DIR, 'totp.lock');

export interface Admin {
	username: string;
	password: string;
	secret: string;
	recoveryCodes: string[];
}

export function readAdmin(): Admin {
	return JSON.parse(readFileSync(ADMIN_FILE, 'utf8')) as Admin;
}

export function writeAdmin(admin: Admin): void {
	mkdirSync(DATA_DIR, { recursive: true });
	writeFileSync(ADMIN_FILE, JSON.stringify(admin));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function totpAt(secret: string, counter: number): string {
	return new OTPAuth.TOTP({
		algorithm: 'SHA1',
		digits: 6,
		period: 30,
		secret: OTPAuth.Secret.fromBase32(secret)
	}).generate({ timestamp: counter * 30_000 });
}

export const nowCounter = () => Math.floor(Date.now() / 30_000);

export function recordTotpCounter(counter: number): void {
	writeFileSync(TOTP_FILE, JSON.stringify({ last: counter }));
}

function lastCounter(): number {
	return existsSync(TOTP_FILE)
		? (JSON.parse(readFileSync(TOTP_FILE, 'utf8')) as { last: number }).last
		: 0;
}

/**
 * The server refuses a TOTP counter that is not newer than the last accepted one (replay
 * protection), so every use must take a strictly newer counter. Holds a lock while `use` runs so
 * two tests cannot submit codes out of order; waits when the next counter is still in the future.
 */
export async function withTotp<T>(use: (code: string) => Promise<T>): Promise<T> {
	const admin = readAdmin();
	for (let i = 0; ; i++) {
		try {
			mkdirSync(TOTP_LOCK);
			break;
		} catch {
			if (i > 600) throw new Error('totp lock timeout');
			await sleep(200);
		}
	}
	try {
		const target = Math.max(lastCounter() + 1, nowCounter());
		while (target > nowCounter() + 1) await sleep(1000);
		recordTotpCounter(target);
		return await use(totpAt(admin.secret, target));
	} finally {
		rmSync(TOTP_LOCK, { recursive: true, force: true });
	}
}

function openDb(): Database.Database {
	const db = new Database(resolve(DATA_DIR, 'panel.db'));
	db.pragma('busy_timeout = 5000');
	return db;
}

export function withDb<T>(fn: (db: Database.Database) => T): T {
	const db = openDb();
	try {
		return fn(db);
	} finally {
		db.close();
	}
}

export interface InjectedSession {
	token: string;
	id: string;
	ip: string;
}

/** An address no browser of these tests comes from: for a session that is only looked at. */
export function elsewhere(): string {
	const [a, b, c] = randomBytes(3);
	return `10.${a}.${b}.${c}`;
}

/**
 * Insert a session row directly (no second factor needed) and return its cookie token. Its address
 * is the one the browser comes from: on plain http, which these tests run on, a session is bound to
 * the address it was opened at.
 */
export function injectSession(
	userAgent = 'Mozilla/5.0 (Windows NT 10.0) Firefox/120.0',
	ip = '127.0.0.1'
): InjectedSession {
	const token = randomBytes(32).toString('base64url');
	const id = createHash('sha256').update(token).digest('hex');
	const now = new Date().toISOString();
	withDb((db) =>
		db
			.prepare(
				`insert into session (id, user_id, created_at, last_seen_at, expires_at, ip, user_agent)
				 values (?, (select id from user limit 1), ?, ?, ?, ?, ?)`
			)
			.run(id, now, now, new Date(Date.now() + 86_400_000).toISOString(), ip, userAgent)
	);
	return { token, id, ip };
}

/**
 * Moves a session to an account of its own with the administrator's password. What changes the
 * account (a new password ends every other session) then leaves the parallel tests alone.
 */
export function ownAccount(sessionId: string): { username: string; remove: () => void } {
	// sorts after the administrator, whom the helpers above take with `limit 1`
	const username = `zz-${randomBytes(4).toString('hex')}`;
	withDb((db) => {
		const { lastInsertRowid } = db
			.prepare(
				`insert into user (username, password_hash, created_at, updated_at)
				 select ?, password_hash, created_at, updated_at from user order by id limit 1`
			)
			.run(username);
		db.prepare('update session set user_id = ? where id = ?').run(lastInsertRowid, sessionId);
	});
	return {
		username,
		remove: () =>
			withDb((db) => {
				const { user_id } = db
					.prepare('select user_id from session where id = ?')
					.get(sessionId) as { user_id: number };
				db.prepare('delete from session where user_id = ?').run(user_id);
				db.prepare('delete from user where id = ?').run(user_id);
			})
	};
}

export function deleteSessionRow(id: string): void {
	withDb((db) => db.prepare('delete from session where id = ?').run(id));
}

export function sessionExists(id: string): boolean {
	return withDb((db) => !!db.prepare('select 1 from session where id = ?').get(id));
}

export function auditActions(): string[] {
	return withDb((db) =>
		(db.prepare('select action from audit_log order by id').all() as { action: string }[]).map(
			(r) => r.action
		)
	);
}

export async function useSession(
	context: BrowserContext,
	session: InjectedSession,
	baseURL: string
) {
	await context.addCookies([
		{ name: 'atc_session', value: session.token, url: baseURL, httpOnly: true, sameSite: 'Lax' }
	]);
}

/** Card header actions (`Card.Action` with several buttons) sit side by side, never stacked. */
/** Whether two elements share a horizontal line (their boxes overlap vertically). */
export async function sideBySide(a: Locator, b: Locator): Promise<boolean> {
	const [ba, bb] = await Promise.all([a.boundingBox(), b.boundingBox()]);
	if (!ba || !bb) return false;
	return ba.y < bb.y + bb.height && bb.y < ba.y + ba.height && ba.x !== bb.x;
}

export async function stackedHeaderActions(page: Page): Promise<string[]> {
	return page.evaluate(() =>
		[...document.querySelectorAll<HTMLElement>('[data-slot=card-action]')]
			.map((slot) => {
				const kids = [...slot.children].filter((k) => (k as HTMLElement).offsetParent !== null);
				if (kids.length < 2) return null;
				const tops = kids.map((k) => Math.round(k.getBoundingClientRect().top));
				const gap = parseFloat(getComputedStyle(slot).columnGap) || 0;
				const widths =
					kids.reduce((a, k) => a + k.getBoundingClientRect().width, 0) + gap * (kids.length - 1);
				// wrapping is fine only when the row really is too narrow for all of them
				return Math.max(...tops) - Math.min(...tops) > 1 && widths < slot.clientWidth
					? (slot.closest('[data-slot=card]')?.querySelector('h2,h3')?.textContent ?? '?')
					: null;
			})
			.filter((x): x is string => x !== null)
	);
}

export async function noHorizontalOverflow(
	page: Page
): Promise<{ scroll: number; client: number }> {
	return page.evaluate(() => ({
		scroll: document.documentElement.scrollWidth,
		client: document.documentElement.clientWidth
	}));
}

/** The first tab bar: it must fit its width and never be a scroll container that overflows
 * (a fixed-height list with `overflow-x-auto` once grew a scrollbar under the tabs). */
export function tabListOverflow(page: Page) {
	return page
		.getByRole('tablist')
		.first()
		.evaluate((el) => {
			const cs = getComputedStyle(el);
			const x = el.scrollWidth - el.clientWidth;
			const y = el.scrollHeight - el.clientHeight;
			const scrollContainer = cs.overflowX !== 'visible' || cs.overflowY !== 'visible';
			return { fits: x <= 0, scrollbar: scrollContainer && (x > 0 || y > 0) };
		});
}

/**
 * What the layout rules ask of every view and that only a few pages were measured for (audit
 * 2026-12-23): cards at least 12 px apart, and on a touch screen targets at least 36 px tall,
 * text fields of 16 px (Safari zooms into smaller ones) and button labels and column titles on
 * one line. `within` narrows it to an open window.
 */
export async function layoutFaults(page: Page, touch: boolean, within = 'body'): Promise<string[]> {
	return page.evaluate(
		({ touch, within }) => {
			const root = document.querySelector(within) ?? document.body;
			const shown = (el: Element) => {
				const r = el.getBoundingClientRect();
				const cs = getComputedStyle(el);
				return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden';
			};
			const name = (el: Element) =>
				(el.getAttribute('aria-label') ?? el.textContent ?? '')
					.trim()
					.replace(/\s+/g, ' ')
					.slice(0, 40) || el.tagName.toLowerCase();
			const out: string[] = [];
			const cards = [...root.querySelectorAll('[data-slot=card]')].filter(shown);
			for (const a of cards)
				for (const b of cards) {
					if (a === b || a.contains(b) || b.contains(a)) continue;
					const ra = a.getBoundingClientRect();
					const rb = b.getBoundingClientRect();
					const overlapX = ra.left < rb.right - 1 && rb.left < ra.right - 1;
					const gap = rb.top - ra.bottom;
					if (overlapX && gap > -1 && gap < 11.5)
						out.push(`cards ${Math.round(gap)} px apart: "${name(a.querySelector('h2,h3') ?? a)}"`);
				}
			if (!touch) return out;
			const targets = root.querySelectorAll(
				'button, a[href], [role=tab], [role=switch], [role=checkbox], [role=radio], [role=combobox], select'
			);
			for (const el of targets) {
				if (!shown(el) || el.closest('[aria-hidden=true]') || el.closest('.cm-editor, .xterm'))
					continue;
				const r = el.getBoundingClientRect();
				// an enlarged hit area (a pseudo element with a negative inset) counts
				const inset = Math.max(
					...['::before', '::after'].map((pseudo) => {
						const cs = getComputedStyle(el, pseudo);
						return cs.content !== 'none' && cs.position === 'absolute'
							? -parseFloat(cs.top) || 0
							: 0;
					})
				);
				// a link in running text or naming a row is read, not aimed at: the rule is about
				// buttons, chips, tabs and toggles
				if (el.tagName === 'A' && el.getAttribute('data-slot') !== 'button') continue;
				if (r.height + 2 * Math.max(0, inset) < 35.5)
					out.push(`target ${Math.round(r.height)} px tall: "${name(el)}"`);
			}
			for (const el of root.querySelectorAll(
				'input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=color]):not([type=hidden]), textarea, select'
			)) {
				if (!shown(el)) continue;
				const size = parseFloat(getComputedStyle(el).fontSize);
				if (size < 16) out.push(`field of ${size} px: "${name(el)}"`);
			}
			for (const el of root.querySelectorAll('[data-slot=button], th')) {
				if (!shown(el) || el.querySelector('br')) continue;
				const cs = getComputedStyle(el);
				const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5;
				const range = document.createRange();
				range.selectNodeContents(el);
				const rows = new Set(
					[...range.getClientRects()]
						.filter((r) => r.width > 1)
						.map((r) => Math.round(r.top / (line / 2)))
				);
				const text = (el.textContent ?? '').trim();
				if (text && rows.size > 2 && el.getBoundingClientRect().height > line * 2.2)
					out.push(`label on more than one line: "${name(el)}"`);
			}
			return out;
		},
		{ touch, within }
	);
}
