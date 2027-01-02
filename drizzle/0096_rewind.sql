CREATE TABLE `db_base` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`database_id` text NOT NULL,
	`volume` text NOT NULL,
	`image` text NOT NULL,
	`image_id` text,
	`db_name` text,
	`db_user` text,
	`path` text NOT NULL,
	`size` integer DEFAULT 0 NOT NULL,
	`status` text NOT NULL,
	`error` text,
	`started_at` text NOT NULL,
	`finished_at` text,
	`closed_at` text,
	FOREIGN KEY (`database_id`) REFERENCES `database`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `db_base_database_idx` ON `db_base` (`database_id`,`id`);--> statement-breakpoint
ALTER TABLE `database` ADD `rewind_days` integer;