ALTER TABLE `database` ADD `made` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `store_install` ADD `pinned` text;--> statement-breakpoint
ALTER TABLE `store_install` ADD `site_url` text;