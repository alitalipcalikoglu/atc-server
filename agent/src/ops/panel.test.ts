import { describe, expect, it } from 'vitest';
import { describeOrigin, originFor, parseEnvFile, patchEnvText } from './panel.ts';

const sample = `# ATC Server panel. Written by \`npm run setup\`.
NODE_ENV=production
PORT=3900
ORIGIN=http://10.0.0.5
DOMAIN=
SESSION_SECURE=false
APP_KEY=abc==
`;

describe('panel env file', () => {
	it('patchEnvText replaces values in place and keeps comments and other keys', () => {
		const out = patchEnvText(sample, {
			ORIGIN: 'https://panel.example.com',
			DOMAIN: 'panel.example.com',
			SESSION_SECURE: 'true'
		});
		expect(out).toBe(`# ATC Server panel. Written by \`npm run setup\`.
NODE_ENV=production
PORT=3900
ORIGIN=https://panel.example.com
DOMAIN=panel.example.com
SESSION_SECURE=true
APP_KEY=abc==
`);
	});

	it('patchEnvText appends a missing key', () => {
		expect(patchEnvText('A=1\n', { B: '2' })).toBe('A=1\nB=2\n');
	});

	it('parseEnvFile and describeOrigin', () => {
		expect(describeOrigin(parseEnvFile(sample))).toEqual({
			origin: 'http://10.0.0.5',
			domain: null,
			tls: false
		});
		expect(originFor('p.example.com', true, '1.2.3.4')).toBe('https://p.example.com');
		expect(originFor('p.example.com', false, '1.2.3.4')).toBe('http://p.example.com');
		expect(originFor(null, true, '1.2.3.4')).toBe('http://1.2.3.4');
	});
});
