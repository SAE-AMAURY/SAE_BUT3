import { computed, ref } from 'vue';
import { useAuth } from './useAuth.js';
import { TRAINING_OPPONENTS } from '../utils/botTemplates.js';
import {
  buildSimulationPayload,
  createTrainingApi,
  describeOutcome,
} from '../utils/trainingApi.js';

/**
 * Entraînement solo contre une IA (issue #97) : chargement du dernier script
 * sauvegardé et simulation via POST /api/simulate.
 */
export function useTraining() {
  const { token, currentUser } = useAuth();
  const api = createTrainingApi({ getToken: () => token.value });

  const opponents = TRAINING_OPPONENTS;
  const opponentId = ref(opponents[0].id);
  const opponent = computed(
    () => opponents.find((o) => o.id === opponentId.value) ?? opponents[0]
  );
  const running = ref(false);
  const error = ref('');
  const outcome = ref(null);
  const mode = ref(null);

  /** Dernier script sauvegardé du joueur, ou null s'il n'en a pas. */
  function loadLatestScript() {
    return api.loadLatestScript();
  }

  /**
   * Simule le script contre l'IA choisie.
   * @returns {Promise<Object|null>} le log MatchLogger à rejouer, ou null en cas d'échec
   */
  async function runSolo(code) {
    if (running.value) return null;
    running.value = true;
    error.value = '';
    outcome.value = null;

    try {
      const classId = await api.getSelectedClassId();
      const result = await api.simulate(
        buildSimulationPayload({
          code,
          classId,
          playerName: currentUser.value?.username,
          opponent: opponent.value,
        })
      );
      outcome.value = describeOutcome(result);
      mode.value = result.mode ?? null;
      return result.log ?? null;
    } catch (err) {
      error.value = err.message;
      return null;
    } finally {
      running.value = false;
    }
  }

  return {
    opponents,
    opponentId,
    opponent,
    running,
    error,
    outcome,
    mode,
    loadLatestScript,
    runSolo,
  };
}
