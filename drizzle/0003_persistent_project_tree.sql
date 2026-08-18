CREATE TABLE `folders` (
	`id` text PRIMARY KEY NOT NULL,
	`dataset_id` text NOT NULL,
	`parent_id` text,
	`name` text NOT NULL,
	`color` text DEFAULT '#789180' NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`deleted_at` text,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`dataset_id`) REFERENCES `datasets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `point_cloud_files` ADD `folder_id` text REFERENCES folders(id);
--> statement-breakpoint
ALTER TABLE `point_cloud_files` ADD `sort_order` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `point_cloud_files` ADD `deleted_at` text;
--> statement-breakpoint
DROP INDEX IF EXISTS `idx_point_cloud_files_dataset_path`;
--> statement-breakpoint
CREATE INDEX `idx_folders_dataset_parent_order` ON `folders` (`dataset_id`,`parent_id`,`sort_order`);
--> statement-breakpoint
CREATE INDEX `idx_folders_dataset_deleted` ON `folders` (`dataset_id`,`deleted_at`);
--> statement-breakpoint
CREATE INDEX `idx_point_cloud_files_dataset_folder_order` ON `point_cloud_files` (`dataset_id`,`folder_id`,`sort_order`);
--> statement-breakpoint
CREATE INDEX `idx_point_cloud_files_dataset_deleted` ON `point_cloud_files` (`dataset_id`,`deleted_at`);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_point_cloud_files_dataset_folder_name` ON `point_cloud_files` (`dataset_id`,`folder_id`,`name`);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_annotations_file_version` ON `annotations` (`file_id`,`file_version`);
--> statement-breakpoint
CREATE TABLE `__new_labels` (
	`id` text NOT NULL,
	`dataset_id` text NOT NULL,
	`parent_id` text,
	`group_name` text NOT NULL,
	`name` text NOT NULL,
	`color` text NOT NULL,
	`shortcut` text DEFAULT '' NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	PRIMARY KEY (`dataset_id`,`id`),
	FOREIGN KEY (`dataset_id`) REFERENCES `datasets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_labels` (`id`, `dataset_id`, `parent_id`, `group_name`, `name`, `color`, `shortcut`, `sort_order`, `created_at`)
SELECT `id`, `dataset_id`, `parent_id`, `group_name`, `name`, `color`, `shortcut`, `sort_order`, `created_at` FROM `labels`;
--> statement-breakpoint
DROP TABLE `labels`;
--> statement-breakpoint
ALTER TABLE `__new_labels` RENAME TO `labels`;
--> statement-breakpoint
CREATE INDEX `idx_labels_dataset_group` ON `labels` (`dataset_id`,`group_name`);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_labels_dataset_name` ON `labels` (`dataset_id`,`name`);
--> statement-breakpoint
INSERT INTO `folders` (`id`, `dataset_id`, `parent_id`, `name`, `color`, `sort_order`, `created_by`, `updated_by`)
VALUES
('plot-a', 'tomato-june', NULL, 'plot_a', '#789180', 10, 'system', 'system'),
('plot-b', 'tomato-june', NULL, 'plot_b', '#7b8797', 20, 'system', 'system');
--> statement-breakpoint
UPDATE `point_cloud_files` SET `folder_id` = 'plot-a', `sort_order` = CASE `name`
	WHEN 'plant_014.pcd' THEN 10
	WHEN 'plant_015.pcd' THEN 20
	WHEN 'plant_016.pcd' THEN 30
	ELSE `sort_order`
END WHERE `dataset_id` = 'tomato-june' AND `folder_path` = 'plot_a';
--> statement-breakpoint
UPDATE `point_cloud_files` SET `folder_id` = 'plot-b', `sort_order` = CASE `name`
	WHEN 'plant_021.pcd' THEN 10
	WHEN 'plant_022.pcd' THEN 20
	ELSE `sort_order`
END WHERE `dataset_id` = 'tomato-june' AND `folder_path` = 'plot_b';
--> statement-breakpoint
PRAGMA optimize;
