import { describe, expect, it } from 'vitest';
import { Edited } from './edited.svelte.js';

describe('Edited', () => {
	it('follows the saved value until it is changed', () => {
		let saved = '30';
		const field = new Edited(() => saved);
		expect([field.value, field.changed]).toEqual(['30', false]);
		saved = '120';
		expect(field.value).toBe('120');
	});

	// regression: the refresh after one save landed once the user had picked the next value, put the
	// saved one back and greyed the save button out
	it('keeps a change while the refresh of an earlier save lands', () => {
		let saved = '30';
		const field = new Edited(() => saved);
		field.value = '120';
		// saved; the user picks the next one before the page has the new value
		field.value = '0';
		saved = '120';
		field.settle('120');
		expect([field.value, field.changed]).toEqual(['0', true]);
		saved = '0';
		field.settle('0');
		expect([field.value, field.changed]).toEqual(['0', false]);
		// saved: it follows the saved value again, also when it changes elsewhere
		saved = '30';
		expect(field.value).toBe('30');
	});

	it('has nothing to save when changed back to the saved value', () => {
		const field = new Edited(() => 5);
		field.value = 8;
		expect(field.changed).toBe(true);
		field.value = 5;
		expect(field.changed).toBe(false);
	});
});
