-- Cloudflare's addresses were believed on every server unless that was switched off, and the setting
-- was written as "on" whenever the other proxies were saved. From here on they are believed while one
-- of the server's names is answered by Cloudflare ("auto"), unless the administrator says always or
-- never: a stored "on" was nobody's choice and becomes "auto"; a stored "off" was one and stays.
UPDATE `setting` SET `value` = json_set(`value`, '$.cloudflare', 'auto') WHERE `key` = 'trusted_proxies' AND json_extract(`value`, '$.cloudflare') = 1;
--> statement-breakpoint
-- A server that is in use (it has an account) and did not switch it off goes on believing Cloudflare
-- until its names were looked up once: a site behind Cloudflare keeps seeing its visitors' addresses
-- across the update, also when the name servers do not answer just then.
INSERT INTO `setting` (`key`, `value`, `updated_at`)
SELECT 'cloudflare_seen', json_object('at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'names', json_array(), 'assumed', json('true')), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE EXISTS (SELECT 1 FROM `user`)
	AND NOT EXISTS (SELECT 1 FROM `setting` WHERE `key` = 'trusted_proxies' AND json_extract(`value`, '$.cloudflare') = 0)
	AND NOT EXISTS (SELECT 1 FROM `setting` WHERE `key` = 'cloudflare_seen');
