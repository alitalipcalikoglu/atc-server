import { describe, expect, it } from 'vitest';
import { connectionCode, depotUser, readConnectionCode } from './depot.js';

const c = {
	url: 'https://depo.example.test/ofis/',
	user: 'ofis',
	secret: 'ğizli-1',
	password: 'pa??>>rola'
};

describe('the connection code', () => {
	it('comes back as it was, also with the line breaks of a mail', () => {
		const code = connectionCode(c);
		expect(code).toMatch(/^atc-depot-1\.[A-Za-z0-9_-]+$/);
		expect(readConnectionCode(code)).toEqual(c);
		expect(readConnectionCode(` ${code.slice(0, 40)}\r\n${code.slice(40)}\n`)).toEqual(c);
	});

	it('is refused when it is cut short, of another form, or names another kind of address', () => {
		const code = connectionCode(c);
		expect(readConnectionCode(code.slice(0, -5))).toBeNull();
		expect(readConnectionCode(code.replace('-1.', '-2.'))).toBeNull();
		expect(readConnectionCode('')).toBeNull();
		const other = 'atc-depot-1.' + btoa(JSON.stringify({ ...c, secret: 'x', url: 'file:///etc' }));
		expect(readConnectionCode(other)).toBeNull();
	});
});

describe('the account of a server', () => {
	it('is made from its name, and never one that is there', () => {
		expect(depotUser('İstanbul Ofis 2', [])).toBe('istanbul-ofis-2');
		expect(depotUser('Çağrı ığdır', [])).toBe('cagri-igdir');
		expect(depotUser('2. sunucu', ['sunucu'])).toBe('sunucu-2');
		expect(depotUser('!!!', [])).toBe('sunucu');
		expect(depotUser('a'.repeat(23) + ' b', [])).toBe('a'.repeat(23));
	});
});
