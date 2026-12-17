import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { parseMatchLog } from '../utils/matchReplay.js';
import { createReplayPlayer } from '../utils/replayPlayer.js';
import {
  buildScene,
  describeFrame,
  describeResult,
} from '../utils/replayScene.js';

/**
 * Lecture animée d'un replay de match (issue #36).
 * Fait tourner l'horloge du lecteur via requestAnimationFrame et expose
 * l'état réactif (scène interpolée, journal, contrôles) à la vue.
 */
export function useReplayPlayer() {
  const replay = shallowRef(null);
  const error = ref('');
  const index = ref(0);
  const progress = ref(1);
  const isPlaying = ref(false);
  const isFinished = ref(false);
  const speed = ref(1);

  let player = null;
  let rafId = null;
  let lastTime = null;

  function sync() {
    if (!player) return;
    index.value = player.index;
    progress.value = player.progress;
    isPlaying.value = player.isPlaying;
    isFinished.value = player.isFinished;
  }

  function tick(time) {
    if (player && lastTime !== null) {
      // Plafonne dt : un onglet en arrière-plan ne doit pas sauter des actions.
      player.advance(Math.min(time - lastTime, 100));
      sync();
    }
    lastTime = time;
    rafId = requestAnimationFrame(tick);
  }

  onMounted(() => {
    rafId = requestAnimationFrame(tick);
  });
  onBeforeUnmount(() => cancelAnimationFrame(rafId));

  /** Charge un log MatchLogger (chaîne ou objet). Renvoie false si invalide. */
  function load(input) {
    try {
      const parsed = parseMatchLog(input);
      player = createReplayPlayer(parsed);
      player.setSpeed(speed.value);
      replay.value = parsed;
      error.value = '';
      sync();
      return true;
    } catch (e) {
      error.value = e.message;
      return false;
    }
  }

  function setSpeed(value) {
    speed.value = Number(value);
    player?.setSpeed(speed.value);
  }

  const control =
    (method) =>
    (...args) => {
      player?.[method](...args);
      sync();
    };

  const currentFrame = computed(
    () => replay.value?.frames[index.value] ?? null
  );

  const scene = computed(() =>
    replay.value ? buildScene(replay.value, index.value, progress.value) : null
  );

  /** Journal du plus récent au plus ancien, jusqu'à l'action affichée. */
  const journal = computed(() => {
    if (!replay.value) return [];
    const entries = replay.value.frames
      .slice(0, index.value + 1)
      .map((frame) => ({
        key: frame.index,
        label:
          frame.index === 0
            ? 'START'
            : frame.kind === 'environment'
              ? `R${frame.round} ⚠`
              : `R${frame.round} #${frame.step}`,
        text: describeFrame(replay.value, frame),
        failed: !frame.success,
        // Mort subite (#59) : zone, obstacles détruits, dégâts de zone.
        alert: frame.kind === 'environment',
      }));
    if (isFinished.value && replay.value.result) {
      entries.push({
        key: 'result',
        label: 'FIN',
        text: describeResult(replay.value),
        failed: false,
      });
    }
    return entries.reverse();
  });

  return {
    replay,
    error,
    index,
    isPlaying,
    isFinished,
    speed,
    currentFrame,
    scene,
    journal,
    load,
    setSpeed,
    toggle: control('toggle'),
    reset: control('reset'),
    stepForward: control('stepForward'),
    stepBack: control('stepBack'),
    nextTurn: control('nextTurn'),
    previousTurn: control('previousTurn'),
  };
}
