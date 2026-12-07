import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMatchLog } from '../src/utils/matchReplay.js';
import { createReplayPlayer } from '../src/utils/replayPlayer.js';

const replay = parseMatchLog(
  readFileSync(new URL('./fixtures/match-log.json', import.meta.url), 'utf8')
);

const newPlayer = () => createReplayPlayer(replay, { stepDuration: 100 });

describe('Issue #36 - Front : lecteur de replay synchronisé', () => {
  it('démarre en pause sur l état initial', () => {
    const player = newPlayer();
    assert.equal(player.index, 0);
    assert.equal(player.progress, 1);
    assert.equal(player.isPlaying, false);
    assert.equal(player.isFinished, false);
  });

  it('ne bouge pas tant que la lecture n est pas lancée', () => {
    const player = newPlayer();
    player.advance(1000);
    assert.equal(player.index, 0);
  });

  it('enchaîne les actions au rythme de stepDuration', () => {
    const player = newPlayer();
    player.play();

    player.advance(16);
    assert.equal(player.index, 1);
    assert.equal(player.progress, 0);

    player.advance(50);
    assert.equal(player.progress, 0.5);
    player.advance(50);
    assert.equal(player.progress, 1);

    player.advance(16);
    assert.equal(player.index, 2);
  });

  it('s arrête à la fin du match puis repart du début si on relance', () => {
    const player = newPlayer();
    player.play();
    for (let i = 0; i < 50; i += 1) player.advance(100);

    assert.equal(player.index, 6);
    assert.equal(player.isPlaying, false);
    assert.equal(player.isFinished, true);

    player.play();
    assert.equal(player.index, 0);
    assert.equal(player.isPlaying, true);
  });

  it('accélère la lecture avec setSpeed', () => {
    const player = newPlayer();
    player.setSpeed(2);
    player.stepForward();
    player.advance(50);
    assert.equal(player.progress, 1);
  });

  it('avance pas à pas en animant, recule sans animer', () => {
    const player = newPlayer();
    player.play();

    player.stepForward();
    assert.equal(player.isPlaying, false);
    assert.equal(player.index, 1);
    assert.equal(player.progress, 0);

    player.advance(100);
    player.advance(100);
    assert.equal(player.index, 1);
    assert.equal(player.progress, 1);

    player.stepBack();
    assert.equal(player.index, 0);
    assert.equal(player.progress, 1);
  });

  it('saute de tour en tour', () => {
    const player = newPlayer();
    assert.equal(player.nextTurn().step, 3);
    assert.equal(player.progress, 0);
    assert.equal(player.nextTurn().step, 5);
    assert.equal(player.previousTurn().step, 3);
    assert.equal(player.progress, 1);
  });

  it('revient à l état initial avec reset', () => {
    const player = newPlayer();
    player.play();
    player.advance(16);
    player.reset();
    assert.equal(player.index, 0);
    assert.equal(player.progress, 1);
    assert.equal(player.isPlaying, false);
  });
});
