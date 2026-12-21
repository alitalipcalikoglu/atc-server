CREATE TABLE `backup_set` (
	`repo_id` text NOT NULL,
	`files_id` text NOT NULL,
	`part_id` text NOT NULL,
	`status` text,
	PRIMARY KEY(`repo_id`, `part_id`)
);
--> statement-breakpoint
CREATE INDEX `backup_set_files_idx` ON `backup_set` (`files_id`);--> statement-breakpoint
INSERT OR IGNORE INTO `backup_set` (`repo_id`, `files_id`, `part_id`, `status`)
SELECT p.`repo_id`, f.`snapshot_id`, p.`snapshot_id`, s.`status`
FROM `backup_run` p
JOIN `backup_run` f ON f.`parent_id` = p.`parent_id` AND f.`kind` = 'files' AND f.`snapshot_id` IS NOT NULL
LEFT JOIN `backup_run` s ON s.`id` = p.`parent_id`
WHERE p.`snapshot_id` IS NOT NULL AND p.`parent_id` IS NOT NULL AND p.`repo_id` IS NOT NULL;
