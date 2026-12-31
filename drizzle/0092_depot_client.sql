CREATE TABLE `depot_client` (
	`user` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`secret_enc` text NOT NULL,
	`password_enc` text NOT NULL,
	`keep_days` integer NOT NULL,
	`max_bytes` integer,
	`quiet_days` integer NOT NULL,
	`used_bytes` integer,
	`last_backup_at` text,
	`looked_at` text,
	`work` text,
	`created_at` text NOT NULL
);
