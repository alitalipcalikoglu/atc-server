CREATE TABLE `dns_account` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`token_enc` text NOT NULL,
	`zones` text DEFAULT '[]' NOT NULL,
	`checked_at` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `dns_account_name_unique` ON `dns_account` (`name`);--> statement-breakpoint
INSERT INTO `dns_account` (`id`, `name`, `kind`, `token_enc`, `zones`, `checked_at`, `created_at`)
SELECT
	json_extract(`value`, '$.kind'),
	CASE json_extract(`value`, '$.kind') WHEN 'digitalocean' THEN 'DigitalOcean' WHEN 'hetzner' THEN 'Hetzner' ELSE 'Cloudflare' END,
	json_extract(`value`, '$.kind'),
	json_extract(`value`, '$.tokenEnc'),
	coalesce(json_extract(`value`, '$.zones'), '[]'),
	coalesce(json_extract(`value`, '$.checkedAt'), `updated_at`),
	`updated_at`
FROM `setting`
WHERE `key` = 'dns_provider' AND json_valid(`value`)
	AND json_extract(`value`, '$.kind') IS NOT NULL AND json_extract(`value`, '$.tokenEnc') IS NOT NULL;
--> statement-breakpoint
DELETE FROM `setting` WHERE `key` = 'dns_provider';
