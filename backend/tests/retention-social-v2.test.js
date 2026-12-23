import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FREE_PINNED_REPLAY_QUOTA,
  RETENTION_TIERS,
  classifyRetentionTier,
  pinMatchReplay,
  purgeExpiredReplays,
  rebuildRoundReplayFromSeed,
} from '../services/replayRetentionService.js';
import {
  PRESENCE_STATUSES,
  TACTICAL_EMOTES,
  createEmoteService,
  resolvePlayerPresence,
} from '../services/socialPresenceService.js';
import {
  advanceBracketWinner,
  generateSingleEliminationBracket,
} from '../services/tournamentService.js';
import {
  createChallengeFriendHandler,
  createGetFeaturedMatchesHandler,
  createGetPublicProfileHandler,
} from '../routes/social.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migration010Path = path.resolve(
  __dirname,
  '../db/migrations/010_v2_retention_and_social.sql'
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

describe('Lot 6A v2.0 - Rétention & Social (#186-#192)', () => {
  it('définit la migration 010 idempotente sans router.use(authenticateToken)', () => {
    assert.equal(fs.existsSync(migration010Path), true);
    const sql = fs.readFileSync(migration010Path, 'utf8');
    assert.ok(sql.includes('pinned_match'));
    assert.ok(sql.includes('friendship'));
    assert.ok(sql.includes('friend_challenge'));
    assert.ok(sql.includes('club_member'));
    assert.ok(sql.includes('tournament_participant'));

    for (const rel of ['../routes/retention.js', '../routes/social.js']) {
      const src = fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
      assert.equal(/router\.use\(\s*authenticateToken\s*\)/.test(src), false);
    }
  });

  it('#186 & #187 : classe les paliers, exempte les favoris, limite à 5 pins et reconstruit par seed', async () => {
    const now = new Date('2026-12-23T12:00:00Z');
    assert.equal(
      classifyRetentionTier({ finishedAt: '2026-12-10T00:00:00Z', now }),
      RETENTION_TIERS.HOT
    );
    assert.equal(
      classifyRetentionTier({ finishedAt: '2026-11-01T00:00:00Z', now }),
      RETENTION_TIERS.WARM
    );
    assert.equal(
      classifyRetentionTier({ finishedAt: '2026-08-01T00:00:00Z', now }),
      RETENTION_TIERS.COLD_PURGED
    );
    assert.equal(
      classifyRetentionTier({
        finishedAt: '2026-08-01T00:00:00Z',
        now,
        isPinned: true,
      }),
      RETENTION_TIERS.PINNED
    );

    const quotaRes = await pinMatchReplay(
      {
        async query(sql) {
          if (sql.includes('FROM match')) {
            return {
              rows: [{ match_id: 99, player_1_id: 1, player_2_id: 2 }],
            };
          }
          if (sql.includes('COUNT(*)')) {
            return {
              rows: [{ total: FREE_PINNED_REPLAY_QUOTA, already_pinned: 0 }],
            };
          }
          return { rows: [] };
        },
      },
      { playerId: 1, matchId: 99 }
    );
    assert.equal(quotaRes.ok, false);
    assert.equal(quotaRes.statusCode, 409);
    assert.equal(quotaRes.code, 'PIN_QUOTA_EXCEEDED');

    const purgeSqlCalls = [];
    const purgeRes = await purgeExpiredReplays(
      {
        async query(sql, params) {
          purgeSqlCalls.push({ sql, params });
          return { rows: [{ round_id: 1, match_id: 10 }] };
        },
      },
      { retentionDays: 90, maxRecentMatchesPerPlayer: 50, dryRun: true }
    );
    assert.equal(purgeRes.purgedRounds, 1);
    assert.ok(purgeSqlCalls[0].sql.includes('NOT EXISTS'));
    assert.ok(purgeSqlCalls[0].sql.includes('pinned_match'));

    const rebuilt = await rebuildRoundReplayFromSeed({
      match: {
        match_id: 50,
        engine_version: '2.0.0',
        map_config: {
          width: 14,
          height: 10,
          mapSeed: 777,
          template: 'open_arena',
        },
      },
      round: {
        round_number: 1,
        p1_code: 'def on_tick(g): g.attack()',
        p2_code: 'def on_tick(g): g.wait()',
      },
    });
    assert.equal(rebuilt.rebuilt, true);
    assert.equal(rebuilt.mapSeed, 777);
    assert.ok(rebuilt.replayLog?.metadata);
  });

  it('#188, #189, #190 : gère présence, revanche et profil public sans fuite email/code Ranked', async () => {
    assert.equal(
      resolvePlayerPresence(1, {
        registry: { isOnline: () => true },
        isPlayerInActiveMatch: () => true,
      }),
      PRESENCE_STATUSES.IN_MATCH
    );
    assert.equal(
      resolvePlayerPresence(1, {
        registry: { isOnline: () => true },
        isPlayerInActiveMatch: () => false,
      }),
      PRESENCE_STATUSES.ONLINE
    );
    assert.equal(resolvePlayerPresence(1, {}), PRESENCE_STATUSES.OFFLINE);

    const chRes = createMockRes();
    await createChallengeFriendHandler({
      async query() {
        return {
          rows: [{ challenge_id: 1, parent_match_id: 42, mode: 'CASUAL' }],
        };
      },
    })(
      {
        user: { player_id: 1 },
        body: { opponent_id: 2, parent_match_id: 42 },
      },
      chRes
    );
    assert.equal(chRes.statusCode, 201);
    assert.equal(chRes.body.isRematch, true);

    const pubRes = createMockRes();
    await createGetPublicProfileHandler({
      async query(sql) {
        if (sql.includes('FROM "user"')) {
          return {
            rows: [{ player_id: 1, username: 'Alpha', elo_rank: 1500 }],
          };
        }
        if (sql.includes('FROM pinned_match')) {
          return {
            rows: [{ match_id: 12, mode: 'RANKED', score_p1: 2, score_p2: 1 }],
          };
        }
        return { rows: [{ wins: 10, losses: 3, matches_played: 13 }] };
      },
    })({ params: { username: 'Alpha' } }, pubRes);
    assert.equal(pubRes.statusCode, 200);
    assert.equal(pubRes.body.profile.email, undefined);
    assert.equal(pubRes.body.pinnedReplays[0].codeHidden, true);

    const featRes = createMockRes();
    await createGetFeaturedMatchesHandler({
      async query() {
        return { rows: [{ match_id: 1, mode: 'RANKED', p1_username: 'A' }] };
      },
    })({}, featRes);
    assert.equal(featRes.body.featured[0].codeHidden, true);
  });

  it('#191 : génère un bracket à élimination directe (4 joueurs) et couronne un champion', () => {
    const bracket = generateSingleEliminationBracket(
      [
        { player_id: 1, username: 'P1' },
        { player_id: 2, username: 'P2' },
        { player_id: 3, username: 'P3' },
        { player_id: 4, username: 'P4' },
      ],
      4
    );
    assert.equal(bracket.totalRounds, 2);
    const afterSemi1 = advanceBracketWinner(bracket, {
      round: 1,
      matchIndex: 0,
      winnerId: 1,
    });
    const afterSemi2 = advanceBracketWinner(afterSemi1, {
      round: 1,
      matchIndex: 1,
      winnerId: 2,
    });
    const finished = advanceBracketWinner(afterSemi2, {
      round: 2,
      matchIndex: 0,
      winnerId: 1,
    });
    assert.equal(finished.championId, 1);
  });

  it('#192 : refuse le chat texte libre, applique le cooldown et supporte mute', () => {
    let nowMs = 10_000;
    const svc = createEmoteService({ cooldownMs: 3000, now: () => nowMs });
    assert.ok(TACTICAL_EMOTES.length >= 6);

    const freeText = svc.sendEmote({
      senderId: 1,
      emoteId: 'gg',
      customText: 'bonjour',
    });
    assert.equal(freeText.ok, false);
    assert.equal(freeText.code, 'FREE_TEXT_FORBIDDEN');

    const first = svc.sendEmote({ senderId: 1, emoteId: 'gg', matchId: 5 });
    assert.equal(first.ok, true);

    const spam = svc.sendEmote({ senderId: 1, emoteId: 'glhf', matchId: 5 });
    assert.equal(spam.ok, false);
    assert.equal(spam.code, 'EMOTE_COOLDOWN');

    nowMs += 3001;
    const second = svc.sendEmote({ senderId: 1, emoteId: 'glhf', matchId: 5 });
    assert.equal(second.ok, true);

    assert.equal(svc.setMuted(2, true).muted, true);
    assert.equal(svc.isMuted(2), true);
  });
});
