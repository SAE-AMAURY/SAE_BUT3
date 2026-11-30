/**
 * Horloge de lecture d'un replay (sans dépendance au DOM ni à Vue).
 * Issue #36 : synchroniser l'animation avec les actions du log.
 *
 * `advance(dt)` est appelé à chaque image (requestAnimationFrame) :
 * - si une transition est en cours, `progress` avance de dt / durée d'une action ;
 * - sinon, en lecture, on passe à l'action suivante.
 */
import { createReplaySequencer } from './matchReplay.js';

export const BASE_STEP_DURATION = 700; // ms par action à vitesse x1

export function createReplayPlayer(
  replay,
  { stepDuration = BASE_STEP_DURATION } = {}
) {
  const sequencer = createReplaySequencer(replay);
  let progress = 1;
  let playing = false;
  let speed = 1;

  // Avancer anime la transition, reculer affiche directement l'état.
  const arrive = (frame, animated) => {
    if (frame) progress = animated ? 0 : 1;
    return frame;
  };
  const manual = (move, animated) => {
    playing = false;
    return arrive(move(), animated);
  };

  return {
    get index() {
      return sequencer.index;
    },
    get progress() {
      return progress;
    },
    get isPlaying() {
      return playing;
    },
    get isFinished() {
      return sequencer.isAtEnd() && progress >= 1;
    },
    get speed() {
      return speed;
    },
    get frame() {
      return sequencer.current;
    },

    play() {
      if (sequencer.isAtEnd() && progress >= 1) {
        sequencer.reset();
        progress = 1;
      }
      playing = true;
    },
    pause() {
      playing = false;
    },
    toggle() {
      if (playing) this.pause();
      else this.play();
    },
    reset() {
      playing = false;
      progress = 1;
      return sequencer.reset();
    },
    setSpeed(value) {
      if (Number.isFinite(value) && value > 0) speed = value;
    },

    stepForward: () => manual(sequencer.next, true),
    stepBack: () => manual(sequencer.previous, false),
    nextTurn: () => manual(sequencer.nextTurn, true),
    previousTurn: () => manual(sequencer.previousTurn, false),

    advance(dt) {
      if (progress < 1) {
        progress = Math.min(1, progress + dt / (stepDuration / speed));
        return;
      }
      if (!playing) return;
      if (sequencer.isAtEnd()) {
        playing = false;
        return;
      }
      arrive(sequencer.next(), true);
    },
  };
}
