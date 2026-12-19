-- Catalogs are replaced by templates imported from a source. A catalog template an app was
-- installed from becomes an own template first, so the app keeps its updates and settings.
INSERT OR IGNORE INTO `store_template` (`id`, `template`, `created_at`, `updated_at`)
SELECT json_extract(t.value, '$.id'), t.value, c.created_at, c.created_at
FROM `store_catalog` c, json_each(c.templates) t
WHERE EXISTS (
	SELECT 1 FROM `store_install` i
	WHERE i.source = 'catalog:' || c.id AND i.template_id = json_extract(t.value, '$.id')
);--> statement-breakpoint
UPDATE `store_install` SET `source` = 'custom' WHERE `source` LIKE 'catalog:%';--> statement-breakpoint
DROP TABLE `store_catalog`;--> statement-breakpoint
ALTER TABLE `store_template` ADD `source` text;--> statement-breakpoint
ALTER TABLE `store_template` ADD `pending` text;
