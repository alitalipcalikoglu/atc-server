CREATE TABLE `user_invite` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`username` text NOT NULL,
	`role` text NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_invite_token_hash_unique` ON `user_invite` (`token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `user_invite_username_unique` ON `user_invite` (`username`);--> statement-breakpoint
ALTER TABLE `user` ADD `role` text DEFAULT 'admin' NOT NULL;