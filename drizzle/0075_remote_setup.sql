PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_api_key` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`prefix` text NOT NULL,
	`token_hash` text NOT NULL,
	`scopes` text NOT NULL,
	`allow_ips` text,
	`expires_at` text,
	`last_used_at` text,
	`last_used_ip` text,
	`created_by` integer,
	`created_at` text NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_api_key`("id", "name", "prefix", "token_hash", "scopes", "allow_ips", "expires_at", "last_used_at", "last_used_ip", "created_by", "created_at") SELECT "id", "name", "prefix", "token_hash", "scopes", "allow_ips", "expires_at", "last_used_at", "last_used_ip", "created_by", "created_at" FROM `api_key`;--> statement-breakpoint
DROP TABLE `api_key`;--> statement-breakpoint
ALTER TABLE `__new_api_key` RENAME TO `api_key`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `api_key_hash_idx` ON `api_key` (`token_hash`);--> statement-breakpoint
ALTER TABLE `remote_server` ADD `setup_secret` text;