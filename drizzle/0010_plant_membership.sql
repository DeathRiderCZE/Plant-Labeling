ALTER TABLE `plant_instances` ADD `point_indices_json` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
UPDATE `plant_instances`
SET `point_indices_json` = COALESCE((
  SELECT '[' || group_concat(`point_index`) || ']'
  FROM (
    SELECT DISTINCT CAST(`json_each`.`value` AS integer) AS `point_index`
    FROM `plant_parts`, json_each(`plant_parts`.`point_indices_json`)
    WHERE `plant_parts`.`plant_id` = `plant_instances`.`id`
    ORDER BY `point_index`
  )
), '[]');
--> statement-breakpoint
PRAGMA optimize;
