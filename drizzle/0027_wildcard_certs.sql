CREATE TABLE `dns_cert` (
	`name` text PRIMARY KEY NOT NULL,
	`cert` text,
	`key_enc` text,
	`fingerprint` text,
	`not_before` text,
	`not_after` text,
	`issuer` text,
	`tried_at` text,
	`error` text,
	`created_at` text NOT NULL
);
