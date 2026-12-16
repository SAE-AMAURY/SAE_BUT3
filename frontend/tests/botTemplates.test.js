import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseBotStrategy } from '../../backend/services/simulationService.js';
import {
  BOT_API_REFERENCE,
  STARTER_SCRIPT,
  TRAINING_OPPONENTS,
} from '../src/utils/botTemplates.js';

/** Méthodes et attributs publics de GameContext dans le Juge Python. */
function gameContextApi() {
  const source = readFileSync(
    new URL('../../sandbox/judge/runner.py', import.meta.url),
    'utf8'
  );
  const body = source.split('class GameContext')[1].split('\ndef ')[0];
  const methods = [...body.matchAll(/^ {4}def ([a-z]\w*)\(self/gm)].map(
    (m) => m[1]
  );
  const attributes = [...body.matchAll(/^ {8}self\.([a-z]\w*) =/gm)].map(
    (m) => m[1]
  );
  return new Set([...methods, ...attributes]);
}

/** Appels `game.xxx` d'un script. */
const gameCalls = (code) =>
  [...code.matchAll(/\bgame\.([a-z_]\w*)/g)].map((m) => m[1]);

const api = gameContextApi();

describe('Issue #97 - Front : scripts et aide de l API Bot', () => {
  describe('STARTER_SCRIPT - script de départ corrigé', () => {
    it('définit on_tick(game) et n utilise que l API du Juge', () => {
      assert.match(STARTER_SCRIPT, /^def on_tick\(game\):/m);
      for (const call of gameCalls(STARTER_SCRIPT)) {
        assert.ok(api.has(call), `game.${call} n'existe pas dans le Juge`);
      }
    });

    it('compare la distance à la portée du bot (en cases), pas à une valeur en pixels', () => {
      assert.match(STARTER_SCRIPT, /distance_to\(enemy\) <= game\.me\.range/);
      assert.doesNotMatch(STARTER_SCRIPT, /distance_to\([^)]*\)\s*<\s*\d{2,}/);
    });

    it('vérifie la ligne de vue avant d attaquer', () => {
      assert.match(STARTER_SCRIPT, /has_line_of_sight\(enemy\)/);
    });

    it('donne une stratégie offensive au moteur interne', () => {
      assert.equal(parseBotStrategy(STARTER_SCRIPT), 'AGGRESSIVE');
    });
  });

  describe('TRAINING_OPPONENTS - IA d entraînement', () => {
    it('propose des adversaires distincts avec une classe de base', () => {
      const ids = TRAINING_OPPONENTS.map((o) => o.id);
      assert.equal(new Set(ids).size, ids.length);
      for (const opponent of TRAINING_OPPONENTS) {
        assert.ok(['Guerrier', 'Tank', 'Sniper'].includes(opponent.class));
        assert.ok(opponent.name && opponent.description);
      }
    });

    it('écrit chaque IA en Python valide pour le Juge', () => {
      for (const { id, code } of TRAINING_OPPONENTS) {
        assert.match(code, /^def on_tick\(game\):/m, id);
        for (const call of gameCalls(code)) {
          assert.ok(api.has(call), `${id} : game.${call} inconnu du Juge`);
        }
      }
    });

    it('couvre les trois stratégies du moteur interne', () => {
      const strategies = TRAINING_OPPONENTS.map((o) => parseBotStrategy(o.code));
      assert.deepEqual(new Set(strategies), new Set(['PASSIVE', 'AGGRESSIVE', 'KITE']));
    });
  });

  describe('BOT_API_REFERENCE - panneau d aide', () => {
    const documented = BOT_API_REFERENCE.flatMap((section) =>
      section.entries.map((entry) => entry.name)
    );

    it('ne documente que des éléments qui existent dans le Juge', () => {
      for (const name of documented) {
        assert.ok(api.has(name), `game.${name} documenté mais absent du Juge`);
      }
    });

    it('documente toute l API publique de GameContext', () => {
      for (const name of api) {
        assert.ok(documented.includes(name), `game.${name} non documenté`);
      }
    });

    it('donne une signature et une description à chaque entrée', () => {
      for (const section of BOT_API_REFERENCE) {
        assert.ok(section.title);
        for (const entry of section.entries) {
          assert.ok(entry.signature.startsWith('game.'), entry.name);
          assert.ok(entry.description, entry.name);
        }
      }
    });
  });
});
