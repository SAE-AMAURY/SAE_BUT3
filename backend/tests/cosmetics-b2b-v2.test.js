import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COSMETIC_CATALOG,
  assertZeroGameplayImpact,
  computeWebhookSignature,
  equipCosmeticItem,
  processShopWebhookEvent,
  verifyWebhookSignature,
} from '../services/cosmeticsService.js';
import {
  buildProjectorTournamentView,
  summarizeClassroomProgress,
  validateWeeklyAssignment,
} from '../services/classroomService.js';
import {
  createGetCosmeticsCatalogHandler,
  createShopCheckoutHandler,
  createShopWebhookHandler,
} from '../routes/cosmetics.js';
import {
  createAssignmentHandler,
  createClassroomHandler,
  createClassroomProgressHandler,
  createClassroomProjectorHandler,
} from '../routes/b2b.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migration011Path = path.resolve(
  __dirname,
  '../db/migrations/011_v2_cosmetics_shop_b2b.sql'
);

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

describe('Lot 6B v2.0 - Cosmétiques, Boutique HMAC & B2B (#193, #195, #196)', () => {
  it('définit la migration 011 idempotente sans router.use(authenticateToken)', () => {
    assert.equal(fs.existsSync(migration011Path), true);
    const sql = fs.readFileSync(migration011Path, 'utf8');
    assert.ok(sql.includes('cosmetic_item'));
    assert.ok(sql.includes('player_cosmetic_inventory'));
    assert.ok(sql.includes('shop_order'));
    assert.ok(sql.includes('payment_webhook_event'));
    assert.ok(sql.includes('classroom_assignment'));
    assert.ok(sql.includes('classroom_submission'));

    for (const rel of ['../routes/cosmetics.js', '../routes/b2b.js']) {
      const src = fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
      assert.equal(/router\.use\(\s*authenticateToken\s*\)/.test(src), false);
    }
  });

  it('#193 : garantit zéro impact gameplay et refuse d’équiper un objet non possédé', async () => {
    assert.ok(COSMETIC_CATALOG.length >= 6);
    for (const item of COSMETIC_CATALOG) {
      assert.equal(assertZeroGameplayImpact(item), true);
    }
    assert.throws(
      () =>
        assertZeroGameplayImpact({ item_code: 'bad', metadata: { hp: 50 } }),
      /Impact gameplay interdit/
    );

    const denied = await equipCosmeticItem(
      {
        async query(sql) {
          if (sql.includes('FROM cosmetic_item')) {
            return {
              rows: [
                { item_code: 'skin_neon_ronin', slot: 'SKIN', metadata: {} },
              ],
            };
          }
          return { rows: [] };
        },
      },
      { playerId: 1, itemCode: 'skin_neon_ronin' }
    );
    assert.equal(denied.ok, false);
    assert.equal(denied.statusCode, 403);
    assert.equal(denied.code, 'NOT_OWNED');

    const catRes = createMockRes();
    await createGetCosmeticsCatalogHandler({
      async query() {
        return { rows: [] };
      },
    })({}, catRes);
    assert.equal(catRes.statusCode, 200);
    assert.equal(catRes.body.gameplayImpact, false);
  });

  it('#195 : calcule le prix côté serveur, valide HMAC-SHA256 et applique l’idempotence webhook', async () => {
    const key = 'unit-test-hmac-key';
    const event = { id: 'evt_1001', type: 'payment.succeeded', order_id: 77 };
    const raw = JSON.stringify(event);
    const sig = computeWebhookSignature(raw, key);

    assert.equal(verifyWebhookSignature(raw, sig, key), true);
    assert.equal(verifyWebhookSignature(raw, `sha256=${sig}`, key), true);
    assert.equal(verifyWebhookSignature(raw, '0'.repeat(64), key), false);

    const checkoutRes = createMockRes();
    await createShopCheckoutHandler({
      async query(sql, params) {
        if (sql.includes('FROM cosmetic_item')) {
          return {
            rows: [
              {
                item_code: 'skin_neon_ronin',
                price_cents: 499,
                currency: 'EUR',
                active: true,
              },
            ],
          };
        }
        return {
          rows: [
            {
              order_id: 77,
              player_id: params[0],
              item_code: params[1],
              amount_cents: params[2],
              currency: params[3],
              status: 'PENDING',
            },
          ],
        };
      },
    })(
      {
        user: { player_id: 5 },
        headers: {},
        body: { item_code: 'skin_neon_ronin', price_cents: 0 },
      },
      checkoutRes
    );
    assert.equal(checkoutRes.statusCode, 201);
    assert.equal(checkoutRes.body.order.amount_cents, 499);
    assert.equal(checkoutRes.body.priceVerifiedServerSide, true);

    const seenEvents = new Set();
    const db = {
      async query(sql, params) {
        if (sql.includes('SELECT event_id FROM payment_webhook_event')) {
          return seenEvents.has(params[0])
            ? { rows: [{ event_id: params[0] }] }
            : { rows: [] };
        }
        if (sql.includes('INSERT INTO payment_webhook_event')) {
          seenEvents.add(params[0]);
          return { rows: [] };
        }
        if (sql.includes('UPDATE shop_order')) {
          return {
            rows: [
              {
                order_id: 77,
                player_id: 5,
                item_code: 'skin_neon_ronin',
                status: 'PAID',
              },
            ],
          };
        }
        return { rows: [] };
      },
    };

    const bad = await processShopWebhookEvent(db, {
      rawBody: raw,
      signature: 'bad',
      secret: key,
      event,
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.statusCode, 401);

    const first = await processShopWebhookEvent(db, {
      rawBody: raw,
      signature: sig,
      secret: key,
      event,
    });
    assert.equal(first.ok, true);
    assert.equal(first.idempotentDuplicate, false);
    assert.equal(first.unlockedItem, 'skin_neon_ronin');

    const dup = await processShopWebhookEvent(db, {
      rawBody: raw,
      signature: sig,
      secret: key,
      event,
    });
    assert.equal(dup.ok, true);
    assert.equal(dup.idempotentDuplicate, true);

    const whRes = createMockRes();
    await createShopWebhookHandler(db, { secretProvider: () => key })(
      { headers: { 'x-codearena-signature': sig }, rawBody: raw, body: event },
      whRes
    );
    assert.equal(whRes.statusCode, 200);
    assert.equal(whRes.body.idempotentDuplicate, true);
  });

  it('#196 : gère les salles privées B2B, défis hebdo, suivi étudiants et mode vidéoprojecteur', async () => {
    assert.equal(
      validateWeeklyAssignment({ title: 'No loop week', week_number: 2 }).valid,
      true
    );
    assert.equal(
      validateWeeklyAssignment({ title: 'A', week_number: 2 }).valid,
      false
    );

    const summary = summarizeClassroomProgress({
      students: [
        { player_id: 1, username: 'Alice', elo_rank: 1200 },
        { player_id: 2, username: 'Bob', elo_rank: 1100 },
      ],
      assignments: [{ assignment_id: 1 }, { assignment_id: 2 }],
      submissions: [
        { player_id: 1, assignment_id: 1, status: 'PASSED' },
        { player_id: 1, assignment_id: 2, status: 'SUBMITTED' },
        { player_id: 2, assignment_id: 1, status: 'SUBMITTED' },
      ],
    });
    assert.equal(summary.students[0].username, 'Alice');
    assert.equal(summary.students[0].completionPercent, 100);
    assert.equal(summary.students[1].completionPercent, 50);

    const projector = buildProjectorTournamentView({
      classroom: { classroom_id: 10, name: 'BUT3 A' },
      standings: [{ username: 'Alice', elo_rank: 1200, email: 'secret@x.fr' }],
    });
    assert.equal(projector.projectorMode, true);
    assert.equal(projector.standings[0].email, undefined);

    const clsRes = createMockRes();
    await createClassroomHandler({
      async query(sql) {
        if (sql.includes('INSERT INTO classroom (')) {
          return {
            rows: [
              { classroom_id: 10, name: 'BUT3 A', invite_code: 'CLS-ABCDEF' },
            ],
          };
        }
        return { rows: [] };
      },
    })({ user: { player_id: 99 }, body: { name: 'BUT3 A' } }, clsRes);
    assert.equal(clsRes.statusCode, 201);

    const forbidden = createMockRes();
    await createAssignmentHandler({
      async query() {
        return { rows: [{ classroom_id: 10, teacher_id: 99 }] };
      },
    })(
      {
        user: { player_id: 1 },
        params: { id: '10' },
        body: { title: 'Défi semaine 1' },
      },
      forbidden
    );
    assert.equal(forbidden.statusCode, 403);

    const progRes = createMockRes();
    await createClassroomProgressHandler({
      async query(sql) {
        if (sql.includes('FROM classroom WHERE')) {
          return {
            rows: [{ classroom_id: 10, name: 'BUT3 A', teacher_id: 99 }],
          };
        }
        return { rows: [] };
      },
    })({ user: { player_id: 99 }, params: { id: '10' } }, progRes);
    assert.equal(progRes.statusCode, 200);

    const projRes = createMockRes();
    await createClassroomProjectorHandler({
      async query(sql) {
        if (sql.includes('FROM classroom WHERE')) {
          return {
            rows: [{ classroom_id: 10, name: 'BUT3 A', teacher_id: 99 }],
          };
        }
        return { rows: [] };
      },
    })({ user: { player_id: 1 }, params: { id: '10' } }, projRes);
    assert.equal(projRes.statusCode, 200);
    assert.equal(projRes.body.projectorMode, true);
  });
});
