import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuth } from './useAuth.js';
import {
  findPinnedRank,
  normalizeLeaderboard,
  pageItems,
  parsePageQuery,
  splitPodium,
} from '../utils/leaderboard.js';
import { createLeaderboardApi } from '../utils/leaderboardApi.js';

const PAGE_SIZE = 20;
const REFRESH_MS = 30_000;

/**
 * Classement ELO (issue #104) : page lue dans l'adresse (?page=3),
 * rafraîchi toutes les 30 s et au retour sur l'onglet.
 */
export function useLeaderboard() {
  const route = useRoute();
  const router = useRouter();
  const { token, currentUser } = useAuth();
  const api = createLeaderboardApi({ getToken: () => token.value });

  const data = ref(normalizeLeaderboard(null));
  const loading = ref(true);
  const error = ref('');
  const updatedAt = ref(null);
  let refreshTimer = null;
  let requestId = 0;

  const page = computed(() => parsePageQuery(route.query.page));
  const split = computed(() => splitPodium(data.value.rows, page.value));
  const pinned = computed(() =>
    findPinnedRank(data.value.rows, data.value.myRank)
  );
  const pages = computed(() =>
    pageItems(page.value, data.value.pagination.totalPages)
  );
  const playerId = computed(() => currentUser.value?.player_id ?? null);

  /** `silent` : rafraîchissement en arrière-plan, sans écran de chargement. */
  async function load({ silent = false } = {}) {
    const id = ++requestId;
    if (!silent) loading.value = true;
    try {
      const next = normalizeLeaderboard(
        await api.getPage(page.value, PAGE_SIZE)
      );
      if (id !== requestId) return; // une page plus récente a été demandée
      data.value = next;
      error.value = '';
      updatedAt.value = new Date();
      // Page au-delà de la dernière (classement réduit) : retour à la dernière.
      const last = next.pagination.totalPages;
      if (last > 0 && page.value > last) goTo(last);
    } catch (err) {
      if (id !== requestId) return;
      // En arrière-plan, on garde les données affichées.
      if (!silent || data.value.rows.length === 0) error.value = err.message;
    } finally {
      if (id === requestId) loading.value = false;
    }
  }

  function goTo(target) {
    const total = data.value.pagination.totalPages;
    if (!Number.isInteger(target) || target < 1) return;
    if (total > 0 && target > total) return;
    if (target === page.value) return;
    router.push({ query: { ...route.query, page: String(target) } });
  }

  function handleVisibility() {
    if (document.visibilityState === 'visible') load({ silent: true });
  }

  watch(page, () => load());

  onMounted(() => {
    load();
    refreshTimer = setInterval(() => load({ silent: true }), REFRESH_MS);
    document.addEventListener('visibilitychange', handleVisibility);
  });

  onBeforeUnmount(() => {
    clearInterval(refreshTimer);
    document.removeEventListener('visibilitychange', handleVisibility);
  });

  return {
    page,
    podium: computed(() => split.value.podium),
    table: computed(() => split.value.table),
    pinned,
    pages,
    pagination: computed(() => data.value.pagination),
    playerId,
    loading,
    error,
    updatedAt,
    reload: () => load(),
    goTo,
  };
}
