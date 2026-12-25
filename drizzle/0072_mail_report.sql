CREATE TABLE `mail_report` (
	`key` text PRIMARY KEY NOT NULL,
	`domain` text NOT NULL,
	`org` text,
	`ended_at` text,
	`rows` text NOT NULL,
	`read_at` text NOT NULL,
	FOREIGN KEY (`domain`) REFERENCES `mail_domain`(`domain`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mail_report_domain_idx` ON `mail_report` (`domain`);