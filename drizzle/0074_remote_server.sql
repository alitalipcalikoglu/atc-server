CREATE TABLE `remote_server` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`key_secret` text NOT NULL,
	`state` text DEFAULT 'unknown' NOT NULL,
	`failures` integer DEFAULT 0 NOT NULL,
	`since` text,
	`last_at` text,
	`answer` text DEFAULT '{}' NOT NULL,
	`last_error` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `remote_server_name_unique` ON `remote_server` (`name`);