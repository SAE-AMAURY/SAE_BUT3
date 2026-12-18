import { computed, onMounted, ref } from 'vue';
import { useAuth } from './useAuth.js';
import {
  describeMission,
  recentUnlocks,
  summarizeMissions,
} from '../utils/missions.js';
import { createMissionsApi } from '../utils/missionsApi.js';

/**
 * Missions du joueur connecté (issue #64). Rechargées à chaque ouverture de
 * la vue : la progression affichée est celle de la base après le dernier match.
 */
export function useMissions() {
  const { token } = useAuth();
  const api = createMissionsApi({ getToken: () => token.value });

  const missions = ref([]);
  const loading = ref(true);
  const error = ref('');

  const summary = computed(() => summarizeMissions(missions.value));
  const unlocks = computed(() => recentUnlocks(missions.value));

  async function load() {
    loading.value = true;
    error.value = '';
    try {
      const now = new Date();
      missions.value = (await api.getMyMissions()).map((raw) =>
        describeMission(raw, now)
      );
    } catch (err) {
      error.value = err.message;
    } finally {
      loading.value = false;
    }
  }

  onMounted(load);

  return { missions, loading, error, summary, unlocks, reload: load };
}
