/**
 * Calcul (pur, sans Canvas) de la scène à afficher pendant un replay.
 * Issue #36 : animer les entités en synchronisation avec les actions du log.
 *
 * Une transition va de la frame `index - 1` à la frame `index`, selon `progress` (0 → 1) :
 * - 1re moitié : déplacement / tir (projectile) ;
 * - 2nde moitié : impact (perte de PV, texte de dégâts, élimination).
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
      }
    } else if (event.type === 'BOT_ELIMINATED' && t >= 0.5) {
      effects.push({ type: 'elimination', botId: event.botId, t: impact });
    } else if (event.type === 'TURN_PASSED') {
      effects.push({ type: 'pass', botId: event.botId, text: 'Passe', t });
    }
  }

  return { activeBotId: frame.botId, bots, effects };
}

function botName(replay, id) {
  return replay.bots.find((b) => b.id === id)?.name ?? id;
}

/** Ligne du journal de combat décrivant une frame. */
export function describeFrame(replay, frame) {
  if (frame.index === 0) {
    const names = replay.bots.map((b) => b.name ?? b.id).join(' vs ');
    const id = replay.matchId ? ` ${replay.matchId}` : '';
    return `Début du match${id} : ${names}`;
  }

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
      ? `${name} attaque ${botName(replay, hit.targetId)} : -${hit.damage} PV (${hit.remainingHp} restants)`
      : `${name} attaque`;
    if (ko) text += ` · ${botName(replay, ko.botId)} est éliminé !`;
    return text;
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
