CREATE TABLE `db_standby` (
	`id` text PRIMARY KEY NOT NULL,
	`server_id` text NOT NULL,
	`remote_id` text NOT NULL,
	`name` text NOT NULL,
	`image` text DEFAULT '' NOT NULL,
	`db_name` text,
	`db_user` text,
	`memory_mb` integer,
	`remote_volume` text,
	`state` text NOT NULL,
	`last_piece` text,
	`synced_at` text,
	`error` text,
	`witness_id` text,
	`token_enc` text,
	`database_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`server_id`) REFERENCES `remote_server`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`witness_id`) REFERENCES `remote_server`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `db_witness` (
	`id` text PRIMARY KEY NOT NULL,
	`url` text NOT NULL,
	`remote_id` text NOT NULL,
	`token_enc` text NOT NULL,
	`closed_at` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `database` ADD `guard` text;--> statement-breakpoint
ALTER TABLE `database` ADD `moved_to` text;