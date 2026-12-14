import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './pool.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_INIT_SQL_PATH = path.resolve(__dirname, 'init.sql');
export const DEFAULT_MIGRATIONS_DIR = path.resolve(__dirname, 'migrations');

const BASELINE_MIGRATION_VERSION = '000_init.sql';

/**
 * Retourne la liste triée des fichiers SQL présents dans le dossier de migrations.
 *
 * @param {string} migrationsDir
 * @returns {string[]}
 */
export function listMigrationFiles(migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  if (!migrationsDir || !fs.existsSync(migrationsDir)) {
    return [];
  }

  return fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Construit la liste ordonnée des migrations à appliquer (socle init.sql puis migrations/).
 */
function buildMigrationPlan(initSqlPath, migrationsDir) {
  const plan = [];

  if (initSqlPath && fs.existsSync(initSqlPath)) {
    plan.push({
      version: BASELINE_MIGRATION_VERSION,
      filePath: initSqlPath,
    });
  }

  for (const fileName of listMigrationFiles(migrationsDir)) {
    plan.push({
      version: fileName,
      filePath: path.join(migrationsDir, fileName),
    });
  }

  return plan;
}

/**
 * Applique de manière idempotente les migrations SQL sur PostgreSQL sans perte de données.
 *
 * @param {object} [options]
 * @returns {Promise<{ applied: string[], skipped: string[] }>}
 */
export async function runMigrations({
  pool: dbPool = pool,
  initSqlPath = DEFAULT_INIT_SQL_PATH,
  migrationsDir = DEFAULT_MIGRATIONS_DIR,
  logger = console,
} = {}) {
  const plan = buildMigrationPlan(initSqlPath, migrationsDir);
  const client = await dbPool.connect();
  const applied = [];
  const skipped = [];

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(255) PRIMARY KEY,
        applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);

    const existingRes = await client.query(
      'SELECT version FROM schema_migrations ORDER BY version ASC'
    );
    const appliedSet = new Set(existingRes.rows.map((row) => row.version));

    for (const migration of plan) {
      if (appliedSet.has(migration.version)) {
        skipped.push(migration.version);
        continue;
      }

      const sql = fs.readFileSync(migration.filePath, 'utf8');
      await client.query('BEGIN');
      try {
        if (sql.trim().length > 0) {
          await client.query(sql);
        }
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          [migration.version]
        );
        await client.query('COMMIT');
        appliedSet.add(migration.version);
        applied.push(migration.version);
        logger?.log?.(`[migrate] Appliquée : ${migration.version}`);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }

    return { applied, skipped };
  } finally {
    client.release();
  }
}

const isMainModule =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === __filename;

if (isMainModule) {
  try {
    const { applied, skipped } = await runMigrations();
    console.log(
      `[migrate] Terminé (${applied.length} appliquée(s), ${skipped.length} déjà à jour).`
    );
  } catch (error) {
    console.error('[migrate] Échec de la migration :', error.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
