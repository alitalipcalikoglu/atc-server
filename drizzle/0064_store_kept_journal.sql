CREATE TABLE `store_kept` (
	`stack` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`template_id` text NOT NULL,
	`values_enc` text NOT NULL,
	`removed_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `store_install` ADD `file_hash` text;--> statement-breakpoint
ALTER TABLE `store_install` ADD `pending_update` text;