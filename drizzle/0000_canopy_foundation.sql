CREATE TABLE `datasets` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`species` text DEFAULT '' NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE `point_cloud_files` (
	`id` text PRIMARY KEY NOT NULL,
	`dataset_id` text NOT NULL,
	`name` text NOT NULL,
	`folder_path` text DEFAULT '' NOT NULL,
	`storage_key` text,
	`point_count` integer DEFAULT 0 NOT NULL,
	`size_bytes` integer DEFAULT 0 NOT NULL,
	`workflow_status` text DEFAULT 'to_annotate' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`updated_by` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`dataset_id`) REFERENCES `datasets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `labels` (
	`id` text PRIMARY KEY NOT NULL,
	`dataset_id` text NOT NULL,
	`parent_id` text,
	`group_name` text NOT NULL,
	`name` text NOT NULL,
	`color` text NOT NULL,
	`shortcut` text DEFAULT '' NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`dataset_id`) REFERENCES `datasets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `annotations` (
	`id` text PRIMARY KEY NOT NULL,
	`file_id` text NOT NULL,
	`label_id` text NOT NULL,
	`selection_json` text NOT NULL,
	`author_id` text NOT NULL,
	`author_email` text NOT NULL,
	`file_version` integer NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`file_id`) REFERENCES `point_cloud_files`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `audit_events` (
	`id` text PRIMARY KEY NOT NULL,
	`dataset_id` text NOT NULL,
	`file_id` text NOT NULL,
	`actor_id` text NOT NULL,
	`actor_email` text NOT NULL,
	`action` text NOT NULL,
	`summary` text NOT NULL,
	`metadata_json` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE `presence` (
	`file_id` text NOT NULL,
	`user_id` text NOT NULL,
	`email` text NOT NULL,
	`display_name` text NOT NULL,
	`color` text NOT NULL,
	`activity` text DEFAULT 'Viewing' NOT NULL,
	`last_seen_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_point_cloud_files_dataset_status` ON `point_cloud_files` (`dataset_id`,`workflow_status`);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_point_cloud_files_dataset_path` ON `point_cloud_files` (`dataset_id`,`folder_path`,`name`);
--> statement-breakpoint
CREATE INDEX `idx_labels_dataset_group` ON `labels` (`dataset_id`,`group_name`);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_labels_dataset_name` ON `labels` (`dataset_id`,`name`);
--> statement-breakpoint
CREATE INDEX `idx_annotations_file_created` ON `annotations` (`file_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `idx_annotations_author` ON `annotations` (`author_id`);
--> statement-breakpoint
CREATE INDEX `idx_audit_events_file_created` ON `audit_events` (`file_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `idx_audit_events_dataset_created` ON `audit_events` (`dataset_id`,`created_at`);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_presence_file_user` ON `presence` (`file_id`,`user_id`);
--> statement-breakpoint
CREATE INDEX `idx_presence_file_last_seen` ON `presence` (`file_id`,`last_seen_at`);
--> statement-breakpoint
INSERT INTO `datasets` (`id`, `name`, `description`, `species`, `created_by`) VALUES
('tomato-june', 'Tomato phenotyping / June', 'Greenhouse tomato point clouds captured for canopy segmentation experiments.', 'Solanum lycopersicum', 'system');
--> statement-breakpoint
INSERT INTO `point_cloud_files` (`id`, `dataset_id`, `name`, `folder_path`, `point_count`, `workflow_status`, `updated_by`) VALUES
('plant_014.pcd', 'tomato-june', 'plant_014.pcd', 'plot_a', 2420, 'in_annotation', 'system'),
('plant_015.pcd', 'tomato-june', 'plant_015.pcd', 'plot_a', 0, 'ready_for_review', 'system'),
('plant_016.pcd', 'tomato-june', 'plant_016.pcd', 'plot_a', 0, 'to_annotate', 'system'),
('plant_021.pcd', 'tomato-june', 'plant_021.pcd', 'plot_b', 0, 'to_annotate', 'system'),
('plant_022.pcd', 'tomato-june', 'plant_022.pcd', 'plot_b', 0, 'to_annotate', 'system');
--> statement-breakpoint
INSERT INTO `labels` (`id`, `dataset_id`, `group_name`, `name`, `color`, `shortcut`, `sort_order`) VALUES
('healthy-leaf', 'tomato-june', 'Plant tissue', 'Healthy leaf', '#8bd450', '1', 10),
('damaged-leaf', 'tomato-june', 'Plant tissue', 'Damaged leaf', '#f2bb49', '2', 20),
('stem', 'tomato-june', 'Plant structure', 'Stem', '#d78855', '3', 30),
('flower', 'tomato-june', 'Plant structure', 'Flower', '#dca2f3', '4', 40),
('soil', 'tomato-june', 'Environment', 'Soil', '#a68a6d', '5', 50),
('artifact', 'tomato-june', 'Quality control', 'Scan artifact', '#f26b72', '6', 60);
--> statement-breakpoint
PRAGMA optimize;
