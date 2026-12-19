CREATE TABLE `store_catalog` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`sha256` text,
	`templates` text NOT NULL,
	`fetched_at` text,
	`error` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `store_catalog_url_unique` ON `store_catalog` (`url`);--> statement-breakpoint
CREATE TABLE `store_install` (
	`stack` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`template_id` text NOT NULL,
	`name` text NOT NULL,
	`color` text NOT NULL,
	`version` text NOT NULL,
	`values_enc` text NOT NULL,
	`site_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`stack`) REFERENCES `stack`(`name`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `store_template` (
	`id` text PRIMARY KEY NOT NULL,
	`template` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
