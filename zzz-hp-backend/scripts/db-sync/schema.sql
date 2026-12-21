CREATE TABLE `character` (
  `id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL,
  `name` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `profession` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `element` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `support_needs` json NOT NULL,
  `avatar_image` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `note` text COLLATE utf8mb4_unicode_ci NOT NULL,
  `base_panel` json NOT NULL,
  `mindscape_notes` json NOT NULL,
  `mindscape_buffs` json NOT NULL,
  `raw_json` json NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `W-Engine` (
  `id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL,
  `name` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `profession` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `rarity` varchar(10) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'A',
  `avatar_image` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `note` text COLLATE utf8mb4_unicode_ci NOT NULL,
  `base_atk` decimal(12,2) NOT NULL DEFAULT '0.00',
  `base_def` decimal(12,2) NOT NULL DEFAULT '0.00',
  `advanced_stats` json NOT NULL,
  `fixed_buffs` json NOT NULL,
  `refinement_buffs` json NOT NULL,
  `raw_json` json NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `bangboo` (
  `id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL,
  `name` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `avatar_image` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `fixed_mods` json NOT NULL,
  `refinement_mods` json NOT NULL,
  `raw_json` json NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `drive_disc` (
  `id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL,
  `name` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `avatar_image` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `two_piece_note` text COLLATE utf8mb4_unicode_ci NOT NULL,
  `four_piece_note` text COLLATE utf8mb4_unicode_ci NOT NULL,
  `two_piece_mods` json NOT NULL,
  `four_piece_buffs` json NOT NULL,
  `raw_json` json NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `calculator_skills` (
  `id` varchar(64) NOT NULL,
  `agent_id` varchar(64) NOT NULL DEFAULT '',
  `name` varchar(128) NOT NULL,
  `damage_type` varchar(32) NOT NULL DEFAULT 'normal',
  `skill_types` text,
  `base_mult` double NOT NULL DEFAULT '0',
  `settlement_mult` double NOT NULL DEFAULT '0',
  `sort_order` int NOT NULL DEFAULT '0',
  `element` varchar(16) NOT NULL DEFAULT '',
  `owner_group_id` varchar(64) DEFAULT NULL,
  `note` varchar(255) NOT NULL DEFAULT '',
  `mult_source` varchar(16) DEFAULT NULL,
  `damage_percentage` double DEFAULT NULL,
  `damage_percentage_growth` double DEFAULT NULL,
  `radiance_talent_key` varchar(32) DEFAULT NULL,
  `intrinsic_multipliers` text,
  `creation_source` varchar(16) DEFAULT NULL,
  `cloned_from_skill_id` varchar(64) DEFAULT NULL,
  `multiplier_mode` varchar(16) DEFAULT NULL,
  `multiplier_talent_level_key` varchar(32) DEFAULT NULL,
  `multiplier_correction_percent` double DEFAULT NULL,
  `is_polar_disorder` tinyint(1) DEFAULT NULL,
  `clone_relation_mode` varchar(16) NOT NULL DEFAULT 'none',
  `definition_revision` varchar(64) DEFAULT NULL,
  `clone_source_revision` varchar(64) DEFAULT NULL,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `skill_parameters` json DEFAULT NULL,
  `nanoka_protected` tinyint(1) NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `calculator_skill_groups` (
  `id` varchar(64) NOT NULL,
  `agent_id` varchar(64) NOT NULL DEFAULT '',
  `name` varchar(128) NOT NULL,
  `note` text,
  `members` text,
  `sort_order` int NOT NULL DEFAULT '0',
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `calculator_damage_event_modes` (
  `id` varchar(64) NOT NULL,
  `agent_id` varchar(64) NOT NULL DEFAULT '',
  `name` varchar(128) NOT NULL,
  `mode_type` varchar(16) NOT NULL DEFAULT 'direct',
  `events_json` json NOT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `boss_info` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `boss_name` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `defense` decimal(8,1) NOT NULL DEFAULT '0.0',
  `level` int unsigned NOT NULL DEFAULT '1',
  `boss_image` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `weakness` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `resistance` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `crisis_base_hp` double DEFAULT NULL,
  `stagger_multiplier` decimal(5,3) NOT NULL DEFAULT '1.500',
  `stagger_time` decimal(8,2) DEFAULT NULL,
  `field_buff_name` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `field_buff_text` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
  `field_buff_image` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `field_buff_effect_blocks` json DEFAULT NULL,
  `field_buff_sets` json DEFAULT NULL,
  `resistance_high` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `anomaly_bar_coefficient` decimal(6,4) DEFAULT NULL,
  `weakness_sets` json DEFAULT NULL,
  `scoring_note` text COLLATE utf8mb4_unicode_ci,
  `scoring_note_sets` json DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_boss_name` (`boss_name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `buff` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `version` varchar(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `phase` varchar(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `buff_name` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `buff` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
  `buff_image` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `effect_blocks` json DEFAULT NULL,
  `mode` varchar(20) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'crisis',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `boss` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `version` varchar(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `phase` varchar(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `boss_name` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `hp` int unsigned NOT NULL DEFAULT '0',
  `hp_coeff_percent` int DEFAULT NULL,
  `defense` decimal(8,1) NOT NULL DEFAULT '0.0',
  `level` int unsigned NOT NULL DEFAULT '1',
  `room` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `weakness` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `resistance` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `boss_image` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `stagger_multiplier` decimal(5,3) DEFAULT NULL,
  `stagger_time` decimal(8,2) DEFAULT NULL,
  `mode` varchar(20) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'crisis',
  `field_buff_set_id` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `resistance_high` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `weakness_set_id` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `scoring_note_set_id` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `scoring_note` text COLLATE utf8mb4_unicode_ci,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `date` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `mode` varchar(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'crisis',
  `version` varchar(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `phase` varchar(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `start_date` date NOT NULL,
  `end_date` date NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_date_mode_version_phase` (`mode`,`version`,`phase`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `deduction_node` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `version` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL,
  `phase` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '1',
  `node_id` varchar(20) COLLATE utf8mb4_unicode_ci NOT NULL,
  `node_name` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `node_type` int NOT NULL DEFAULT '0',
  `prev_node` varchar(20) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `story_text` text COLLATE utf8mb4_unicode_ci,
  `story_options_json` json DEFAULT NULL,
  `layers_json` json DEFAULT NULL,
  `buffs_json` json DEFAULT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `period_name` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_dd_node` (`version`,`phase`,`node_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `affix_preset_scheme` (
  `name` varchar(64) NOT NULL,
  `is_default` tinyint(1) NOT NULL DEFAULT '0',
  `sort_order` int NOT NULL DEFAULT '0',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `affix_preset_group` (
  `scheme` varchar(64) NOT NULL DEFAULT '',
  `name` varchar(64) NOT NULL,
  `cap` int NOT NULL DEFAULT '0',
  `sort_order` int NOT NULL DEFAULT '0',
  `raw_json` json NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`scheme`,`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `affix_preset_entry` (
  `scheme` varchar(64) NOT NULL DEFAULT '',
  `id` varchar(64) NOT NULL,
  `label` varchar(255) NOT NULL,
  `target` varchar(64) NOT NULL,
  `per_roll` decimal(12,2) NOT NULL DEFAULT '0.00',
  `cap` int NOT NULL DEFAULT '0',
  `group_name` varchar(64) NOT NULL DEFAULT '',
  `roll_cost` int NOT NULL DEFAULT '1',
  `enabled_by_default` tinyint(1) NOT NULL DEFAULT '0',
  `sort_order` int NOT NULL DEFAULT '0',
  `raw_json` json NOT NULL,
  `effect_json` json DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`scheme`,`id`),
  KEY `idx_group_sort` (`scheme`,`group_name`,`sort_order`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `changelog` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `version` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL,
  `title` varchar(200) COLLATE utf8mb4_unicode_ci NOT NULL,
  `content` text COLLATE utf8mb4_unicode_ci NOT NULL,
  `published_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_changelog_published` (`published_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `site_info_section` (
  `panel_key` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL,
  `title` varchar(120) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `content` text COLLATE utf8mb4_unicode_ci NOT NULL,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`panel_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `id_table` (
  `id` int unsigned NOT NULL,
  `tid` int unsigned NOT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `id_info` (
  `id` int unsigned NOT NULL,
  `version` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL,
  `phase` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL,
  `room` varchar(10) COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `id_buff` (
  `id` int unsigned NOT NULL,
  `version` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL,
  `phase` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL,
  `buff_image` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
