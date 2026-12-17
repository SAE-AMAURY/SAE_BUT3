/**
 * Calcul (pur, sans Canvas) de la scène à afficher pendant un replay.
 * Issue #36 : animer les entités en synchronisation avec les actions du log.
 *
 * Une transition va de la frame `index - 1` à la frame `index`, selon `progress` (0 → 1) :
 * - 1re moitié : déplacement / tir (projectile) ;
 * - 2nde moitié : impact (perte de PV, texte de dégâts, élimination).
 *
 * Mort subite et compétences (#59) : la scène expose l'arène (zone sûre
 * interpolée, cases dangereuses, obstacles avec opacité) et les effets des
 * événements d'environnement (`ZONE_*`, `OBSTACLES_CLEARED`) et de `SKILL_USED`.
 */

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const lerp = (a, b, t) => a + (b - a) * t;
const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

const FINISH_REASONS = {
  ELIMINATION: 'élimination',
  MAX_ROUNDS_REACHED: 'limite de rounds atteinte',
  DOUBLE_KO: 'double KO',
};

/**
 * Place la grille du match dans le plateau : cases carrées, grille centrée.
 * @param {{width:number,height:number}} grid - dimensions en cases (metadata.grid)
 * @param {number} width - largeur du plateau en px
 * @param {number} height - hauteur du plateau en px
 */
export function computeLayout(grid, width, height) {
  const cellSize = Math.min(width / grid.width, height / grid.height);
  return {
    cols: grid.width,
    rows: grid.height,
    cellSize,
    offsetX: (width - cellSize * grid.width) / 2,
    offsetY: (height - cellSize * grid.height) / 2,
  };
}

/** Centre en pixels d'une case (accepte des coordonnées fractionnaires). */
export function cellCenter(layout, { x, y }) {
  return {
    x: layout.offsetX + (x + 0.5) * layout.cellSize,
    y: layout.offsetY + (y + 0.5) * layout.cellSize,
  };
}

/** Cases hors de la zone sûre (vide si pas de zone ou zone = grille entière). */
export function dangerCells(grid, safeZone) {
  if (!safeZone) return [];
  const cells = [];
  for (let y = 0; y < grid.height; y += 1) {
    for (let x = 0; x < grid.width; x += 1) {
      const safe =
        x >= safeZone.minX &&
        x <= safeZone.maxX &&
        y >= safeZone.minY &&
        y <= safeZone.maxY;
      if (!safe) cells.push({ x, y });
    }
  }
  return cells;
}

const DEFAULT_ARENA = {
  suddenDeathActive: false,
  obstaclesActive: true,
  safeZone: null,
  obstacles: null,
};

const lerpZone = (a, b, t) =>
  a && b
    ? {
        minX: lerp(a.minX, b.minX, t),
        maxX: lerp(a.maxX, b.maxX, t),
        minY: lerp(a.minY, b.minY, t),
        maxY: lerp(a.maxY, b.maxY, t),
      }
    : (b ?? a ?? null);

/** Arène de la scène : la zone se resserre et les obstacles s'effacent pendant la transition. */
function buildArena(replay, previous, frame, t) {
  const before = previous.arena ?? DEFAULT_ARENA;
  const current = frame.arena ?? DEFAULT_ARENA;
  const currentObstacles = current.obstacles ?? replay.grid.obstacles ?? [];
  const beforeObstacles = before.obstacles ?? replay.grid.obstacles ?? [];
  const stays = (o) => currentObstacles.some((c) => c.x === o.x && c.y === o.y);

  const obstacles =
    t >= 1
      ? currentObstacles.map((o) => ({ x: o.x, y: o.y, alpha: 1 }))
      : beforeObstacles.map((o) => ({
          x: o.x,
          y: o.y,
          alpha: stays(o) ? 1 : 1 - t,
        }));

  const zone = current.suddenDeathActive
    ? lerpZone(before.safeZone, current.safeZone, easeInOut(t))
    : current.safeZone;
  const cells = current.suddenDeathActive
    ? dangerCells(replay.grid, current.safeZone)
    : [];
  const wasDangerous = before.suddenDeathActive
    ? dangerCells(replay.grid, before.safeZone).length
    : 0;

  return {
    suddenDeathActive: current.suddenDeathActive,
    safeZone: zone,
    dangerCells: cells,
    // Le voile apparaît en fondu quand la zone vient de se resserrer.
    dangerOpacity: cells.length > wasDangerous ? clamp01(t * 2) : 1,
    obstacles: obstacles.filter((o) => o.alpha > 0),
  };
}

function skillEffects(event, frame, previous, t, impact) {
  const effects = [];
  if (event.skill === 'shield') {
    effects.push({ type: 'shield', botId: event.botId, t });
  } else if (event.skill === 'snipe') {
    if (t < 0.5) {
      effects.push({
        type: 'snipe',
        attackerId: event.botId,
        targetId: event.targetId,
        t: t * 2,
      });
    }
  } else if (event.skill === 'charge') {
    const moved = frame.events.find(
      (e) => e.type === 'BOT_MOVED' && e.botId === event.botId
    );
    const before = previous.bots.find((b) => b.id === event.botId);
    const after = frame.bots.find((b) => b.id === event.botId);
    effects.push({
      type: 'charge',
      botId: event.botId,
      from: moved?.from ?? before?.position ?? null,
      to: moved?.to ?? after?.position ?? null,
      t,
    });
  }
  if (event.skill !== 'shield' && event.targetId && t >= 0.5) {
    if (event.damage > 0) {
      effects.push({
        type: 'damage',
        botId: event.targetId,
        text: `-${event.damage}`,
        t: impact,
      });
    }
  }
  return effects;
}

function shieldBlockEffect(event, impact) {
  return event.shieldAbsorbed > 0
    ? {
        type: 'shieldBlock',
        botId: event.targetId,
        text: `🛡 ${event.shieldAbsorbed}`,
        t: impact,
      }
    : null;
}

/**
 * État visuel interpolé entre la frame précédente et la frame `index`.
 * @returns {{ activeBotId: string|null, bots: Array<Object>, effects: Array<Object> }}
 */
export function buildScene(replay, index, progress) {
  const frame = replay.frames[index];
  const previous = index > 0 ? replay.frames[index - 1] : frame;
  const t = clamp01(progress);
  const move = easeInOut(t);
  const impact = clamp01((t - 0.5) * 2);

  const bots = frame.bots.map((current) => {
    const before = previous.bots.find((b) => b.id === current.id) ?? current;
    const meta = replay.bots.find((b) => b.id === current.id) ?? {};
    const from = before.position ?? current.position ?? { x: 0, y: 0 };
    const to = current.position ?? from;
    const justEliminated = before.isAlive && !current.isAlive;

    let alpha = 1;
    if (justEliminated) alpha = 1 - 0.7 * impact;
    else if (!current.isAlive) alpha = 0.3;

    return {
      id: current.id,
      name: meta.name ?? current.id,
      class: meta.class ?? null,
      slot: replay.bots.indexOf(meta),
      x: lerp(from.x, to.x, move),
      y: lerp(from.y, to.y, move),
      direction: t > 0 ? current.direction : before.direction,
      hp: lerp(before.hp ?? 0, current.hp ?? 0, impact),
      maxHp: current.maxHp,
      ap: t < 0.5 ? before.ap : current.ap,
      maxAp: current.maxAp,
      isAlive: current.isAlive || impact < 1,
      alpha,
      isActive: current.id === frame.botId,
      // Le bouclier apparaît ou tombe au moment de l'impact.
      shieldActive: Boolean(
        t < 0.5 ? before.shieldActive : current.shieldActive
      ),
    };
  });

  const effects = [];
  if (frame.botId && !frame.success) {
    effects.push({
      type: 'failure',
      botId: frame.botId,
      text: `Refusé : ${frame.result?.reason ?? 'action invalide'}`,
      t,
    });
  }

  for (const event of frame.events) {
    if (event.type === 'ATTACK_RESOLVED') {
      if (t < 0.5) {
        effects.push({
          type: 'projectile',
          attackerId: event.attackerId,
          targetId: event.targetId,
          t: t * 2,
        });
      } else {
        effects.push({
          type: 'damage',
          botId: event.targetId,
          text: `-${event.damage}`,
          t: impact,
        });
        const block = shieldBlockEffect(event, impact);
        if (block) effects.push(block);
      }
    } else if (event.type === 'SKILL_USED') {
      effects.push(...skillEffects(event, frame, previous, t, impact));
      if (t >= 0.5 && event.targetId) {
        const block = shieldBlockEffect(event, impact);
        if (block) effects.push(block);
      }
    } else if (event.type === 'SUDDEN_DEATH_ACTIVATED') {
      effects.push({ type: 'banner', text: 'MORT SUBITE', t });
    } else if (event.type === 'ZONE_DAMAGE' && t >= 0.5) {
      effects.push({
        type: 'zoneDamage',
        botId: event.botId,
        text: `-${event.damage}`,
        t: impact,
      });
    } else if (event.type === 'BOT_ELIMINATED' && t >= 0.5) {
      effects.push({ type: 'elimination', botId: event.botId, t: impact });
    } else if (event.type === 'TURN_PASSED') {
      effects.push({ type: 'pass', botId: event.botId, text: 'Passe', t });
    }
  }

  return {
    activeBotId: frame.botId,
    bots,
    effects,
    arena: buildArena(replay, previous, frame, t),
  };
}

function botName(replay, id) {
  return replay.bots.find((b) => b.id === id)?.name ?? id;
}

const shieldNote = (event) =>
  event?.shieldAbsorbed > 0
    ? ` (${event.shieldAbsorbed} absorbés par le bouclier)`
    : '';

const zoneLabel = ({ minX, maxX, minY, maxY }) =>
  `zone sûre réduite à x ${minX}–${maxX}, y ${minY}–${maxY}`;

/** Alerte du journal pour une étape d'environnement (mort subite). */
function describeEnvironment(replay, frame) {
  const parts = [];
  for (const event of frame.events) {
    switch (event.type) {
      case 'SUDDEN_DEATH_ACTIVATED':
        parts.push('Mort subite activée');
        break;
      case 'OBSTACLES_CLEARED':
        parts.push(
          event.removedCount > 1
            ? `${event.removedCount} obstacles détruits`
            : `${event.removedCount} obstacle détruit`
        );
        break;
      case 'OBSTACLE_REMOVED':
        parts.push(`obstacle (${event.x}, ${event.y}) détruit`);
        break;
      case 'ZONE_SHRUNK':
        parts.push(zoneLabel(event.safeZone));
        break;
      case 'ZONE_DAMAGE':
        parts.push(
          `${botName(replay, event.botId)} -${event.damage} PV hors zone`
        );
        break;
      case 'BOT_ELIMINATED':
        parts.push(`${botName(replay, event.botId)} est éliminé par la zone !`);
        break;
      default:
        break;
    }
  }
  return `⚠ ${parts.join(' · ') || 'Mort subite'}`;
}

function describeSkill(replay, frame, name) {
  const skill = frame.events.find((e) => e.type === 'SKILL_USED');
  const ko = frame.events.find((e) => e.type === 'BOT_ELIMINATED');
  const type = frame.action?.type;
  let text;

  if (type === 'SHIELD') {
    text = `${name} active son bouclier`;
  } else if (type === 'SNIPE') {
    text = skill?.targetId
      ? `${name} tire à longue portée sur ${botName(replay, skill.targetId)} : -${skill.damage} PV${shieldNote(skill)}`
      : `${name} tire à longue portée`;
  } else {
    const steps = frame.result?.stepsMoved ?? 0;
    text = `${name} charge de ${steps} case${steps > 1 ? 's' : ''}`;
    if (skill?.targetId) {
      text += ` et frappe ${botName(replay, skill.targetId)} : -${skill.damage} PV${shieldNote(skill)}`;
    }
  }
  if (ko) text += ` · ${botName(replay, ko.botId)} est éliminé !`;
  return text;
}

/** Ligne du journal de combat décrivant une frame. */
export function describeFrame(replay, frame) {
  if (frame.index === 0) {
    const names = replay.bots.map((b) => b.name ?? b.id).join(' vs ');
    const id = replay.matchId ? ` ${replay.matchId}` : '';
    return `Début du match${id} : ${names}`;
  }

  if (frame.kind === 'environment') return describeEnvironment(replay, frame);

  const name = botName(replay, frame.botId);
  const type = frame.action?.type ?? 'ACTION';

  if (!frame.success) {
    return `${name} : ${type} refusé (${frame.result?.reason ?? 'inconnu'})`;
  }

  if (type === 'MOVE') {
    const pos = frame.bots.find((b) => b.id === frame.botId)?.position;
    return pos
      ? `${name} se déplace en (${pos.x}, ${pos.y})`
      : `${name} se déplace`;
  }

  if (type === 'ATTACK') {
    const hit = frame.events.find((e) => e.type === 'ATTACK_RESOLVED');
    const ko = frame.events.find((e) => e.type === 'BOT_ELIMINATED');
    let text = hit
      ? `${name} attaque ${botName(replay, hit.targetId)} : -${hit.damage} PV (${hit.remainingHp} restants)${shieldNote(hit)}`
      : `${name} attaque`;
    if (ko) text += ` · ${botName(replay, ko.botId)} est éliminé !`;
    return text;
  }

  if (['SHIELD', 'SNIPE', 'CHARGE'].includes(type)) {
    return describeSkill(replay, frame, name);
  }

  if (type === 'PASS') return `${name} passe son tour`;
  return `${name} : ${type}`;
}

/** Phrase de fin de match, ou null si le log n'a pas de résultat. */
export function describeResult(replay) {
  const { result } = replay;
  if (!result) return null;
  const reason = FINISH_REASONS[result.reason] ?? result.reason;
  return result.winnerId
    ? `Victoire de ${botName(replay, result.winnerId)} (${reason})`
    : `Match nul (${reason})`;
}
