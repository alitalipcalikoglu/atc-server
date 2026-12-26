// Browser-side raw-body upload: one XHR PUT with progress, used by the file manager and the site
// archive deploys. The server answers JSON; `message` is its error text and `body` the parsed reply.
import * as m from '#lib/paraglide/messages.js';

/** Status 0: no answer came, the connection broke or the upload was given up. */
export type UploadReply = { status: number; message: string; body: unknown };

/** Why an upload failed, for the sentence that says so: "0" and "401" told nobody anything. */
export const uploadProblem = (reply: UploadReply): string =>
	reply.status === 0
		? m.upload_connection_lost()
		: reply.status === 401
			? m.upload_signed_out()
			: reply.message || String(reply.status);

export function putFile(
	url: string,
	file: Blob,
	onProgress?: (loaded: number) => void,
	/** Gives the upload up (its window was closed). */
	signal?: AbortSignal
): Promise<UploadReply> {
	return new Promise((done) => {
		const xhr = new XMLHttpRequest();
		xhr.open('PUT', url);
		xhr.upload.onprogress = (e) => onProgress?.(e.loaded);
		xhr.onload = () => {
			let body: unknown = null;
			let message: string;
			try {
				body = JSON.parse(xhr.responseText);
				message = (body as { message?: string } | null)?.message ?? '';
			} catch {
				message = xhr.responseText.slice(0, 200);
			}
			done({ status: xhr.status, message, body });
		};
		const lost = () => done({ status: 0, message: '', body: null });
		xhr.onerror = lost;
		xhr.onabort = lost;
		xhr.ontimeout = lost;
		signal?.addEventListener('abort', () => xhr.abort(), { once: true });
		xhr.send(file);
	});
}
