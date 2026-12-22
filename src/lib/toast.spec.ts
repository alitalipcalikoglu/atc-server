import { describe, expect, it, vi } from 'vitest';

const sonner = Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() });
vi.mock('svelte-sonner', () => ({ toast: sonner }));
const { toast, ERROR_TOAST_MS } = await import('./toast.js');

// review (whole-project analysis): an error left the screen as fast as "saved"
describe('toast', () => {
	it('keeps an error longer and leaves the other kinds alone', () => {
		toast.error('no');
		expect(sonner.error).toHaveBeenCalledWith('no', { duration: ERROR_TOAST_MS });
		toast.error('no', { duration: 1, id: 'x' });
		expect(sonner.error).toHaveBeenLastCalledWith('no', { duration: 1, id: 'x' });
		toast.success('yes');
		expect(sonner.success).toHaveBeenCalledWith('yes');
		expect(ERROR_TOAST_MS).toBeGreaterThanOrEqual(8000);
	});
});
