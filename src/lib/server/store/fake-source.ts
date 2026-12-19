// E2E stand-in for template sources (ATC_E2E_FAKE_STATS=1): a Git repository and an image that
// always answer the same, so the import, the check and the update can be tested offline. A test
// makes "a newer version" by moving the stored revision back.
import { SourceFetchError, type SourceFile, type SourceRef } from './source.js';
import type { ImageFacts, ImportDeps } from './sources.js';

export const FAKE_REPO = 'https://git.example.test/acme/notes';
export const FAKE_REVISION = 'c0ffee'.padEnd(40, '0');
export const FAKE_IMAGE = 'registry.example.test/acme/board:1';
export const FAKE_COMPOSE = `services:
  notes:
    image: nginx:1.27-alpine
    container_name: notes
    ports:
      - "8088:80"
    environment:
      NOTES_TITLE: \${NOTES_TITLE:-Notes}
      NOTES_SECRET: \${NOTES_SECRET}
    volumes:
      - data:/usr/share/nginx/html
volumes:
  data:
`;

export const fakeSources = (): ImportDeps => ({
	read(src: Exclude<SourceRef, { kind: 'image' }>): Promise<SourceFile> {
		if (src.kind === 'git' && src.repo === FAKE_REPO)
			return Promise.resolve({
				revision: FAKE_REVISION,
				compose: FAKE_COMPOSE,
				branch: 'main',
				path: 'compose.yaml'
			});
		return Promise.reject(new SourceFetchError('not_found', 'repository not found or not public'));
	},
	image(image: string): Promise<ImageFacts> {
		if (image === FAKE_IMAGE)
			return Promise.resolve({
				supported: true,
				architectures: ['amd64', 'arm64'],
				ports: [{ port: 8080, proto: 'tcp' }],
				volumes: ['/var/lib/board']
			});
		return Promise.reject(new Error('image not found'));
	}
});
