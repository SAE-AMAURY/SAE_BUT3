import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuth } from './useAuth.js';
import { buildRoundReplays, parseReplayQuery } from '../utils/profile.js';
import { createProfileApi } from '../utils/profileApi.js';

/**
 * Replay d'un match passé dans l'arène (issue #63) : /arena?match=12&round=2.
 * Les manches sont chargées une fois par match ; changer de manche ne fait
 * que remplacer le log du lecteur.
 *
 * @param {Object} params
 * @param {(log: Object) => boolean} params.load - charge un log dans le lecteur
 * @param {() => void} params.onExit - appelé en quittant le mode replay
 */
export function useMatchReplay({ load, onExit }) {
  const route = useRoute();
  const router = useRouter();
  const { token, currentUser } = useAuth();
  const api = createProfileApi({ getToken: () => token.value });

  const request = computed(() => parseReplayQuery(route.query));
  const rounds = ref([]);
  const loadedMatchId = ref(null);
  const loading = ref(false);
  const error = ref('');
  let requestId = 0;

  const current = computed(
    () =>
      rounds.value.find((r) => r.roundNumber === request.value?.round) ?? null
  );

  async function fetchRounds(matchId) {
    const id = ++requestId;
    loading.value = true;
    error.value = '';
    rounds.value = [];
    try {
      const data = await api.getMatchRounds(matchId);
      if (id !== requestId) return;
      rounds.value = buildRoundReplays(data, currentUser.value?.player_id);
      loadedMatchId.value = matchId;
      if (rounds.value.length === 0) {
        error.value = 'Aucune manche enregistrée pour ce match.';
      }
    } catch (err) {
      if (id === requestId) error.value = err.message;
    } finally {
      if (id === requestId) loading.value = false;
    }
  }

  function showRound() {
    if (!request.value || loading.value || !rounds.value.length) return;
    if (!current.value) {
      // Manche inexistante (ex. ?round=3 d'un match fini en 2) : la première.
      selectRound(rounds.value[0].roundNumber);
      return;
    }
    if (!load(current.value.replayLog)) {
      error.value = `Le replay de la manche ${current.value.roundNumber} est illisible.`;
    }
  }

  watch(
    request,
    async (next, previous) => {
      if (!next) {
        if (previous) onExit();
        return;
      }
      if (next.matchId !== loadedMatchId.value) await fetchRounds(next.matchId);
      showRound();
    },
    { immediate: true }
  );

  function selectRound(roundNumber) {
    router.replace({
      query: { ...route.query, round: String(roundNumber) },
    });
  }

  function exit() {
    router.push({ name: 'Arena' });
  }

  return {
    active: computed(() => request.value !== null),
    matchId: computed(() => request.value?.matchId ?? null),
    rounds,
    current,
    loading,
    error,
    selectRound,
    exit,
  };
}
