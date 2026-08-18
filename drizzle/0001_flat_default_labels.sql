DELETE FROM `labels` WHERE `dataset_id` = 'tomato-june';
--> statement-breakpoint
INSERT INTO `labels` (`id`, `dataset_id`, `group_name`, `name`, `color`, `shortcut`, `sort_order`) VALUES
('none', 'tomato-june', 'Labels', 'None', '#7d8a84', '0', 0),
('leaf', 'tomato-june', 'Labels', 'Leaf', '#8bd450', '1', 10),
('stem', 'tomato-june', 'Labels', 'Stem', '#e6bb55', '2', 20),
('root', 'tomato-june', 'Labels', 'Root', '#d98252', '3', 30),
('petiole', 'tomato-june', 'Labels', 'Petiole', '#b99ae8', '4', 40);
--> statement-breakpoint
PRAGMA optimize;
