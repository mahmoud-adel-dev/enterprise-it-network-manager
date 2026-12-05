CREATE TABLE `switch_config_snapshots` (
  `id` text PRIMARY KEY NOT NULL,
  `device_id` text NOT NULL REFERENCES `network_devices`(`id`) ON DELETE RESTRICT,
  `kind` text NOT NULL CONSTRAINT `switch_config_kind_check` CHECK (`kind` IN ('RUNNING','STARTUP')),
  `encrypted_config` text NOT NULL,
  `sha256` text NOT NULL,
  `created_by` text NOT NULL,
  `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `switch_config_device_idx` ON `switch_config_snapshots` (`device_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE `switch_change_requests` (
  `id` text PRIMARY KEY NOT NULL,
  `device_id` text NOT NULL REFERENCES `network_devices`(`id`) ON DELETE RESTRICT,
  `baseline_id` text NOT NULL REFERENCES `switch_config_snapshots`(`id`) ON DELETE RESTRICT,
  `proposal` text NOT NULL,
  `state` text NOT NULL CONSTRAINT `switch_change_state_check` CHECK (`state` IN ('PENDING','APPROVED','REVIEWED','CANCELLED')),
  `created_by` text NOT NULL,
  `reviewed_by` text,
  `verification_id` text REFERENCES `switch_config_snapshots`(`id`) ON DELETE RESTRICT,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `switch_change_device_idx` ON `switch_change_requests` (`device_id`,`created_at`);
