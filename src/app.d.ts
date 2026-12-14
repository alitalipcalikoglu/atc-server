// See https://svelte.dev/docs/kit/types#app.d.ts
import type { SessionInfo, SessionUser } from '#lib/server/auth/sessions.js';

declare global {
	namespace App {
		interface PageData {
			appName: string;
			theme: 'light' | 'dark';
			username: string | null;
		}
		interface Locals {
			theme: 'light' | 'dark';
			user: SessionUser | null;
			session: SessionInfo | null;
		}
	}
}

export {};
