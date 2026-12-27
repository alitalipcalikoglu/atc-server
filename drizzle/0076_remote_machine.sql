ALTER TABLE `remote_server` ADD `machine` text;--> statement-breakpoint
-- the identity each server gave with its last answer; of two rows for one machine the older keeps it
UPDATE `remote_server` SET `machine` = json_extract(`answer`, '$.figures.id')
WHERE json_valid(`answer`) AND NOT EXISTS (
	SELECT 1 FROM `remote_server` AS o
	WHERE o.rowid < `remote_server`.rowid AND json_valid(o.`answer`)
		AND json_extract(o.`answer`, '$.figures.id') = json_extract(`remote_server`.`answer`, '$.figures.id')
);--> statement-breakpoint
CREATE UNIQUE INDEX `remote_server_machine_unique` ON `remote_server` (`machine`);