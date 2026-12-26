// See https://svelte.dev/docs/kit/types#app.d.ts
import type { SessionInfo, SessionUser } from '#lib/server/auth/sessions.js';

declare global {
	namespace App {
		interface Error {
			/** An unexpected failure: the id its line in the panel's log carries. */
			id?: string;
		}
		interface PageData {
			appName: string;
			theme: 'light' | 'dark';
			username: string | null;
		}
		interface Locals {
			theme: 'light' | 'dark';
			user: SessionUser | null;
			session: SessionInfo | null;
			/** A REST API request: the key it came with (no session, no cookies). */
			apiKey?: { id: string; name: string; scopes: string[] } | null;
			/** The request failed because too much is under way (src/lib/server/platform/busy.ts). */
			busy?: boolean;
		}
	}
}

export {};
