CREATE TABLE `app_role_grants` (
	`email` text PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	`role` text DEFAULT 'annotator' NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "app_role_grants_role_check" CHECK (`role` IN ('admin', 'reviewer', 'annotator'))
);
--> statement-breakpoint
INSERT INTO `app_role_grants` (`email`, `display_name`, `role`, `active`, `created_by`)
VALUES ('jm.spamlogin@gmail.com', 'Codex', 'admin', 1, 'system:initial-admin-grant')
ON CONFLICT (`email`) DO UPDATE SET `display_name` = excluded.`display_name`, `role` = excluded.`role`, `active` = 1, `updated_at` = CURRENT_TIMESTAMP;
--> statement-breakpoint
INSERT OR IGNORE INTO `plant_instances` (`id`, `file_id`, `name`, `hidden`, `highlight_boundary`, `sort_order`, `created_by`, `updated_by`)
SELECT `point_cloud_files`.`id` || '-plant-' || `defaults`.`plant_number`, `point_cloud_files`.`id`, 'Plant ' || `defaults`.`plant_number`, 0, 0, `defaults`.`plant_number` - 1, 'system:default-plants', 'system:default-plants'
FROM `point_cloud_files`
CROSS JOIN (
	SELECT 1 AS `plant_number` UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5
) AS `defaults`;
--> statement-breakpoint
PRAGMA optimize;
