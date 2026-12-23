import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  POLYMORPHIC_CANONICAL_METHODS,
  POLYMORPHISM_ELO_THRESHOLD,
  generatePolymorphicApi,
  resolveMatchPolymorphism,
  shouldEnablePolymorphism,
} from '../services/apiPolymorphism.js';
import {
  evaluateEditTelemetry,
  recordEditTelemetry,
} from '../services/antiCheatTelemetryService.js';
import {
  MIN_TOKENS_FOR_PLAGIARISM,
  PLAGIARISM_SIMILARITY_THRESHOLD,
  computeFingerprintSimilarity,
  normalizePythonCodeToAstFingerprint,
  scanSubmissionForPlagiarism,
} from '../services/plagiarismService.js';
import {
  createGetPolymorphismHandler,
  createListReviewsHandler,
  createScanPlagiarismHandler,
  createSubmitTelemetryHandler,
  createUpdateReviewHandler,
} from '../routes/anticheat.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migration009Path = path.resolve(
  __dirname,
  '../db/migrations/009_v2_anticheat_telemetry_plagiarism.sql'
);
const anticheatRoutePath = path.resolve(__dirname, '../routes/anticheat.js');

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

describe('Lot 5 v2.0 - Anti-triche S6 (#181, #184, #185)', () => {
  it('définit la migration SQL 009 idempotente et attache le JWT par route', () => {
    assert.equal(fs.existsSync(migration009Path), true);
    const sql = fs.readFileSync(migration009Path, 'utf8');
    assert.ok(sql.includes('match_edit_telemetry'));
    assert.ok(sql.includes('anticheat_review_queue'));
    assert.ok(sql.includes('submission_ast_fingerprint'));

    const routeSrc = fs.readFileSync(anticheatRoutePath, 'utf8');
    assert.equal(
      /router\.use\(\s*authenticateToken\s*\)/.test(routeSrc),
      false,
      'anticheat.js ne doit pas bloquer les routes publiques /api/* avec router.use(authenticateToken)'
    );
  });

  it('#181 : active le polymorphisme uniquement en Ranked haut ELO de façon déterministe', () => {
    assert.equal(
      shouldEnablePolymorphism({ mode: 'CASUAL', p1Elo: 1800, p2Elo: 1800 }),
      false
    );
    assert.equal(
      shouldEnablePolymorphism({ mode: 'OFFLINE', p1Elo: 1800, p2Elo: 1800 }),
      false
    );
    assert.equal(
      shouldEnablePolymorphism({
        mode: 'RANKED',
        p1Elo: POLYMORPHISM_ELO_THRESHOLD - 1,
        p2Elo: 1200,
      }),
      false
    );
    assert.equal(
      shouldEnablePolymorphism({
        mode: 'RANKED',
        p1Elo: POLYMORPHISM_ELO_THRESHOLD,
        p2Elo: 1200,
      }),
      true
    );

    const a = generatePolymorphicApi(4242, '2.0.0');
    const b = generatePolymorphicApi(4242, '2.0.0');
    const c = generatePolymorphicApi(4243, '2.0.0');
    assert.deepEqual(a.aliases, b.aliases);
    assert.notDeepEqual(a.aliases, c.aliases);
    assert.equal(
      Object.keys(a.aliases).length,
      POLYMORPHIC_CANONICAL_METHODS.length
    );
    assert.equal(
      new Set(Object.values(a.aliases)).size,
      POLYMORPHIC_CANONICAL_METHODS.length
    );

    const disabled = resolveMatchPolymorphism({
      mode: 'RANKED',
      p1Elo: 1000,
      p2Elo: 1050,
      mapSeed: 4242,
    });
    assert.equal(disabled.enabled, false);
  });

  it('#184 : calcule le score de suspicion, ignore Offline/Casual et ne bannit jamais automatiquement', async () => {
    const ignored = evaluateEditTelemetry({
      mode: 'CASUAL',
      pasteAttempts: 5,
      maxBurstChars: 500,
    });
    assert.equal(ignored.ignored, true);
    assert.equal(ignored.shouldQueueReview, false);
    assert.equal(ignored.autoBanned, false);

    const singleSignal = evaluateEditTelemetry({
      mode: 'RANKED',
      pasteAttempts: 1,
    });
    assert.equal(singleSignal.shouldQueueReview, false);
    assert.equal(singleSignal.autoBanned, false);

    const multiSignal = evaluateEditTelemetry({
      mode: 'RANKED',
      pasteAttempts: 3,
      burstInsertEvents: 2,
      maxBurstChars: 240,
      blurCount: 7,
      blurTotalMs: 70000,
      keystrokeCount: 200,
      backspaceCount: 1,
      finalCodeLength: 320,
      editDurationMs: 10000,
    });
    assert.equal(multiSignal.shouldQueueReview, true);
    assert.equal(multiSignal.severity, 'HIGH');
    assert.equal(multiSignal.autoBanned, false);
    assert.ok(multiSignal.suspicionScore >= 80);

    const calls = [];
    const db = {
      async query(sql, params) {
        calls.push({ sql, params });
        if (sql.includes('INSERT INTO match_edit_telemetry')) {
          return { rows: [{ telemetry_id: 11 }] };
        }
        if (sql.includes('INSERT INTO anticheat_review_queue')) {
          return { rows: [{ review_id: 22 }] };
        }
        return { rows: [] };
      },
    };
    const rec = await recordEditTelemetry(db, {
      playerId: 5,
      matchId: 100,
      roundNumber: 1,
      mode: 'RANKED',
      metrics: {
        pasteAttempts: 3,
        maxBurstChars: 220,
        burstInsertEvents: 1,
        blurCount: 6,
      },
    });
    assert.equal(rec.saved, true);
    assert.equal(rec.reviewQueued, true);
    assert.equal(rec.reviewId, 22);
    assert.equal(rec.autoBanned, false);
    assert.ok(calls.some((c) => c.sql.includes('anticheat_review_queue')));
  });

  it('#185 : détecte les clones après renommage de variables et enfile une revue sans auto-ban', async () => {
    const codeA = [
      'def on_tick(game):',
      '    enemy = game.nearest_enemy()',
      '    dist = game.distance_to(enemy)',
      '    if dist <= 2 and game.has_line_of_sight(enemy):',
      '        return game.attack(enemy)',
      '    return game.move_towards(enemy)',
    ].join('\n');
    const codeB = [
      '# commentaire different',
      'def on_tick(bot):',
      '    foe = bot.nearest_enemy()',
      '    d = bot.distance_to(foe)',
      '    if d <= 5 and bot.has_line_of_sight(foe):',
      '        return bot.attack(foe)',
      '    return bot.move_towards(foe)',
    ].join('\n');
    const codeC = 'def on_tick(game):\n    return game.shield()\n';

    const fpA = normalizePythonCodeToAstFingerprint(codeA);
    const fpB = normalizePythonCodeToAstFingerprint(codeB);
    const fpC = normalizePythonCodeToAstFingerprint(codeC);

    assert.ok(fpA.nodeCount >= MIN_TOKENS_FOR_PLAGIARISM);
    assert.equal(fpA.astHash, fpB.astHash);
    assert.equal(computeFingerprintSimilarity(fpA, fpB).similarity, 1);
    assert.ok(
      computeFingerprintSimilarity(fpA, fpC).similarity <
        PLAGIARISM_SIMILARITY_THRESHOLD
    );

    const dbCalls = [];
    const scanRes = await scanSubmissionForPlagiarism(
      {
        async query(sql, params) {
          dbCalls.push({ sql, params });
          if (sql.includes('INSERT INTO submission_ast_fingerprint')) {
            return { rows: [{ fingerprint_id: 9 }] };
          }
          if (sql.includes('SELECT fingerprint_id')) {
            return {
              rows: [
                {
                  fingerprint_id: 3,
                  match_id: 42,
                  player_id: 99,
                  round_number: 1,
                  ast_hash: fpA.astHash,
                  node_count: fpA.nodeCount,
                  shingles: fpA.shingles,
                },
              ],
            };
          }
          if (sql.includes('INSERT INTO anticheat_review_queue')) {
            return { rows: [{ review_id: 77 }] };
          }
          return { rows: [] };
        },
      },
      { playerId: 7, matchId: 50, roundNumber: 1, mode: 'RANKED', code: codeB }
    );
    assert.equal(scanRes.flagged, true);
    assert.equal(scanRes.reviewQueued, true);
    assert.equal(scanRes.reviewId, 77);
    assert.equal(scanRes.autoBanned, false);
    assert.equal(scanRes.matches[0].exactMatch, true);
    assert.ok(dbCalls.some((c) => c.sql.includes('anticheat_review_queue')));
  });

  it('expose les handlers HTTP REST protégés et validés', async () => {
    const polyRes = createMockRes();
    await createGetPolymorphismHandler({
      async query() {
        return {
          rows: [
            {
              match_id: 12,
              player_1_id: 5,
              player_2_id: 6,
              mode: 'RANKED',
              engine_version: '2.0.0',
              p1_elo_before: 1500,
              p2_elo_before: 1480,
              map_config: { mapSeed: 777 },
            },
          ],
        };
      },
    })({ user: { player_id: 5 }, params: { matchId: '12' } }, polyRes);
    assert.equal(polyRes.statusCode, 200);
    assert.equal(polyRes.body.enabled, true);

    const telRes = createMockRes();
    await createSubmitTelemetryHandler({
      async query() {
        return { rows: [{ telemetry_id: 1 }] };
      },
    })(
      {
        user: { player_id: 5 },
        body: { mode: 'RANKED', pasteAttempts: 1 },
      },
      telRes
    );
    assert.equal(telRes.statusCode, 200);
    assert.equal(telRes.body.autoBanned, false);

    const scanRes = createMockRes();
    await createScanPlagiarismHandler({
      async query() {
        return { rows: [] };
      },
    })(
      {
        user: { player_id: 5 },
        body: { code: 'def on_tick(g):\n    return g.wait()\n' },
      },
      scanRes
    );
    assert.equal(scanRes.statusCode, 200);

    const listRes = createMockRes();
    await createListReviewsHandler({
      async query() {
        return { rows: [{ review_id: 1, status: 'PENDING' }] };
      },
    })({ user: { player_id: 1 }, query: { status: 'PENDING' } }, listRes);
    assert.equal(listRes.statusCode, 200);
    assert.equal(listRes.body.reviews.length, 1);

    const patchRes = createMockRes();
    await createUpdateReviewHandler({
      async query() {
        return { rows: [{ review_id: 1, status: 'DISMISSED' }] };
      },
    })(
      {
        user: { player_id: 1 },
        params: { id: '1' },
        body: { status: 'DISMISSED', reviewer_note: 'Faux positif' },
      },
      patchRes
    );
    assert.equal(patchRes.statusCode, 200);
    assert.equal(patchRes.body.review.status, 'DISMISSED');
  });
});
