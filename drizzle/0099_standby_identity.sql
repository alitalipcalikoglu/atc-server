ALTER TABLE `database` ADD `moved_by` text;--> statement-breakpoint
ALTER TABLE `db_standby` ADD `ending` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `db_witness` ADD `heard_at` text;