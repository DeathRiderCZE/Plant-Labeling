DELETE FROM `annotations`
WHERE `file_id` IN ('plant_014.pcd', 'plant_015.pcd', 'plant_016.pcd', 'plant_021.pcd', 'plant_022.pcd');
--> statement-breakpoint
DELETE FROM `audit_events`
WHERE `file_id` IN ('plant_014.pcd', 'plant_015.pcd', 'plant_016.pcd', 'plant_021.pcd', 'plant_022.pcd');
--> statement-breakpoint
DELETE FROM `presence`
WHERE `file_id` IN ('plant_014.pcd', 'plant_015.pcd', 'plant_016.pcd', 'plant_021.pcd', 'plant_022.pcd');
--> statement-breakpoint
UPDATE `point_cloud_files`
SET `version` = 1,
    `workflow_status` = 'to_annotate',
    `updated_by` = 'system',
    `updated_at` = CURRENT_TIMESTAMP
WHERE `id` IN ('plant_014.pcd', 'plant_015.pcd', 'plant_016.pcd', 'plant_021.pcd', 'plant_022.pcd');
--> statement-breakpoint
PRAGMA optimize;
