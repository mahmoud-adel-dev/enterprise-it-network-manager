import { sqliteTable, text, integer, index, check } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import { networkDevices } from './network';
export const switchConfigSnapshots=sqliteTable('switch_config_snapshots',{
  id:text('id').primaryKey(),deviceId:text('device_id').notNull().references(()=>networkDevices.id,{onDelete:'restrict'}),kind:text('kind').notNull(),encryptedConfig:text('encrypted_config').notNull(),sha256:text('sha256').notNull(),createdBy:text('created_by').notNull(),createdAt:integer('created_at').notNull(),
},t=>[index('switch_config_device_idx').on(t.deviceId,t.createdAt),check('switch_config_kind_check',sql`${t.kind} IN ('RUNNING','STARTUP')`)]);
export const switchChangeRequests=sqliteTable('switch_change_requests',{
  id:text('id').primaryKey(),deviceId:text('device_id').notNull().references(()=>networkDevices.id,{onDelete:'restrict'}),baselineId:text('baseline_id').notNull().references(()=>switchConfigSnapshots.id,{onDelete:'restrict'}),proposal:text('proposal').notNull(),state:text('state').notNull(),createdBy:text('created_by').notNull(),reviewedBy:text('reviewed_by'),verificationId:text('verification_id').references(()=>switchConfigSnapshots.id,{onDelete:'restrict'}),createdAt:integer('created_at').notNull(),updatedAt:integer('updated_at').notNull(),
},t=>[index('switch_change_device_idx').on(t.deviceId,t.createdAt),check('switch_change_state_check',sql`${t.state} IN ('PENDING','APPROVED','REVIEWED','CANCELLED')`)]);
