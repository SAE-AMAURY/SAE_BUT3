import { ARCHETYPES_V2, getDefaultLoadout, getSpellById } from './spells.js';
import { V2_MAP_LIMITS, V2_MAP_TEMPLATES } from './mapGenerator.js';
import { hasLineOfSight } from './lineOfSight.js';

/**
 * Simulateur d'équilibrage automatisé v2.0 (Issue #153).
 * Exécute des matchs Bot vs Bot entre les 4 archétypes avec des bots de référence.
 */

export const REFERENCE_BOT_STRATEGIES = Object.freeze([
  'AGGRO',
  'KITER',
  'TANKY',
  'HYBRID',
]);

export const DEFAULT_BALANCE_STRATEGIES = Object.freeze({
  Guerrier: 'AGGRO',
  Tank: 'TANKY',
  Sniper: 'KITER',
  Technomancien: 'HYBRID',
});

const MOVE_DIRS = Object.freeze([
  { direction: 'UP', dx: 0, dy: -1 },
  { direction: 'DOWN', dx: 0, dy: 1 },
  { direction: 'LEFT', dx: -1, dy: 0 },
  { direction: 'RIGHT', dx: 1, dy: 0 },
]);

function manhattan(a, b) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function buildObstacleSet(grid) {
  const obs = new Set();
  for (const o of grid?.obstacles || []) {
    obs.add(`${o.x},${o.y}`);
  }
  for (const e of grid?.boardEntities || []) {
    if (e.type === 'DECOY') {
      obs.add(`${e.x},${e.y}`);
    }
  }
  return obs;
}

function buildHazardSet(grid) {
  const haz = new Set();
  for (const t of grid?.tacticalTiles || []) {
    if (t.type === 'HAZARD') {
      haz.add(`${t.x},${t.y}`);
    }
  }
  return haz;
}

function isOnHighGround(pos, grid) {
  return (grid?.tacticalTiles || []).some(
    (t) => t.type === 'HIGH_GROUND' && t.x === pos.x && t.y === pos.y
  );
}

function canSee(posA, posB, grid, obsSet) {
  return hasLineOfSight(posA, posB, {
    width: grid.width,
    height: grid.height,
    isObstacle: (x, y) => obsSet.has(`${x},${y}`),
  });
}

function isFreeCell(x, y, grid, obsSet, enemyPos) {
  if (x < 0 || x >= grid.width || y < 0 || y >= grid.height) {
    return false;
  }
  if (obsSet.has(`${x},${y}`)) {
    return false;
  }
  if (enemyPos && enemyPos.x === x && enemyPos.y === y) {
    return false;
  }
  return true;
}

function isOutsideSafeZone(pos, safeZone) {
  if (!safeZone) return false;
  return (
    pos.x < safeZone.minX ||
    pos.x > safeZone.maxX ||
    pos.y < safeZone.minY ||
    pos.y > safeZone.maxY
  );
}

function pickMoveTowards(selfPos, targetPos, grid, obsSet, enemyPos, hazSet) {
  let bestDir = null;
  let bestScore = Infinity;

  for (const dir of MOVE_DIRS) {
    const nx = selfPos.x + dir.dx;
    const ny = selfPos.y + dir.dy;
    if (!isFreeCell(nx, ny, grid, obsSet, enemyPos)) {
      continue;
    }
    const dist = manhattan({ x: nx, y: ny }, targetPos);
    const hazPenalty = hazSet.has(`${nx},${ny}`) ? 3 : 0;
    const score = dist + hazPenalty;
    if (score < bestScore) {
      bestScore = score;
      bestDir = dir.direction;
    }
  }
  return bestDir;
}

function pickMoveAway(selfPos, threatPos, grid, obsSet, enemyPos, hazSet) {
  let bestDir = null;
  let bestScore = -Infinity;

  for (const dir of MOVE_DIRS) {
    const nx = selfPos.x + dir.dx;
    const ny = selfPos.y + dir.dy;
    if (!isFreeCell(nx, ny, grid, obsSet, enemyPos)) {
      continue;
    }
    const dist = manhattan({ x: nx, y: ny }, threatPos);
    const hazPenalty = hazSet.has(`${nx},${ny}`) ? 4 : 0;
    const score = dist - hazPenalty;
    if (score > bestScore) {
      bestScore = score;
      bestDir = dir.direction;
    }
  }
  return bestDir;
}

function canCastSpell(self, spellId) {
  const spell = getSpellById(spellId);
  if (!spell) return null;
  if (Array.isArray(self.loadout) && !self.loadout.includes(spell.id)) {
    return null;
  }
  if ((self.cooldowns?.[spell.id] || 0) > 0) {
    return null;
  }
  if (self.ap < spell.apCost || (self.mp ?? 0) < spell.mpCost) {
    return null;
  }
  return spell;
}

function hasStatus(bot, statusType) {
  return (bot?.statuses || []).some((s) => s.type === statusType);
}

/**
 * Construit une fonction de décision v2 déterministe pour un profil de référence.
 */
export function createReferenceBotDecisionFn(strategy = 'HYBRID') {
  const normalized = String(strategy || 'HYBRID').toUpperCase();

  return ({ self, opponent, grid, safeZone, activeDrops = [] }) => {
    if (!opponent || !opponent.isAlive || !self?.position) {
      return { type: 'PASS' };
    }

    const obsSet = buildObstacleSet(grid);
    const hazSet = buildHazardSet(grid);
    const dist = manhattan(self.position, opponent.position);
    const los = canSee(self.position, opponent.position, grid, obsSet);
    const highGroundBonus = isOnHighGround(self.position, grid) ? 1 : 0;
    const effAttackRange =
      self.range > 1 ? self.range + highGroundBonus : self.range;
    const mp = self.mp ?? 0;

    // 1. Revenir dans la zone sûre si hors safe zone
    if (mp > 0 && isOutsideSafeZone(self.position, safeZone)) {
      const center = {
        x: Math.floor((safeZone.minX + safeZone.maxX) / 2),
        y: Math.floor((safeZone.minY + safeZone.maxY) / 2),
      };
      const dir = pickMoveTowards(
        self.position,
        center,
        grid,
        obsSet,
        opponent.position,
        hazSet
      );
      if (dir) return { type: 'MOVE', direction: dir };
    }

    // 2. Sorts défensifs / buffs selon profil
    if (normalized === 'TANKY' || normalized === 'HYBRID') {
      if (!hasStatus(self, 'SHIELD') && canCastSpell(self, 'shield')) {
        return { type: 'CAST', spellId: 'shield' };
      }
      if (
        self.hp < self.maxHp * 0.7 &&
        !hasStatus(self, 'ANCHORED') &&
        canCastSpell(self, 'anchor')
      ) {
        return { type: 'CAST', spellId: 'anchor' };
      }
      if (
        dist <= 2 &&
        !hasStatus(self, 'THORNS') &&
        canCastSpell(self, 'reactive_armor')
      ) {
        return { type: 'CAST', spellId: 'reactive_armor' };
      }
    }

    if (normalized === 'AGGRO' && canCastSpell(self, 'rage') && dist <= 4) {
      return { type: 'CAST', spellId: 'rage' };
    }

    // 3. Sorts offensifs à distance / contrôle
    const sameLine =
      self.position.x === opponent.position.x ||
      self.position.y === opponent.position.y;

    const snipe = canCastSpell(self, 'piercing_snipe');
    if (
      snipe &&
      sameLine &&
      los &&
      dist >= snipe.minRange &&
      dist <= snipe.maxRange + highGroundBonus
    ) {
      return { type: 'CAST', spellId: snipe.id, targetId: opponent.id };
    }

    const precise = canCastSpell(self, 'precise_shot');
    if (
      precise &&
      los &&
      dist >= precise.minRange &&
      dist <= precise.maxRange + highGroundBonus
    ) {
      return { type: 'CAST', spellId: precise.id, targetId: opponent.id };
    }

    const lob = canCastSpell(self, 'lob_shot');
    if (
      lob &&
      !los &&
      dist >= lob.minRange &&
      dist <= lob.maxRange + highGroundBonus
    ) {
      return { type: 'CAST', spellId: lob.id, targetId: opponent.id };
    }

    const overload = canCastSpell(self, 'overload');
    if (
      overload &&
      los &&
      dist <= overload.maxRange + highGroundBonus &&
      !hasStatus(opponent, 'POISON')
    ) {
      return { type: 'CAST', spellId: overload.id, targetId: opponent.id };
    }

    const hamstring = canCastSpell(self, 'hamstring');
    if (hamstring && los && dist <= hamstring.maxRange + highGroundBonus) {
      return { type: 'CAST', spellId: hamstring.id, targetId: opponent.id };
    }

    const grapple = canCastSpell(self, 'grapple');
    if (
      grapple &&
      sameLine &&
      los &&
      dist >= grapple.minRange &&
      dist <= grapple.maxRange + highGroundBonus
    ) {
      return { type: 'CAST', spellId: grapple.id, targetId: opponent.id };
    }

    const bash = canCastSpell(self, 'shield_bash');
    if (bash && dist === 1 && los) {
      return { type: 'CAST', spellId: bash.id, targetId: opponent.id };
    }

    const whirl = canCastSpell(self, 'whirlwind');
    if (whirl && dist <= 1) {
      return { type: 'CAST', spellId: whirl.id };
    }

    const brutal = canCastSpell(self, 'brutal_strike');
    if (brutal && dist === 1 && los) {
      return { type: 'CAST', spellId: brutal.id, targetId: opponent.id };
    }

    const arc = canCastSpell(self, 'arc_discharge');
    if (arc && los && dist <= arc.maxRange + highGroundBonus) {
      return { type: 'CAST', spellId: arc.id, targetId: opponent.id };
    }

    // 4. Charge / mobilité
    const charge = canCastSpell(self, 'charge');
    if (charge && sameLine && dist >= 2 && dist <= 4) {
      let dir = 'RIGHT';
      if (opponent.position.x < self.position.x) dir = 'LEFT';
      else if (opponent.position.y > self.position.y) dir = 'DOWN';
      else if (opponent.position.y < self.position.y) dir = 'UP';
      return { type: 'CAST', spellId: charge.id, direction: dir };
    }

    // 5. Attaque de base
    if (dist <= effAttackRange && los && self.ap >= 2) {
      return { type: 'ATTACK', targetId: opponent.id };
    }

    // 6. Déplacement selon profil (KITER recule, sinon approche / ramasse drop)
    if (mp > 0) {
      if (normalized === 'KITER' && dist <= 2) {
        const flee = pickMoveAway(
          self.position,
          opponent.position,
          grid,
          obsSet,
          opponent.position,
          hazSet
        );
        if (flee) return { type: 'MOVE', direction: flee };
      }

      if (activeDrops.length > 0) {
        const closest = activeDrops[0];
        if (manhattan(self.position, closest) <= 2) {
          const dropDir = pickMoveTowards(
            self.position,
            closest,
            grid,
            obsSet,
            opponent.position,
            hazSet
          );
          if (dropDir) return { type: 'MOVE', direction: dropDir };
        }
      }

      if (dist > effAttackRange || !los) {
        const approach = pickMoveTowards(
          self.position,
          opponent.position,
          grid,
          obsSet,
          opponent.position,
          hazSet
        );
        if (approach) return { type: 'MOVE', direction: approach };
      }

      if (hazSet.has(`${self.position.x},${self.position.y}`)) {
        const escape = pickMoveAway(
          self.position,
          opponent.position,
          grid,
          obsSet,
          opponent.position,
          hazSet
        );
        if (escape) return { type: 'MOVE', direction: escape };
      }
    }

    return { type: 'PASS' };
  };
}

/**
 * Exécute une campagne d'équilibrage automatisée (défaut 500 matchs Bot vs Bot).
 */
export function runBalanceSimulation({
  simulateMatchFn,
  matchesCount = 500,
  classes = Object.keys(ARCHETYPES_V2),
  templates = Object.keys(V2_MAP_TEMPLATES),
  baseSeed = 1000,
  maxRounds = 50,
  strategiesByClass = DEFAULT_BALANCE_STRATEGIES,
} = {}) {
  if (typeof simulateMatchFn !== 'function') {
    throw new Error('simulateMatchFn est requis pour runBalanceSimulation.');
  }

  const pairs = [];
  for (let i = 0; i < classes.length; i += 1) {
    for (let j = i + 1; j < classes.length; j += 1) {
      pairs.push([classes[i], classes[j]]);
    }
  }

  const byClass = {};
  const matchupMatrix = {};
  for (const cls of classes) {
    byClass[cls] = {
      matches: 0,
      wins: 0,
      losses: 0,
      draws: 0,
      winRate: 0,
      avgRounds: 0,
      _totalRounds: 0,
    };
    matchupMatrix[cls] = {};
    for (const opp of classes) {
      if (cls !== opp) {
        matchupMatrix[cls][opp] = { wins: 0, losses: 0, draws: 0, matches: 0 };
      }
    }
  }

  const byTemplate = {};
  for (const tpl of templates) {
    byTemplate[tpl] = { matches: 0, totalRounds: 0, draws: 0, avgRounds: 0 };
  }

  for (let m = 0; m < matchesCount; m += 1) {
    const pair = pairs[m % pairs.length];
    const swap = Math.floor(m / pairs.length) % 2 === 1;
    const class1 = swap ? pair[1] : pair[0];
    const class2 = swap ? pair[0] : pair[1];
    const template = templates[m % templates.length];
    const seed = baseSeed + m;

    const bot1 = {
      id: 'bot1',
      name: `${class1}_1`,
      class: class1,
      loadout: getDefaultLoadout(class1),
    };
    const bot2 = {
      id: 'bot2',
      name: `${class2}_2`,
      class: class2,
      loadout: getDefaultLoadout(class2),
    };

    const strat1 = strategiesByClass[class1] ?? 'HYBRID';
    const strat2 = strategiesByClass[class2] ?? 'HYBRID';

    const result = simulateMatchFn({
      bot1,
      bot2,
      engineVersion: '2.0.0',
      mapSeed: seed,
      maxRounds,
      gridOptions: {
        width: V2_MAP_LIMITS.defaultWidth,
        height: V2_MAP_LIMITS.defaultHeight,
        template,
      },
      decisionFn1: createReferenceBotDecisionFn(strat1),
      decisionFn2: createReferenceBotDecisionFn(strat2),
    });

    const roundsPlayed = result.log?.result?.totalRounds ?? 0;
    const winnerId = result.winner?.id ?? null;

    byClass[class1].matches += 1;
    byClass[class2].matches += 1;
    byClass[class1]._totalRounds += roundsPlayed;
    byClass[class2]._totalRounds += roundsPlayed;
    matchupMatrix[class1][class2].matches += 1;
    matchupMatrix[class2][class1].matches += 1;

    byTemplate[template].matches += 1;
    byTemplate[template].totalRounds += roundsPlayed;

    if (winnerId === 'bot1') {
      byClass[class1].wins += 1;
      byClass[class2].losses += 1;
      matchupMatrix[class1][class2].wins += 1;
      matchupMatrix[class2][class1].losses += 1;
    } else if (winnerId === 'bot2') {
      byClass[class2].wins += 1;
      byClass[class1].losses += 1;
      matchupMatrix[class2][class1].wins += 1;
      matchupMatrix[class1][class2].losses += 1;
    } else {
      byClass[class1].draws += 1;
      byClass[class2].draws += 1;
      matchupMatrix[class1][class2].draws += 1;
      matchupMatrix[class2][class1].draws += 1;
      byTemplate[template].draws += 1;
    }
  }

  const warnings = [];
  for (const cls of classes) {
    const stat = byClass[cls];
    stat.winRate =
      stat.matches > 0
        ? Number(((stat.wins / stat.matches) * 100).toFixed(1))
        : 0;
    stat.avgRounds =
      stat.matches > 0
        ? Number((stat._totalRounds / stat.matches).toFixed(1))
        : 0;
    delete stat._totalRounds;

    if (stat.matches >= 10 && (stat.winRate < 35 || stat.winRate > 65)) {
      warnings.push(
        `Alerte équilibrage : ${cls} affiche un winrate de ${stat.winRate}%.`
      );
    }
  }

  for (const tpl of templates) {
    const stat = byTemplate[tpl];
    stat.avgRounds =
      stat.matches > 0
        ? Number((stat.totalRounds / stat.matches).toFixed(1))
        : 0;
  }

  return {
    totalMatches: matchesCount,
    baseSeed,
    byClass,
    matchupMatrix,
    byTemplate,
    warnings,
  };
}

/**
 * Formate un rapport d'équilibrage en Markdown lisible.
 */
export function formatBalanceReport(report) {
  const lines = [
    `# Rapport d'équilibrage v2.0 (${report.totalMatches} matchs, seed ${report.baseSeed})`,
    '',
    '| Classe | Matchs | V | D | N | Winrate | Rounds moy. |',
    '|---|---:|---:|---:|---:|---:|---:|',
  ];

  for (const [cls, s] of Object.entries(report.byClass)) {
    lines.push(
      `| ${cls} | ${s.matches} | ${s.wins} | ${s.losses} | ${s.draws} | ${s.winRate}% | ${s.avgRounds} |`
    );
  }

  if (report.warnings.length > 0) {
    lines.push('', '## Alertes');
    for (const w of report.warnings) {
      lines.push(`- ${w}`);
    }
  }

  return lines.join('\n');
}
