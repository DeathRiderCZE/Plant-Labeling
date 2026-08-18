DELETE FROM `plant_instances`
WHERE `created_by` = 'system:default-plants'
  AND NOT EXISTS (
    SELECT 1
    FROM `plant_parts`
    WHERE `plant_parts`.`plant_id` = `plant_instances`.`id`
  );
--> statement-breakpoint
PRAGMA optimize;
