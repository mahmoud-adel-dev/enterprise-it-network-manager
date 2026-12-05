/**
 * Standalone SQLite Migration & Schema Compatibility Script (zero devDependencies).
 * Invoked via bundled node.exe on first run or upgrades after creating a consistent SQLite backup.
 */
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

function resolveDbPath() {
  if (process.env.DATABASE_PATH) return path.resolve(process.env.DATABASE_PATH);
  const dataDir =
    process.env.EIT_DATA_DIR ||
    path.join(process.env.LOCALAPPDATA || process.env.ProgramData || process.cwd(), 'EnterpriseITNetworkManager');
  return path.join(dataDir, 'database', 'endpoint-manager.sqlite');
}

function resolveMigrationsFolder() {
  const candidates = [
    path.resolve(__dirname, '..', 'src', 'server', 'db', 'migrations'),
    path.resolve(__dirname, '..', 'migrations'),
    path.resolve(process.cwd(), 'migrations'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'meta', '_journal.json'))) return c;
  }
  throw new Error('Could not locate database migrations folder.');
}

function main() {
  const dbPath = resolveDbPath();
  const migrationsDir = resolveMigrationsFolder();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const dbExistedBefore = fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0;
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
        id SERIAL PRIMARY KEY,
        hash text NOT NULL,
        created_at numeric
      );
    `);

    const appliedRows = db.prepare('SELECT hash, created_at FROM "__drizzle_migrations" ORDER BY created_at ASC').all();
    const appliedHashes = new Set(appliedRows.map((r) => r.hash));
    const journal = JSON.parse(fs.readFileSync(path.join(migrationsDir, 'meta', '_journal.json'), 'utf8'));

    let pendingCount = 0;
    const pendingEntries = [];

    for (const entry of journal.entries) {
      const sqlPath = path.join(migrationsDir, `${entry.tag}.sql`);
      const sqlText = fs.readFileSync(sqlPath, 'utf8');
      const hash = crypto.createHash('sha256').update(sqlText).digest('hex');
      if (!appliedHashes.has(hash)) {
        pendingEntries.push({ entry, sqlText, hash });
        pendingCount++;
      }
    }

    if (pendingCount > 0 && dbExistedBefore) {
      const dataDir = process.env.EIT_DATA_DIR || path.dirname(path.dirname(dbPath));
      const backupDir = path.join(dataDir, 'backups');
      fs.mkdirSync(backupDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupFile = path.join(backupDir, `pre-migration-${stamp}.sqlite`);
      db.pragma('wal_checkpoint(TRUNCATE)');
      fs.copyFileSync(dbPath, backupFile);
      console.log(`[migrate-standalone] Created pre-migration backup: ${backupFile}`);
    }

    const applyTx = db.transaction(() => {
      for (const { entry, sqlText, hash } of pendingEntries) {
        const statements = sqlText
          .split('--> statement-breakpoint')
          .map((s) => s.trim())
          .filter(Boolean);
        for (const stmt of statements) {
          db.exec(stmt);
        }
        db.prepare('INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES (?, ?)').run(
          hash,
          entry.when || Date.now(),
        );
        console.log(`[migrate-standalone] Applied ${entry.tag}`);
      }
    });

    applyTx.immediate();
    console.log(`[migrate-standalone] OK db=${dbPath} applied=${pendingCount} totalJournal=${journal.entries.length}`);
  } finally {
    db.close();
  }
}

main();
