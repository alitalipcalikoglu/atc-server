CREATE TABLE `self_sample` (
	`at` text PRIMARY KEY NOT NULL,
	`panel_cpu` real NOT NULL,
	`panel_rss` integer NOT NULL,
	`agent_cpu` real,
	`agent_rss` integer
);
