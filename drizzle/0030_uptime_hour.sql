CREATE TABLE `uptime_hour` (
	`check_id` text NOT NULL,
	`at` text NOT NULL,
	`n` integer NOT NULL,
	`ok` integer NOT NULL,
	`ms_sum` integer NOT NULL,
	PRIMARY KEY(`check_id`, `at`),
	FOREIGN KEY (`check_id`) REFERENCES `uptime_check`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `uptime_hour_at_idx` ON `uptime_hour` (`at`);--> statement-breakpoint
INSERT INTO `uptime_hour` (`check_id`, `at`, `n`, `ok`, `ms_sum`) SELECT `check_id`, substr(`at`, 1, 13) || ':00:00.000Z', count(*), sum(`ok`), sum(CASE WHEN `ok` THEN `ms` ELSE 0 END) FROM `uptime_sample` WHERE `at` < strftime('%Y-%m-%dT%H:00:00.000Z', 'now') GROUP BY `check_id`, substr(`at`, 1, 13);
