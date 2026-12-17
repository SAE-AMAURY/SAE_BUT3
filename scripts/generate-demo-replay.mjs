/**
 * Génère le replay de démonstration du front avec le VRAI moteur de jeu.
 * Usage : task replay:demo
 *
 * En attendant l'endpoint de simulation (#32), ce fichier permet de voir
 * l'animation Canvas (#36) sur un JSON strictement conforme au MatchLogger.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { simulateMatch } from '../backend/services/engine/index.js';
import { hasLineOfSight } from '../backend/services/engine/lineOfSight.js';

const OUTPUT = new URL(
  '../frontend/src/assets/replays/demo-match.json',
  import.meta.url
);

const DIRECTIONS = {
  UP: { x: 0, y: -1 },
  DOWN: { x: 0, y: 1 },
  LEFT: { x: -1, y: 0 },
  RIGHT: { x: 1, y: 0 },
};

const distance = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

/**
 * IA de démo : n'émet que des actions valides (le moteur rejoue en boucle
 * une action refusée). `kite` : recule après avoir tiré (Sniper).
 * Compétences (#59) : `shield` pour le Tank, `snipe` pour le Sniper.
 */
function makeBrain({ kite = false, shield = false, snipe = false } = {}) {
  return ({ self, opponent, grid }) => {
    const walls = new Set(grid.obstacles.map((o) => `${o.x},${o.y}`));
    const blocked = new Set(walls);
    blocked.add(`${opponent.position.x},${opponent.position.y}`);
    const isFree = ({ x, y }) =>
      x >= 0 &&
      y >= 0 &&
      x < grid.width &&
      y < grid.height &&
      !blocked.has(`${x},${y}`);

    const dist = distance(self.position, opponent.position);
    const inSight = hasLineOfSight(self.position, opponent.position, {
      width: grid.width,
      height: grid.height,
      isObstacle: (x, y) => walls.has(`${x},${y}`),
    });
    if (shield && !self.shieldActive && self.ap === self.maxAp && dist <= 6) {
      return { type: 'SHIELD' };
    }
    if (
      snipe &&
      inSight &&
      dist <= self.range + 2 &&
      self.ap >= 3
    ) {
      return { type: 'SNIPE', targetId: opponent.id };
    }
    if (inSight && dist <= self.range && self.ap >= 2) {
      return { type: 'ATTACK', targetId: opponent.id };
    }
    if (self.ap < 1) return { type: 'PASS' };

    const retreat = kite && dist <= self.range && inSight;
    if (!retreat && dist <= self.range && inSight) return { type: 'PASS' };

    let best = null;
    for (const [direction, d] of Object.entries(DIRECTIONS)) {
      const target = { x: self.position.x + d.x, y: self.position.y + d.y };
      if (!isFree(target)) continue;
      const gain = (distance(target, opponent.position) - dist) * (retreat ? 1 : -1);
      if (gain > 0 && (!best || gain > best.gain)) best = { direction, gain };
    }
    return best ? { type: 'MOVE', direction: best.direction } : { type: 'PASS' };
  };
}

const { log, winner, finishReason } = simulateMatch({
  bot1: { id: 'bot-alpha', name: 'Alpha-Tank', class: 'Tank' },
  bot2: { id: 'bot-omega', name: 'Omega-Sniper', class: 'Sniper' },
  gridOptions: {
    width: 12,
    height: 7,
    obstacles: [
      { x: 5, y: 2 },
      { x: 5, y: 3 },
      { x: 6, y: 3 },
      { x: 6, y: 4 },
      { x: 9, y: 1 },
      { x: 9, y: 5 },
      { x: 2, y: 5 },
    ],
  },
  matchId: 'demo-match',
  maxRounds: 30,
  // Mort subite visible dans la démo (#59) : départ au round 8.
  suddenDeath: { startRound: 8, shrinkInterval: 3, damagePerRound: 15 },
  decisionFn1: makeBrain({ shield: true }),
  decisionFn2: makeBrain({ kite: true, snipe: true }),
});

log.metadata.date = '2026-01-01T00:00:00.000Z'; // fichier stable entre deux générations

mkdirSync(dirname(OUTPUT.pathname), { recursive: true });
writeFileSync(OUTPUT, `${JSON.stringify(log, null, 2)}\n`);

const actions = log.rounds.reduce((n, r) => n + r.turns.length, 0);
console.log(
  `Replay de démo généré : ${log.rounds.length} rounds, ${actions} actions, ` +
    `vainqueur ${winner?.name ?? 'aucun'} (${finishReason}).`
);
