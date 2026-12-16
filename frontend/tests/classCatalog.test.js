import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  STAT_DEFS,
  buildClassCards,
  classStats,
  isClassUnlocked,
  unlockHint,
} from '../src/utils/classCatalog.js';

/** Classe au format de formatClassRow (backend/routes/arena.js). */
const apiClass = (id, name, stats, extra = {}) => ({
  class_id: id,
  name,
  description: `Description ${name}`,
  base_health: stats[0],
  base_range: stats[1],
  base_damage: stats[2],
  base_action_points: stats[3],
  stats: {
    health: stats[0],
    range: stats[1],
    damage: stats[2],
    action_points: stats[3],
  },
  available_functions: [
    {
      name: 'move',
      signature: 'move(direction)',
      ap_cost: 1,
      description: 'Déplace le bot.',
    },
  ],
  required_mission_id: null,
  ...extra,
});

const classes = [
  apiClass(1, 'Guerrier', [100, 1, 25, 3]),
  apiClass(2, 'Tank', [160, 1, 15, 2]),
  apiClass(3, 'Sniper', [70, 4, 35, 3], { required_mission_id: 2 }),
];

const missions = [
  { mission_id: 1, description: 'Remporter 3 victoires en duel', required_wins: 3 },
  {
    mission_id: 2,
    description: 'Remporter 5 victoires avec la classe Guerrier',
    required_wins: 5,
  },
];

const card = (cards, name) => cards.find((c) => c.name === name);

describe('Issue #44 - Front : catalogue des classes', () => {
  describe('classStats - statistiques affichées', () => {
    it('reprend les 4 statistiques de base dans un ordre fixe', () => {
      const stats = classStats(classes[0], classes);
      assert.deepEqual(
        stats.map((s) => s.key),
        STAT_DEFS.map((d) => d.key)
      );
      const value = (key) => stats.find((s) => s.key === key).value;
      assert.equal(value('health'), 100);
      assert.equal(value('range'), 1);
      assert.equal(value('damage'), 25);
      assert.equal(value('action_points'), 3);
    });

    it('calcule la jauge relativement à la meilleure classe', () => {
      const tank = classStats(classes[1], classes);
      const sniper = classStats(classes[2], classes);
      const ratio = (stats, key) => stats.find((s) => s.key === key).ratio;
      assert.equal(ratio(tank, 'health'), 1);
      assert.equal(ratio(sniper, 'range'), 1);
      assert.equal(ratio(sniper, 'health'), 70 / 160);
    });

    it('lit les colonnes base_* si l objet stats est absent', () => {
      const legacy = { ...classes[0], stats: undefined };
      const stats = classStats(legacy, [legacy]);
      assert.equal(stats.find((s) => s.key === 'damage').value, 25);
    });
  });

  describe('isClassUnlocked / unlockHint - verrouillage', () => {
    it('considère une classe sans mission requise comme toujours disponible', () => {
      assert.equal(isClassUnlocked(classes[0], []), true);
    });

    it('verrouille une classe à mission tant qu elle n est pas débloquée', () => {
      assert.equal(isClassUnlocked(classes[2], [1]), false);
      assert.equal(isClassUnlocked(classes[2], [1, 3]), true);
    });

    it('explique comment débloquer avec la mission requise', () => {
      const hint = unlockHint(2, missions);
      assert.match(hint, /Remporter 5 victoires avec la classe Guerrier/);
    });

    it('reste explicite si la mission est inconnue', () => {
      assert.match(unlockHint(42, []), /mission n°42/);
    });
  });

  describe('buildClassCards - cartes du sélecteur', () => {
    const cards = buildClassCards({
      classes,
      unlockedIds: [1],
      missions,
      selectedId: 2,
    });

    it('produit une carte par classe avec ses compétences', () => {
      assert.equal(cards.length, 3);
      assert.deepEqual(card(cards, 'Guerrier').functions[0], {
        name: 'move',
        signature: 'move(direction)',
        apCost: 1,
        description: 'Déplace le bot.',
      });
    });

    it('marque la classe active persistée côté serveur', () => {
      assert.equal(card(cards, 'Tank').isSelected, true);
      assert.equal(card(cards, 'Guerrier').isSelected, false);
    });

    it('affiche le cadenas et la condition de déblocage', () => {
      const sniper = card(cards, 'Sniper');
      assert.equal(sniper.isLocked, true);
      assert.match(sniper.unlockHint, /5 victoires/);
      assert.equal(card(cards, 'Guerrier').isLocked, false);
      assert.equal(card(cards, 'Guerrier').unlockHint, null);
    });

    it('tolère des compétences absentes ou mal formées', () => {
      const [only] = buildClassCards({
        classes: [{ ...classes[0], available_functions: null }],
      });
      assert.deepEqual(only.functions, []);
      assert.equal(only.isSelected, false);
    });
  });
});
