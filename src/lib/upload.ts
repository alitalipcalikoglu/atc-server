// Browser-side raw-body upload: one XHR PUT with progress, used by the file manager and the site
// archive deploys. The server answers JSON; `message` is its error text and `body` the parsed reply.
export type UploadReply = { status: number; message: string; body: unknown };

export function putFile(
	url: string,
	file: Blob,
	onProgress?: (loaded: number) => void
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
		xhr.onerror = () => done({ status: 0, message: '', body: null });
		xhr.send(file);
	});
}
