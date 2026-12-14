import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_INIT_SQL_PATH,
  DEFAULT_MIGRATIONS_DIR,
  listMigrationFiles,
  runMigrations,
} from '../db/migrate.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const initSqlPath = path.resolve(__dirname, '../db/init.sql');
const migration001Path = path.resolve(
  __dirname,
  '../db/migrations/001_mission_progression_unique.sql'
);

function createFakePool({
  appliedVersions = [],
  failOnSqlIncludes = null,
} = {}) {
  const queries = [];
  const applied = new Set(appliedVersions);
  let releaseCount = 0;

  const client = {
    async query(sql, params = []) {
      const normalized = sql.trim();
      queries.push({ sql: normalized, params });

      if (
        normalized === 'BEGIN' ||
        normalized === 'COMMIT' ||
        normalized === 'ROLLBACK'
      ) {
        return { rows: [] };
      }

      if (
        normalized.startsWith('CREATE TABLE IF NOT EXISTS schema_migrations')
      ) {
        return { rows: [] };
      }

      if (normalized.startsWith('SELECT version FROM schema_migrations')) {
        return {
          rows: [...applied].map((version) => ({ version })),
        };
      }

      if (normalized.startsWith('INSERT INTO schema_migrations')) {
        applied.add(params[0]);
        return { rows: [] };
      }

      if (failOnSqlIncludes && normalized.includes(failOnSqlIncludes)) {
        throw new Error('Erreur SQL simulée');
      }

      return { rows: [] };
    },
    release() {
      releaseCount += 1;
    },
  };

  const pool = {
    async connect() {
      return client;
    },
    queries,
    applied,
    getReleaseCount() {
      return releaseCount;
    },
  };

  return pool;
}

describe('Lot 2 - Issue #102 : Migrations BDD idempotentes', () => {
  describe('Idempotence de backend/db/init.sql et migration 001', () => {
    it('définit la contrainte UNIQUE uq_mission_description et ON CONFLICT (description) dans init.sql', () => {
      const initSql = fs.readFileSync(initSqlPath, 'utf8');

      assert.ok(
        initSql.includes(
          'CONSTRAINT uq_mission_description UNIQUE (description)'
        ),
        'Contrainte uq_mission_description manquante sur mission_progression'
      );
      assert.ok(
        initSql.includes('ON CONFLICT (description) DO NOTHING'),
        'Le seed mission_progression doit utiliser ON CONFLICT (description) DO NOTHING'
      );
      assert.equal(
        fs.existsSync(migration001Path),
        true,
        'La migration 001_mission_progression_unique.sql doit exister'
      );
    });
  });

  describe('listMigrationFiles', () => {
    it('retourne les fichiers .sql triés par ordre lexicographique et ignore les autres fichiers', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codearena-mig-'));
      try {
        fs.writeFileSync(path.join(tmpDir, '002_second.sql'), 'SELECT 2;');
        fs.writeFileSync(path.join(tmpDir, '001_first.sql'), 'SELECT 1;');
        fs.writeFileSync(path.join(tmpDir, 'README.md'), '# ignore');
        fs.writeFileSync(path.join(tmpDir, '.gitkeep'), '');

        const files = listMigrationFiles(tmpDir);
        assert.deepEqual(files, ['001_first.sql', '002_second.sql']);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('retourne un tableau vide si le répertoire n’existe pas', () => {
      const missingDir = path.join(os.tmpdir(), `missing-${Date.now()}`);
      assert.deepEqual(listMigrationFiles(missingDir), []);
    });
  });

  describe('runMigrations', () => {
    it('crée schema_migrations, exécute 000_init.sql puis les migrations dans l’ordre en transaction', async () => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codearena-run-'));
      const tmpInit = path.join(tmpRoot, 'init.sql');
      const tmpMigDir = path.join(tmpRoot, 'migrations');
      fs.mkdirSync(tmpMigDir);
      fs.writeFileSync(tmpInit, 'CREATE TABLE IF NOT EXISTS demo (id INT);');
      fs.writeFileSync(
        path.join(tmpMigDir, '001_a.sql'),
        'ALTER TABLE demo ADD COLUMN a INT;'
      );
      fs.writeFileSync(
        path.join(tmpMigDir, '002_b.sql'),
        'ALTER TABLE demo ADD COLUMN b INT;'
      );

      try {
        const fakePool = createFakePool();
        const result = await runMigrations({
          pool: fakePool,
          initSqlPath: tmpInit,
          migrationsDir: tmpMigDir,
          logger: { log() {}, error() {} },
        });

        assert.deepEqual(result.applied, [
          '000_init.sql',
          '001_a.sql',
          '002_b.sql',
        ]);
        assert.deepEqual(result.skipped, []);
        assert.equal(fakePool.getReleaseCount(), 1);

        const sqlTexts = fakePool.queries.map((q) => q.sql);
        assert.ok(
          sqlTexts[0].startsWith('CREATE TABLE IF NOT EXISTS schema_migrations')
        );

        const insertCalls = fakePool.queries.filter((q) =>
          q.sql.startsWith('INSERT INTO schema_migrations')
        );
        assert.deepEqual(
          insertCalls.map((q) => q.params),
          [['000_init.sql'], ['001_a.sql'], ['002_b.sql']]
        );
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    });

    it('ignore les migrations déjà appliquées lors d’une seconde exécution (idempotence)', async () => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codearena-idem-'));
      const tmpInit = path.join(tmpRoot, 'init.sql');
      const tmpMigDir = path.join(tmpRoot, 'migrations');
      fs.mkdirSync(tmpMigDir);
      fs.writeFileSync(tmpInit, 'SELECT 1;');
      fs.writeFileSync(path.join(tmpMigDir, '001_a.sql'), 'SELECT 2;');
      fs.writeFileSync(path.join(tmpMigDir, '002_b.sql'), 'SELECT 3;');

      try {
        const fakePool = createFakePool({
          appliedVersions: ['000_init.sql', '001_a.sql'],
        });

        const firstRun = await runMigrations({
          pool: fakePool,
          initSqlPath: tmpInit,
          migrationsDir: tmpMigDir,
          logger: { log() {}, error() {} },
        });

        assert.deepEqual(firstRun.applied, ['002_b.sql']);
        assert.deepEqual(firstRun.skipped, ['000_init.sql', '001_a.sql']);

        const secondRun = await runMigrations({
          pool: fakePool,
          initSqlPath: tmpInit,
          migrationsDir: tmpMigDir,
          logger: { log() {}, error() {} },
        });

        assert.deepEqual(secondRun.applied, []);
        assert.deepEqual(secondRun.skipped, [
          '000_init.sql',
          '001_a.sql',
          '002_b.sql',
        ]);
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    });

    it('exécute ROLLBACK, libère le client et stoppe si une migration échoue', async () => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codearena-fail-'));
      const tmpInit = path.join(tmpRoot, 'init.sql');
      const tmpMigDir = path.join(tmpRoot, 'migrations');
      fs.mkdirSync(tmpMigDir);
      fs.writeFileSync(tmpInit, 'SELECT 1;');
      fs.writeFileSync(path.join(tmpMigDir, '001_bad.sql'), 'BROKEN_SQL_HERE;');
      fs.writeFileSync(path.join(tmpMigDir, '002_never.sql'), 'SELECT 999;');

      try {
        const fakePool = createFakePool({
          failOnSqlIncludes: 'BROKEN_SQL_HERE',
        });

        await assert.rejects(
          () =>
            runMigrations({
              pool: fakePool,
              initSqlPath: tmpInit,
              migrationsDir: tmpMigDir,
              logger: { log() {}, error() {} },
            }),
          /Erreur SQL simulée/
        );

        assert.equal(fakePool.getReleaseCount(), 1);
        const sqlTexts = fakePool.queries.map((q) => q.sql);
        assert.ok(sqlTexts.includes('ROLLBACK'));
        assert.equal(sqlTexts.includes('SELECT 999;'), false);
        assert.equal(fakePool.applied.has('001_bad.sql'), false);
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    });
  });

  describe('Chemins par défaut', () => {
    it('pointe vers backend/db/init.sql et backend/db/migrations', () => {
      assert.equal(DEFAULT_INIT_SQL_PATH, initSqlPath);
      assert.equal(
        DEFAULT_MIGRATIONS_DIR,
        path.resolve(__dirname, '../db/migrations')
      );
    });
  });
});
