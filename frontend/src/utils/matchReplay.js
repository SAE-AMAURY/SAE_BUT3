/**
 * Parseur côté client des logs JSON de combat produits par le MatchLogger
 * (backend/services/engine/MatchLogger.js).
 * Issue #35 : séquencer tour par tour les actions d'un match pour le replay.
 *
 * Vocabulaire :
 * - frame : état de l'arène après UNE action (step). La frame 0 est l'état initial.
 * - tour  : suite d'actions consécutives d'un même bot dans un même round
 *           (un bot enchaîne plusieurs actions tant qu'il lui reste des PA).
 */

function fail(message) {
  throw new Error(`Log de combat invalide : ${message}`);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function readInput(input) {
  if (typeof input === 'string') {
    try {
      return JSON.parse(input);
    } catch {
      throw new Error('JSON de combat invalide : le texte ne peut être parsé.');
    }
  }
  return clone(input);
}

function validate(log) {
  if (!isObject(log)) fail('la racine doit être un objet.');
  if (!isObject(log.metadata)) fail('champ "metadata" manquant.');
  if (!Array.isArray(log.metadata.bots) || log.metadata.bots.length === 0) {
    fail('"metadata.bots" doit lister au moins un bot.');
  }
  if (!Array.isArray(log.rounds)) fail('champ "rounds" manquant.');

  const width = log.metadata.grid?.width ?? 10;
  const height = log.metadata.grid?.height ?? 10;
  for (const obstacle of log.metadata.grid?.obstacles ?? []) {
    const { x, y } = obstacle ?? {};
    const valid =
      Number.isInteger(x) &&
      Number.isInteger(y) &&
      x >= 0 &&
      y >= 0 &&
      x < width &&
      y < height;
    if (!valid) {
      fail(
        `obstacle invalide ${JSON.stringify(obstacle)} (grille ${width} x ${height}).`
      );
    }
  }

  const botIds = new Set(log.metadata.bots.map((b) => b.id));
  for (const round of log.rounds) {
    if (!isObject(round) || !Number.isFinite(round.roundNumber)) {
      fail('chaque round doit avoir un "roundNumber" numérique.');
    }
    if (!Array.isArray(round.turns)) {
      fail(`le round ${round.roundNumber} n'a pas de "turns".`);
    }
    for (const turn of round.turns) {
      if (!isObject(turn) || !Number.isFinite(turn.step)) {
        fail(`une action du round ${round.roundNumber} n'a pas de "step".`);
      }
      if (!botIds.has(turn.botId)) {
        fail(`l'action ${turn.step} référence un bot inconnu "${turn.botId}".`);
      }
    }
  }
}

function initialBotStates(botsMeta) {
  return botsMeta.map((b) => ({
    id: b.id,
    hp: b.maxHp ?? null,
    maxHp: b.maxHp ?? null,
    ap: b.maxAp ?? null,
    maxAp: b.maxAp ?? null,
    position: b.initialPosition ? { ...b.initialPosition } : null,
    direction: b.initialDirection || 'EAST',
    isAlive: true,
  }));
}

/** Applique le snapshot d'une action sur l'état précédent (bots absents conservés). */
function applySnapshot(previousBots, snapshot = []) {
  return previousBots.map((prev) => {
    const snap = snapshot.find((s) => s.id === prev.id);
    if (!snap) return clone(prev);
    return {
      ...clone(prev),
      hp: snap.hp ?? prev.hp,
      ap: snap.ap ?? prev.ap,
      position: snap.position ? { ...snap.position } : clone(prev.position),
      direction: snap.direction ?? prev.direction,
      isAlive: snap.isAlive ?? prev.isAlive,
    };
  });
}

/**
 * Lit un log JSON de match (chaîne ou objet) et le transforme en replay séquencé.
 *
 * @param {string|Object} input - Contenu produit par MatchLogger.toJSON()/toString()
 * @returns {{
 *   matchId: string, date: string|null, maxRounds: number|null,
 *   grid: { width: number, height: number, obstacles: Array<{x:number,y:number}> },
 *   bots: Array<Object>,
 *   frames: Array<{ index, step, round, turn, botId, action, result, success, events, bots }>,
 *   turns: Array<{ index, round, botId, firstFrame, lastFrame }>,
 *   result: Object|null
 * }}
 * @throws {Error} si le JSON est illisible ou ne respecte pas le format MatchLogger
 */
export function parseMatchLog(input) {
  const log = readInput(input);
  validate(log);

  const { metadata } = log;
  const actions = [...log.rounds]
    .sort((a, b) => a.roundNumber - b.roundNumber)
    .flatMap((round) =>
      [...round.turns]
        .sort((a, b) => a.step - b.step)
        .map((turn) => ({ round: round.roundNumber, ...turn }))
    );

  const frames = [
    {
      index: 0,
      step: 0,
      round: 0,
      turn: -1,
      botId: null,
      action: null,
      result: null,
      success: true,
      events: [],
      bots: initialBotStates(metadata.bots),
    },
  ];
  const turns = [];

  for (const entry of actions) {
    const index = frames.length;
    const lastTurn = turns.at(-1);
    if (
      !lastTurn ||
      lastTurn.botId !== entry.botId ||
      lastTurn.round !== entry.round
    ) {
      turns.push({
        index: turns.length,
        round: entry.round,
        botId: entry.botId,
        firstFrame: index,
        lastFrame: index,
      });
    } else {
      lastTurn.lastFrame = index;
    }

    frames.push({
      index,
      step: entry.step,
      round: entry.round,
      turn: turns.length - 1,
      botId: entry.botId,
      action: entry.action ?? {},
      result: entry.result ?? {},
      success: entry.result?.success === true,
      events: entry.events ?? [],
      bots: applySnapshot(frames[index - 1].bots, entry.snapshot),
    });
  }

  return {
    matchId: metadata.matchId ?? null,
    date: metadata.date ?? null,
    maxRounds: metadata.maxRounds ?? null,
    grid: {
      width: metadata.grid?.width ?? 10,
      height: metadata.grid?.height ?? 10,
      obstacles: metadata.grid?.obstacles ?? [],
    },
    bots: metadata.bots,
    frames,
    turns,
    result: log.result ?? null,
  };
}

/**
 * Curseur de lecture d'un replay : navigation action par action ou tour par tour.
 * Chaque méthode de déplacement renvoie la nouvelle frame, ou null si impossible.
 *
 * @param {ReturnType<typeof parseMatchLog>} replay
 */
export function createReplaySequencer(replay) {
  const { frames, turns } = replay;
  const lastIndex = frames.length - 1;
  let index = 0;

  const goTo = (target) => {
    index = Math.min(Math.max(Math.trunc(target) || 0, 0), lastIndex);
    return frames[index];
  };

  return {
    get index() {
      return index;
    },
    get length() {
      return frames.length;
    },
    get current() {
      return frames[index];
    },
    isAtStart: () => index === 0,
    isAtEnd: () => index === lastIndex,
    goTo,
    reset: () => goTo(0),
    next: () => (index < lastIndex ? goTo(index + 1) : null),
    previous: () => (index > 0 ? goTo(index - 1) : null),
    /** Va à la dernière action du tour en cours (ou du suivant si déjà à sa fin). */
    nextTurn() {
      const turn = turns.find((t) => t.lastFrame > index);
      return turn ? goTo(turn.lastFrame) : null;
    },
    /** Revient à la fin du tour précédent (ou à l'état initial). */
    previousTurn() {
      const turn = turns.findLast((t) => t.lastFrame < index);
      if (turn) return goTo(turn.lastFrame);
      return index > 0 ? goTo(0) : null;
    },
  };
}
