import { expect, it } from 'vitest';
import { claimDatabase, DatabaseBusyError, withDatabase } from './holds.js';

// regression: work started inside a hold and left running went on without one of its own after the
// hold had ended, beside whoever held the database then
it('is part of a hold only until that ends', async () => {
	let go = (): void => undefined;
	let left: Promise<unknown> = Promise.resolve();
	await withDatabase('pg', async () => {
		expect(await withDatabase('pg', () => Promise.resolve('inside'))).toBe('inside');
		left = new Promise<void>((r) => (go = r)).then(() =>
			withDatabase('pg', () => Promise.resolve('late'))
		);
	});
	const release = claimDatabase('pg', 'alone');
	go();
	await expect(left).rejects.toThrow(DatabaseBusyError);
	release();
});
