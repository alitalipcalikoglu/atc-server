CREATE TABLE `database` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`engine` text NOT NULL,
	`image` text NOT NULL,
	`container_name` text NOT NULL,
	`volume` text NOT NULL,
	`port` integer,
	`db_name` text,
	`db_user` text,
	`password_enc` text NOT NULL,
	`root_password_enc` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `database_container_name_unique` ON `database` (`container_name`);--> statement-breakpoint
CREATE UNIQUE INDEX `database_port_unique` ON `database` (`port`);--> statement-breakpoint
CREATE TABLE `db_dump` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`database_id` text NOT NULL,
	`path` text NOT NULL,
	`size` integer DEFAULT 0 NOT NULL,
	`status` text NOT NULL,
	`error` text,
	`created_at` text NOT NULL,
	`finished_at` text,
	FOREIGN KEY (`database_id`) REFERENCES `database`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `db_dump_database_idx` ON `db_dump` (`database_id`,`id`);