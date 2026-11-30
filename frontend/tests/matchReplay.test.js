import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseMatchLog,
  createReplaySequencer,
} from '../src/utils/matchReplay.js';

const FIXTURE_TEXT = readFileSync(
  new URL('./fixtures/match-log.json', import.meta.url),
  'utf8'
);

function loadFixture() {
  return JSON.parse(FIXTURE_TEXT);
}

function botState(frame, botId) {
  return frame.bots.find((b) => b.id === botId);
}

describe('Issue #35 - Front : parseur de logs JSON de combat (MatchLogger)', () => {
  describe('parseMatchLog - lecture et validation', () => {
    it('accepte le JSON sous forme de chaîne ou d objet déjà parsé', () => {
      const fromString = parseMatchLog(FIXTURE_TEXT);
      const fromObject = parseMatchLog(loadFixture());

      assert.equal(fromString.matchId, 'match-fixture-1');
      assert.deepEqual(fromString, fromObject);
    });

    it('extrait les métadonnées de la grille, des bots et le résultat', () => {
      const replay = parseMatchLog(FIXTURE_TEXT);

      assert.equal(replay.maxRounds, 10);
      assert.deepEqual(replay.grid, {
        width: 5,
        height: 3,
        obstacles: [{ x: 2, y: 0 }],
      });
      assert.deepEqual(
        replay.bots.map((b) => [b.id, b.name, b.class]),
        [
          ['bot-1', 'Alpha', 'Guerrier'],
          ['bot-2', 'Omega', 'Sniper'],
        ]
      );
      assert.equal(replay.result.winnerId, 'bot-1');
      assert.equal(replay.result.reason, 'ELIMINATION');
    });

    it('rejette un texte qui n est pas du JSON', () => {
      assert.throws(() => parseMatchLog('{pas du json'), /JSON de combat invalide/);
    });

    it('rejette un log sans métadonnées ou sans rounds', () => {
      assert.throws(() => parseMatchLog({ rounds: [] }), /metadata/);
      const noRounds = loadFixture();
      delete noRounds.rounds;
      assert.throws(() => parseMatchLog(noRounds), /rounds/);
    });

    it('rejette une action attribuée à un bot inconnu', () => {
      const log = loadFixture();
      log.rounds[0].turns[0].botId = 'bot-fantome';
      assert.throws(() => parseMatchLog(log), /bot-fantome/);
    });

    it('rejette un obstacle hors de la grille ou mal formé (#41)', () => {
      const outside = loadFixture();
      outside.metadata.grid.obstacles.push({ x: 5, y: 0 });
      assert.throws(() => parseMatchLog(outside), /obstacle/);

      const malformed = loadFixture();
      malformed.metadata.grid.obstacles.push({ x: '1', y: 1.5 });
      assert.throws(() => parseMatchLog(malformed), /obstacle/);
    });

    it('ne modifie pas l objet source', () => {
      const log = loadFixture();
      const copy = structuredClone(log);
      const replay = parseMatchLog(log);
      replay.frames[1].bots[0].hp = -999;
      assert.deepEqual(log, copy);
    });
  });

  describe('parseMatchLog - séquençage des actions (frames)', () => {
    it('produit une frame initiale puis une frame par action, dans l ordre des steps', () => {
      const replay = parseMatchLog(FIXTURE_TEXT);

      assert.equal(replay.frames.length, 7);
      assert.deepEqual(
        replay.frames.map((f) => f.step),
        [0, 1, 2, 3, 4, 5, 6]
      );
      assert.deepEqual(
        replay.frames.map((f) => f.round),
        [0, 1, 1, 1, 1, 1, 2]
      );
    });

    it('construit l état initial depuis les métadonnées des bots', () => {
      const [initial] = parseMatchLog(FIXTURE_TEXT).frames;

      assert.equal(initial.botId, null);
      assert.equal(initial.action, null);
      assert.deepEqual(botState(initial, 'bot-1'), {
        id: 'bot-1',
        hp: 100,
        maxHp: 100,
        ap: 3,
        maxAp: 3,
        position: { x: 1, y: 1 },
        direction: 'EAST',
        isAlive: true,
      });
      assert.equal(botState(initial, 'bot-2').hp, 50);
    });

    it('expose action, résultat, événements et état des bots de chaque étape', () => {
      const { frames } = parseMatchLog(FIXTURE_TEXT);
      const move = frames[1];

      assert.equal(move.botId, 'bot-1');
      assert.equal(move.action.type, 'MOVE');
      assert.equal(move.success, true);
      assert.equal(move.events[0].type, 'BOT_MOVED');
      assert.deepEqual(botState(move, 'bot-1').position, { x: 2, y: 1 });
      assert.equal(botState(move, 'bot-1').maxHp, 100);
    });

    it('signale une action refusée sans changer l état des bots', () => {
      const { frames } = parseMatchLog(FIXTURE_TEXT);
      const refused = frames[2];

      assert.equal(refused.success, false);
      assert.equal(refused.result.reason, 'ILLEGAL_MOVE');
      assert.deepEqual(refused.events, []);
      assert.deepEqual(refused.bots, frames[1].bots);
    });

    it('reflète l élimination finale dans la dernière frame', () => {
      const { frames } = parseMatchLog(FIXTURE_TEXT);
      const last = frames.at(-1);

      assert.deepEqual(
        last.events.map((e) => e.type),
        ['ATTACK_RESOLVED', 'BOT_ELIMINATED']
      );
      assert.equal(botState(last, 'bot-2').hp, 0);
      assert.equal(botState(last, 'bot-2').isAlive, false);
    });

    it('trie rounds et steps même si le fichier est désordonné', () => {
      const log = loadFixture();
      log.rounds.reverse();
      log.rounds[1].turns.reverse();

      const { frames } = parseMatchLog(log);
      assert.deepEqual(
        frames.map((f) => f.step),
        [0, 1, 2, 3, 4, 5, 6]
      );
    });

    it('conserve l état précédent d un bot absent du snapshot', () => {
      const log = loadFixture();
      log.rounds[0].turns[0].snapshot = [];

      const { frames } = parseMatchLog(log);
      assert.deepEqual(botState(frames[1], 'bot-1').position, { x: 1, y: 1 });
    });
  });

  describe('parseMatchLog - regroupement en tours de jeu', () => {
    it('regroupe les actions consécutives d un même bot dans un même round', () => {
      const { turns, frames } = parseMatchLog(FIXTURE_TEXT);

      assert.deepEqual(
        turns.map((t) => [t.round, t.botId, t.firstFrame, t.lastFrame]),
        [
          [1, 'bot-1', 1, 3],
          [1, 'bot-2', 4, 5],
          [2, 'bot-1', 6, 6],
        ]
      );
      assert.deepEqual(
        frames.map((f) => f.turn),
        [-1, 0, 0, 0, 1, 1, 2]
      );
    });
  });

  describe('createReplaySequencer - lecture pas à pas', () => {
    it('démarre sur la frame initiale', () => {
      const seq = createReplaySequencer(parseMatchLog(FIXTURE_TEXT));

      assert.equal(seq.index, 0);
      assert.equal(seq.length, 7);
      assert.equal(seq.current.step, 0);
      assert.equal(seq.isAtStart(), true);
      assert.equal(seq.isAtEnd(), false);
    });

    it('avance et recule action par action, bornée aux extrémités', () => {
      const seq = createReplaySequencer(parseMatchLog(FIXTURE_TEXT));

      assert.equal(seq.previous(), null);
      assert.equal(seq.next().step, 1);
      assert.equal(seq.next().step, 2);
      assert.equal(seq.previous().step, 1);

      seq.goTo(6);
      assert.equal(seq.isAtEnd(), true);
      assert.equal(seq.next(), null);
      assert.equal(seq.index, 6);
    });

    it('saute d un tour de jeu à l autre', () => {
      const seq = createReplaySequencer(parseMatchLog(FIXTURE_TEXT));

      assert.equal(seq.nextTurn().step, 3); // fin du tour 1 (bot-1)
      assert.equal(seq.nextTurn().step, 5); // fin du tour 2 (bot-2)
      assert.equal(seq.nextTurn().step, 6); // fin du tour 3 (bot-1)
      assert.equal(seq.nextTurn(), null);

      assert.equal(seq.previousTurn().step, 5);
      assert.equal(seq.previousTurn().step, 3);
      assert.equal(seq.previousTurn().step, 0);
      assert.equal(seq.previousTurn(), null);
    });

    it('borne goTo et revient au début avec reset', () => {
      const seq = createReplaySequencer(parseMatchLog(FIXTURE_TEXT));

      assert.equal(seq.goTo(99).step, 6);
      assert.equal(seq.goTo(-5).step, 0);
      seq.goTo(4);
      assert.equal(seq.reset().step, 0);
    });
  });
});
