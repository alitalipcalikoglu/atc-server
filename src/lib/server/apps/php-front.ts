// How the web server of a PHP app knows that a request came through Caddy. Every program of this server
// reaches its port, and one that wrote `X-Forwarded-For` itself was believed: any address, and HTTPS.
// Caddy names the visitor in a header only the two of them know; without it nothing sent is believed.
import { createHmac } from 'node:crypto';
import { config } from '#lib/server/config.js';

/** The variable install/php-server.sh reads it from: an argument would be in every list of processes. */
export const FRONT_VAR = 'ATC_PHP_FRONT';
/** The secret part of the header's name, an own one for each app: one app cannot speak for Caddy to another. */
export const phpFront = (appId: string, key: string = config.APP_KEY): string =>
	createHmac('sha256', key).update(`php-front:${appId}`).digest('hex').slice(0, 32);
export const frontHeader = (front: string): string => `X-Atc-${front}`;
