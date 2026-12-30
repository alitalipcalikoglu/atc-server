ALTER TABLE `stack` ADD `copies` text;--> statement-breakpoint
ALTER TABLE `stack` ADD `copies_at` text;--> statement-breakpoint
ALTER TABLE `uptime_sample` ADD `skipped` integer DEFAULT 0 NOT NULL;