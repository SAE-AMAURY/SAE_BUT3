import {
  ENGINE_VERSION_V2,
  createReferenceBotDecisionFn,
  getDefaultLoadout,
  simulateMatch,
} from './engine/index.js';
import { createDecisionFn, parseBotStrategy } from './simulationService.js';

/**
 * Boss IA de la campagne solo v2 débloquant classes et badges (Issue #174).
 */
export const CAMPAIGN_BOSSES = Object.freeze([
  Object.freeze({
    id: 'boss_tank_bastion',
    name: 'Gardien du Bastion',
    className: 'Tank',
    strategy: 'TANKY',
    difficulty: 'NORMAL',
    unlocksClass: 'Tank',
    badgeCode: 'BADGE_BOSS_TANK',
    badgeLabel: 'Briseur de Bastion',
    skillFocus: 'Gestion du bouclier, poussée et collisions',
    concepts: Object.freeze(['conditions', 'spells_cooldowns', 'ap_mp']),
    loadout: Object.freeze(['shield', 'shield_bash', 'reactive_armor']),
    mapSeed: 4001,
    template: 'central_pillars',
    maxRounds: 40,
    bossCode: [
      'def on_tick(game):',
      '    enemy = game.nearest_enemy()',
      '    if enemy is None:',
      '        return game.wait()',
      '    cds = game.get_cooldowns()',
      "    if not game.me.shieldActive and 'shield' not in cds and game.me.ap >= 2:",
      "        return game.cast('shield')",
      "    if game.distance_to(enemy) <= 1 and 'shield_bash' not in cds and game.me.ap >= 3:",
      "        return game.cast('shield_bash', enemy)",
      '    if game.distance_to(enemy) <= game.me.range and game.me.ap >= 2:',
      '        return game.attack(enemy)',
      '    if game.me.mp > 0:',
      '        return game.move_towards(enemy)',
      '    return game.wait()',
      '',
    ].join('\n'),
  }),
  Object.freeze({
    id: 'boss_sniper_hawkeye',
    name: 'Œil de Faucon',
    className: 'Sniper',
    strategy: 'KITER',
    difficulty: 'HARD',
    unlocksClass: 'Sniper',
    badgeCode: 'BADGE_BOSS_SNIPER',
    badgeLabel: 'Chasseur de Précision',
    skillFocus: 'Ligne de vue, tirs en cloche et gestion de distance',
    concepts: Object.freeze(['line_of_sight', 'manhattan', 'tactical_tiles']),
    loadout: Object.freeze(['precise_shot', 'lob_shot', 'disengage']),
    mapSeed: 4002,
    template: 'corridors',
    maxRounds: 40,
    bossCode: [
      'def on_tick(game):',
      '    enemy = game.nearest_enemy()',
      '    if enemy is None:',
      '        return game.wait()',
      '    dist = game.distance_to(enemy)',
      '    los = game.has_line_of_sight(enemy)',
      '    cds = game.get_cooldowns()',
      "    if 2 <= dist <= 5 and los and 'precise_shot' not in cds and game.me.ap >= 3:",
      "        return game.cast('precise_shot', enemy)",
      "    if 3 <= dist <= 6 and not los and 'lob_shot' not in cds and game.me.ap >= 3:",
      "        return game.cast('lob_shot', enemy)",
      '    if game.me.mp > 0:',
      '        return game.move_towards(enemy)',
      '    return game.wait()',
      '',
    ].join('\n'),
  }),
  Object.freeze({
    id: 'boss_techno_architect',
    name: 'Architecte Quantique',
    className: 'Technomancien',
    strategy: 'HYBRID',
    difficulty: 'EXPERT',
    unlocksClass: 'Technomancien',
    badgeCode: 'BADGE_BOSS_TECHNOMANCIEN',
    badgeLabel: 'Maître Architecte',
    skillFocus: 'Poison, entrave, leurres et contrôle de carte',
    concepts: Object.freeze([
      'spells_cooldowns',
      'bfs_pathfinding',
      'tactical_tiles',
    ]),
    loadout: Object.freeze(['overload', 'hamstring', 'holo_decoy']),
    mapSeed: 4003,
    template: 'diagonals',
    maxRounds: 45,
    bossCode: [
      'def on_tick(game):',
      '    enemy = game.nearest_enemy()',
      '    if enemy is None:',
      '        return game.wait()',
      '    dist = game.distance_to(enemy)',
      '    los = game.has_line_of_sight(enemy)',
      '    cds = game.get_cooldowns()',
      "    if dist <= 4 and los and 'overload' not in cds and game.me.ap >= 4:",
      "        return game.cast('overload', enemy)",
      "    if dist <= 4 and los and 'hamstring' not in cds and game.me.ap >= 2:",
      "        return game.cast('hamstring', enemy)",
      '    if game.me.mp > 0:',
      '        return game.move_towards(enemy)',
      '    return game.wait()',
      '',
    ].join('\n'),
  }),
]);

export function getCampaignBossById(bossId) {
  if (typeof bossId !== 'string' || !bossId.trim()) {
    return null;
  }
  const key = bossId.trim().toLowerCase();
  return CAMPAIGN_BOSSES.find((b) => b.id.toLowerCase() === key) || null;
}

/**
 * Exécute un combat joueur contre un Boss IA de la campagne solo v2.
 */
export async function evaluateBossChallenge({
  boss,
  code,
  playerClass = 'Guerrier',
  playerLoadout = null,
  simulationService = null,
} = {}) {
  if (!boss) {
    throw new Error('Boss introuvable.');
  }
  if (typeof code !== 'string' || !code.trim()) {
    throw new Error('Le code du script est obligatoire.');
  }

  const loadout =
    Array.isArray(playerLoadout) && playerLoadout.length >= 2
      ? playerLoadout
      : getDefaultLoadout(playerClass);

  let simResult;
  if (
    simulationService &&
    typeof simulationService.runSimulation === 'function'
  ) {
    simResult = await simulationService.runSimulation({
      engineVersion: ENGINE_VERSION_V2,
      mapSeed: boss.mapSeed,
      bot1: {
        code,
        name: 'Challenger',
        class: playerClass,
        loadout,
      },
      bot2: {
        code: boss.bossCode,
        name: boss.name,
        class: boss.className,
        loadout: [...boss.loadout],
      },
      options: {
        gridWidth: 14,
        gridHeight: 10,
        template: boss.template,
        maxRounds: boss.maxRounds,
        matchId: `boss_${boss.id}`,
      },
    });
  } else {
    simResult = simulateMatch({
      engineVersion: ENGINE_VERSION_V2,
      mapSeed: boss.mapSeed,
      matchId: `boss_${boss.id}`,
      maxRounds: boss.maxRounds,
      gridOptions: { width: 14, height: 10, template: boss.template },
      bot1: {
        id: 'bot1',
        name: 'Challenger',
        class: playerClass,
        loadout,
      },
      bot2: {
        id: 'bot2',
        name: boss.name,
        class: boss.className,
        loadout: [...boss.loadout],
      },
      decisionFn1: createDecisionFn(parseBotStrategy(code)),
      decisionFn2: createReferenceBotDecisionFn(boss.strategy),
    });
  }

  const defeated = simResult.winner?.id === 'bot1';
  const roundsPlayed = simResult.log?.result?.totalRounds ?? 0;

  return {
    bossId: boss.id,
    defeated,
    winnerId: simResult.winner?.id ?? null,
    roundsPlayed,
    finishReason:
      simResult.finishReason ?? simResult.log?.result?.reason ?? null,
    log: simResult.log,
  };
}

/**
 * Persiste une tentative/victoire contre un Boss, débloque la classe et attribue le badge.
 */
export async function recordBossVictory(
  db,
  { playerId, boss, roundsPlayed = null }
) {
  await db.query(
    `INSERT INTO player_boss_progress (
       player_id, boss_id, defeated, attempts, best_rounds, defeated_at, updated_at
     )
     VALUES ($1, $2, TRUE, 1, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
     ON CONFLICT (player_id, boss_id) DO UPDATE SET
       defeated = TRUE,
       attempts = player_boss_progress.attempts + 1,
       best_rounds = CASE
         WHEN player_boss_progress.best_rounds IS NULL THEN EXCLUDED.best_rounds
         WHEN EXCLUDED.best_rounds IS NULL THEN player_boss_progress.best_rounds
         ELSE LEAST(player_boss_progress.best_rounds, EXCLUDED.best_rounds)
       END,
       defeated_at = COALESCE(player_boss_progress.defeated_at, CURRENT_TIMESTAMP),
       updated_at = CURRENT_TIMESTAMP`,
    [playerId, boss.id, roundsPlayed]
  );

  await db.query(
    `INSERT INTO player_unlock (player_id, unlocked_class_id)
     SELECT $1, class_id FROM class WHERE name = $2
     ON CONFLICT DO NOTHING`,
    [playerId, boss.unlocksClass]
  );

  await db.query(
    `INSERT INTO player_badge (player_id, badge_code, label)
     VALUES ($1, $2, $3)
     ON CONFLICT (player_id, badge_code) DO NOTHING`,
    [playerId, boss.badgeCode, boss.badgeLabel]
  );

  return {
    unlockedClass: boss.unlocksClass,
    badge: { code: boss.badgeCode, label: boss.badgeLabel },
  };
}
