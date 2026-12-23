import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ENGINE_VERSION_V2,
  MAX_LOGS_PER_TURN,
  MAX_LOG_MESSAGE_LENGTH,
  ACTION_FAILURE_REASONS,
  MatchLogger,
  Grid,
  simulateMatch,
  generateV2Map,
} from '../services/engine/index.js';
import {
  DEFAULT_MATCH_MODIFIERS,
  normalizeMatchModifiers,
  hasActiveModifiers,
  validateModifiersForMode,
  resolveMapForBo3Round,
} from '../services/matchModifiers.js';
import {
  analyzeReplayLog,
  analyzeMatchRounds,
} from '../services/gameReviewService.js';
import { createGetMatchReviewHandler } from '../routes/meta.js';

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

describe('Lot 2 v2.0 - Issue #158 : game.log() borné & codes d’échec', () => {
  it('borne les logs à 5 messages / 160 caractères avec logTruncated: true', () => {
    assert.equal(MAX_LOGS_PER_TURN, 5);
    assert.equal(MAX_LOG_MESSAGE_LENGTH, 160);
    assert.ok(ACTION_FAILURE_REASONS.includes('LINE_OF_SIGHT_BLOCKED'));
    assert.ok(ACTION_FAILURE_REASONS.includes('SPELL_ON_COOLDOWN'));
    assert.ok(ACTION_FAILURE_REASONS.includes('BOT_RUNTIME_ERROR'));

    const grid = new Grid({ width: 14, height: 10 });
    const logger = new MatchLogger({ matchId: 'log-cap' });
    logger.startMatch({
      matchId: 'log-cap',
      grid,
      bots: [{ id: 'b1', name: 'A', class: 'Guerrier' }],
      engineVersion: ENGINE_VERSION_V2,
    });
    const turn = logger.logTurn({
      botId: 'b1',
      action: { type: 'PASS' },
      result: { success: true },
      logs: ['1', '2', '3', '4', '5', '6-overflow'],
    });
    assert.equal(turn.logs.length, 5);
    assert.equal(turn.logTruncated, true);

    const sim = simulateMatch({
      bot1: { id: 'bot1', name: 'A', class: 'Guerrier' },
      bot2: { id: 'bot2', name: 'B', class: 'Tank' },
      engineVersion: ENGINE_VERSION_V2,
      maxRounds: 1,
      decisionFn1: ({ log }) => {
        log('hello', 'x'.repeat(200));
        return { type: 'PASS' };
      },
      decisionFn2: () => ({ type: 'PASS' }),
    });
    const firstTurn = sim.log.rounds[0].turns[0];
    assert.equal(firstTurn.logs.length, 1);
    assert.equal(firstTurn.logs[0].length, 160);
    assert.equal(firstTurn.logTruncated, true);
  });
});

describe('Lot 2 v2.0 - Issue #160 : Service Game Review automatisé', () => {
  it('calcule métriques, score et conseil prioritaire relié au tutoriel', () => {
    const sampleLog = {
      rounds: [
        {
          roundNumber: 1,
          environmentEvents: [],
          turns: [
            {
              step: 1,
              botId: 'bot1',
              action: { type: 'ATTACK' },
              result: { success: false, reason: 'LINE_OF_SIGHT_BLOCKED' },
              events: [],
              snapshot: [{ id: 'bot1', hp: 100, ap: 6, mp: 4, isAlive: true }],
            },
            {
              step: 2,
              botId: 'bot1',
              action: { type: 'ATTACK' },
              result: { success: false, reason: 'LINE_OF_SIGHT_BLOCKED' },
              events: [],
              snapshot: [{ id: 'bot1', hp: 100, ap: 6, mp: 4, isAlive: true }],
            },
            {
              step: 3,
              botId: 'bot1',
              action: { type: 'PASS' },
              result: { success: true },
              events: [
                {
                  type: 'TILE_EFFECT_TRIGGERED',
                  tileType: 'HAZARD',
                  botId: 'bot1',
                  damage: 10,
                },
              ],
              snapshot: [{ id: 'bot1', hp: 90, ap: 4, mp: 2, isAlive: true }],
            },
          ],
        },
      ],
    };

    const review = analyzeReplayLog(sampleLog, { botId: 'bot1' });
    assert.equal(review.metrics.losBlockedShots, 2);
    assert.equal(review.metrics.hazardHits, 1);
    assert.ok(review.metrics.wastedAp >= 4);
    assert.equal(review.primaryAdvice.code, 'LOS_BLOCKED');
    assert.equal(review.primaryAdvice.tutorialSlug, 'los-and-obstacles');
    assert.equal(review.primaryAdvice.focusRound, 1);
    assert.equal(review.primaryAdvice.focusStep, 1);
    assert.ok(review.score < 90);

    const agg = analyzeMatchRounds(
      [{ round_number: 1, replay_log: sampleLog }],
      {
        viewerSlot: 1,
      }
    );
    assert.equal(agg.rounds.length, 1);
    assert.equal(agg.primaryAdvice.code, 'LOS_BLOCKED');
  });

  it('expose GET /api/matches/:id/review avec contrôles 400/403/404/200', async () => {
    const repo = {
      async getMatchById(id) {
        if (id !== 88) return null;
        return {
          match_id: 88,
          player_1_id: 10,
          player_2_id: 20,
          engine_version: '2.0.0',
          mode: 'CASUAL',
        };
      },
      async getMatchRounds() {
        return [{ round_number: 1, replay_log: { rounds: [] } }];
      },
    };
    const handler = createGetMatchReviewHandler(null, repo);

    const res400 = createMockRes();
    await handler({ user: { player_id: 10 }, params: { id: 'bad' } }, res400);
    assert.equal(res400.statusCode, 400);

    const res404 = createMockRes();
    await handler({ user: { player_id: 10 }, params: { id: '999' } }, res404);
    assert.equal(res404.statusCode, 404);

    const res403 = createMockRes();
    await handler({ user: { player_id: 99 }, params: { id: '88' } }, res403);
    assert.equal(res403.statusCode, 403);

    const res200 = createMockRes();
    await handler({ user: { player_id: 20 }, params: { id: '88' } }, res200);
    assert.equal(res200.statusCode, 200);
    assert.equal(res200.body.viewer_slot, 2);
    assert.ok(res200.body.primary_advice.tutorialSlug);
  });
});

describe('Lot 2 v2.0 - Issue #163 : Modificateurs de partie', () => {
  it('valide les modificateurs selon le mode OFFLINE/CASUAL vs RANKED', () => {
    assert.equal(DEFAULT_MATCH_MODIFIERS.hpMultiplier, 1);
    const norm = normalizeMatchModifiers({
      hpMultiplier: 1.5,
      turbo: true,
      fastSuddenDeath: true,
      bo3MapRotation: true,
      astConstraints: { no_for: true, max_statements: 15 },
    });
    assert.equal(hasActiveModifiers(norm), true);
    assert.equal(norm.astConstraints.no_for, true);

    assert.equal(validateModifiersForMode(norm, 'CASUAL').valid, true);
    assert.equal(validateModifiersForMode(norm, 'OFFLINE').valid, true);
    assert.equal(validateModifiersForMode(norm, 'RANKED').valid, false);
    assert.equal(
      validateModifiersForMode({ bo3MapRotation: true }, 'RANKED').valid,
      true
    );
    assert.throws(
      () => normalizeMatchModifiers({ hpMultiplier: 9 }),
      /hpMultiplier/i
    );
  });

  it('applique hpMultiplier, turbo, fastSuddenDeath et rotation BO3', () => {
    const sim = simulateMatch({
      bot1: { id: 'bot1', name: 'A', class: 'Guerrier' },
      bot2: { id: 'bot2', name: 'B', class: 'Tank' },
      engineVersion: ENGINE_VERSION_V2,
      maxRounds: 2,
      modifiers: {
        hpMultiplier: 2,
        turbo: true,
        fastSuddenDeath: true,
      },
      decisionFn1: () => ({ type: 'PASS' }),
      decisionFn2: () => ({ type: 'PASS' }),
    });

    assert.equal(sim.log.metadata.modifiers.turbo, true);
    assert.equal(sim.log.metadata.suddenDeath.startRound, 10);
    assert.equal(sim.log.metadata.bots[0].maxHp, 260);
    assert.equal(sim.log.metadata.bots[0].maxAp, 8);
    assert.equal(sim.log.metadata.bots[0].maxMp, 5);

    const baseMap = generateV2Map({
      width: 14,
      height: 10,
      template: 'open_arena',
      mapSeed: 42,
    });
    const round2Map = resolveMapForBo3Round(baseMap, 2, {
      bo3MapRotation: true,
    });
    assert.notEqual(round2Map.template, baseMap.template);
    assert.equal(round2Map.width, 14);
  });
});
