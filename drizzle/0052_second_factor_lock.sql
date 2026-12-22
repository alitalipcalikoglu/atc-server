CREATE TABLE `second_factor_lock` (
	`user_id` integer PRIMARY KEY NOT NULL,
	`failed_at` text NOT NULL,
	`locked_until` text,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
