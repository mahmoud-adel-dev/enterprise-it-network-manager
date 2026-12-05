import { NextResponse } from 'next/server';
import { APP_RELEASE_METADATA } from '@/lib/app-version';
import { isSetupComplete } from '@/server/auth/rbac';
import { getSqlite } from '@/server/db';
import { getSecurityMigrationStatus } from '@/server/services/security-integrity';

export const dynamic = 'force-dynamic';

export async function GET() {
  let dbHealthy = false;
  let migration0003Applied = false;
  let setupComplete = false;

  try {
    const sqlite = getSqlite();
    sqlite.prepare('SELECT 1').get();
    dbHealthy = true;
    migration0003Applied = getSecurityMigrationStatus(sqlite).migration0003Applied;
    setupComplete = await isSetupComplete();
  } catch {
    dbHealthy = false;
  }

  return NextResponse.json({
    ...APP_RELEASE_METADATA,
    runtime: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      desktopShell: process.env['EIT_DESKTOP_MODE'] || 'STANDALONE_WEB',
      serviceMode: process.env['EIT_INSTALL_MODE'] || 'DESKTOP',
    },
    health: {
      ok: dbHealthy,
      databaseReady: dbHealthy,
      migration0003Applied,
      setupComplete,
    },
  });
}
