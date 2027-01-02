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
			// the same extensions for every file: another list for the Svelte files makes the parser
			// open the project anew between the two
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
		// nothing else reads these: a name that a split left without its import came out in the run only
		files: ['**/*.{js,mjs,cjs}'],
		rules: { 'no-undef': 'error' }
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
			'svelte/no-navigation-without-resolve': 'off',
			// a function that takes more turns than a reader can hold is parted by its steps
			complexity: ['error', 40]
		}
	},
	{
		files: ['scripts/**/*.mjs', 'server/**/*.mjs', 'install/**/*.{mjs,cjs}'],
		extends: [ts.configs.disableTypeChecked],
		languageOptions: { parserOptions: { projectService: false } }
	},
	// one answer per operation: a list, not a decision
	{
		files: ['**/*-fake.ts', '**/fake-*.ts', '**/*-testing.ts', '**/*.{spec,test}.ts'],
		rules: { complexity: 'off' }
	},
	// loaded with `node --require`, before any module: CommonJS is the only form it can have
	{ files: ['install/**/*.cjs'], rules: { '@typescript-eslint/no-require-imports': 'off' } }
);
