// See https://svelte.dev/docs/kit/types#app.d.ts
declare global {
	namespace App {
		interface PageData {
			appName: string;
			theme: 'light' | 'dark';
		}
		interface Locals {
			theme: 'light' | 'dark';
		}
	}
}

export {};
