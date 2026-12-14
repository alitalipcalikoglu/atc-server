import type { RequestHandler } from './$types';
import { archiveUploadHandler } from '#lib/server/deploy-upload.js';

export const PUT: RequestHandler = archiveUploadHandler('site');
