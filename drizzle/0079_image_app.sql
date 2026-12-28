CREATE TABLE `image_app` (
	`stack` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`folder` text DEFAULT '' NOT NULL,
	`dockerfile` text DEFAULT 'Dockerfile' NOT NULL,
	`port` integer NOT NULL,
	`env_enc` text NOT NULL,
	`volumes` text DEFAULT '[]' NOT NULL,
	`networks` text DEFAULT '[]' NOT NULL,
	`memory_mb` integer,
	`health_path` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`stack`) REFERENCES `stack`(`name`) ON UPDATE no action ON DELETE cascade
);
