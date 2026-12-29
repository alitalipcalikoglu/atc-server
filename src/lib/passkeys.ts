// The browser's part of passkeys: the panel asks, the device answers after its lock was opened. The
// library comes only with the click.
import * as m from '#lib/paraglide/messages.js';
import { href } from '#lib/href.js';

/** Of one account. */
export const PASSKEYS_MAX = 20;

export type PasskeyResult = { ok: true; credential: string } | { ok: false; error: string | null };

/** Why the browser gave none; null when it was called off, which needs no words. */
function whyNot(err: unknown): string | null {
	const name = err instanceof Error ? err.name : '';
	if (name === 'NotAllowedError' || name === 'AbortError') return null;
	if (name === 'InvalidStateError') return m.passkey_known();
	return m.passkey_failed();
}

async function answered(
	from: string,
	answer: (options: never) => Promise<unknown>
): Promise<PasskeyResult> {
	const lib = await import('@simplewebauthn/browser');
	if (!lib.browserSupportsWebAuthn()) return { ok: false, error: m.passkey_unsupported() };
	try {
		const res = await fetch(from, { cache: 'no-store' });
		if (!res.ok) return { ok: false, error: m.passkey_failed() };
		const { options } = (await res.json()) as { options: never };
		return { ok: true, credential: JSON.stringify(await answer(options)) };
	} catch (err) {
		return { ok: false, error: whyNot(err) };
	}
}

export const makePasskey = (): Promise<PasskeyResult> =>
	answered('/api/account/passkey', async (optionsJSON) =>
		(await import('@simplewebauthn/browser')).startRegistration({ optionsJSON })
	);
export const usePasskey = (): Promise<PasskeyResult> =>
	answered(href('/login/passkey'), async (optionsJSON) =>
		(await import('@simplewebauthn/browser')).startAuthentication({ optionsJSON })
	);
