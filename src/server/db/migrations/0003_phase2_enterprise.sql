-- Phase 2 Enterprise Security, Diagnostics, Cisco Monitoring, and 500-Endpoint Scaling Migration
-- Apply via `npm run db:migrate` only after taking a backup (`npm run db:backup`).

CREATE TABLE IF NOT EXISTS `revoked_sessions` (
  `session_id` text PRIMARY KEY NOT NULL,
  `user_id` text,
  `reason` text NOT NULL DEFAULT 'USER_LOGOUT',
  `revoked_at` integer NOT NULL,
  `expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `revoked_sessions_user_idx` ON `revoked_sessions` (`user_id`, `revoked_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `revoked_sessions_expires_idx` ON `revoked_sessions` (`expires_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `rate_limit_buckets` (
  `bucket_key` text PRIMARY KEY NOT NULL,
  `timestamps_json` text NOT NULL,
  `expires_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `rate_limit_expires_idx` ON `rate_limit_buckets` (`expires_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `endpoint_diagnostics` (
  `id` text PRIMARY KEY NOT NULL,
  `device_id` text NOT NULL REFERENCES `devices`(`id`) ON DELETE CASCADE,
  `diagnostic_type` text NOT NULL CONSTRAINT `endpoint_diag_type_check` CHECK (
    `diagnostic_type` IN (
      'REFRESH_INVENTORY',
      'HEALTH_SNAPSHOT',
      'SERVICE_STATUS_CHECK',
      'EVENT_LOG_SUMMARY',
      'PATCH_COMPLIANCE_CHECK',
      'NETWORK_CONNECTIVITY_CHECK'
    )
  ),
  `status` text NOT NULL DEFAULT 'PENDING' CONSTRAINT `endpoint_diag_status_check` CHECK (
    `status` IN ('PENDING', 'DISPATCHED', 'COMPLETED', 'FAILED')
  ),
  `requested_by` text NOT NULL,
  `requested_at` integer NOT NULL,
  `completed_at` integer,
  `maintenance_window` text,
  `reason` text,
  `result_json` text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `endpoint_diag_device_status_idx` ON `endpoint_diagnostics` (`device_id`, `status`, `requested_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `switch_metrics_history` (
  `id` text PRIMARY KEY NOT NULL,
  `network_device_id` text NOT NULL REFERENCES `network_devices`(`id`) ON DELETE CASCADE,
  `observed_at` integer NOT NULL,
  `cpu_percent` real,
  `memory_used_percent` real,
  `temperature_c` real,
  `uptime_seconds` integer,
  `poe_budget_watts` real,
  `poe_allocated_watts` real,
  `transport_mode` text NOT NULL DEFAULT 'FIXTURE_INGEST'
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `switch_metrics_device_time_idx` ON `switch_metrics_history` (`network_device_id`, `observed_at`);
--> statement-breakpoint
-- 500-endpoint scaling query indexes
CREATE INDEX IF NOT EXISTS `devices_status_seen_idx` ON `devices` (`online_status`, `last_seen_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `deployment_targets_poll_idx` ON `deployment_targets` (`device_id`, `status`, `next_attempt_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `discovery_results_run_ip_idx` ON `discovery_results` (`run_id`, `ip_address`);
