import prettier from 'eslint-config-prettier';
import path from 'node:path';
import js from '@eslint/js';
import svelte from 'eslint-plugin-svelte';
import { defineConfig, includeIgnoreFile } from 'eslint/config';
import globals from 'globals';
import ts from 'typescript-eslint';

const gitignorePath = path.resolve(import.meta.dirname, '.gitignore');

export default defineConfig(
	includeIgnoreFile(gitignorePath),
	// Vendored shadcn-svelte sources (re-added with the CLI), not linted.
	// static/: plain browser files served as they are (the offline screen), outside the TS project
	{ ignores: ['src/lib/components/ui/**', 'static/**', '.claude/**'] },
	js.configs.recommended,
	ts.configs.recommendedTypeChecked,
	svelte.configs.recommended,
	prettier,
	svelte.configs.prettier,
	{
		languageOptions: {
			// the same extra extensions for every file: with another list for the Svelte files the types
			// of the project were built anew at each change between the two, three minutes of five
			parserOptions: { projectService: true, extraFileExtensions: ['.svelte'] },
			globals: { ...globals.browser, ...globals.node }
		},
		rules: {
			// typescript-eslint strongly recommend that you do not use the no-undef lint rule on TypeScript projects.
			// see: https://typescript-eslint.io/troubleshooting/faqs/eslint/#i-get-errors-from-the-no-undef-rule-about-global-variables-not-being-defined-even-though-there-are-no-typescript-errors
			'no-undef': 'off'
		}
	},
	{
		files: ['**/*.svelte', '**/*.svelte.ts', '**/*.svelte.js'],
		languageOptions: {
			parserOptions: {
				projectService: true,
				extraFileExtensions: ['.svelte'],
				parser: ts.parser
			}
		}
	},
	{
		rules: {
			// links go through `href()` (src/lib/href.ts), which the rule cannot follow into another
			// module; `app-link` in scripts/dup-check.mjs enforces it instead
			'svelte/no-navigation-without-resolve': 'off'
		}
	},
	{
		files: ['scripts/**/*.mjs', 'server/**/*.mjs', 'install/**/*.mjs'],
		extends: [ts.configs.disableTypeChecked],
		languageOptions: { parserOptions: { projectService: false } }
	}
);
