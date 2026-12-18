import { computed, onMounted, ref } from 'vue';
import { useAuth } from './useAuth.js';
import { pageItems } from '../utils/leaderboard.js';
import { describeHistoryMatch } from '../utils/profile.js';
import { createProfileApi } from '../utils/profileApi.js';

const HISTORY_PAGE_SIZE = 10;

/**
 * Profil du joueur connecté (issue #63) : identité, statistiques, classes
 * débloquées et historique paginé. Profil et historique se chargent en
 * parallèle et échouent séparément.
 */
export function useProfile() {
  const { token } = useAuth();
  const api = createProfileApi({ getToken: () => token.value });

  const profile = ref(null);
  const profileLoading = ref(true);
  const profileError = ref('');

  const history = ref([]);
  const historyPage = ref(1);
  const historyPagination = ref({ page: 1, totalPages: 0, total: 0 });
  const historyLoading = ref(true);
  const historyError = ref('');
  let historyRequest = 0;

  async function loadProfile() {
    profileLoading.value = true;
    profileError.value = '';
    try {
      profile.value = await api.getProfile();
    } catch (err) {
      profileError.value = err.message;
    } finally {
      profileLoading.value = false;
    }
  }

  async function loadHistory(page = historyPage.value) {
    const id = ++historyRequest;
    historyLoading.value = true;
    historyError.value = '';
    try {
      const data = await api.getHistory(page, HISTORY_PAGE_SIZE);
      if (id !== historyRequest) return;
      history.value = (data.matches ?? []).map(describeHistoryMatch);
      historyPagination.value = {
        page,
        totalPages: Number(data.pagination?.totalPages ?? 0),
        total: Number(data.pagination?.total ?? 0),
      };
      historyPage.value = page;
    } catch (err) {
      if (id === historyRequest) historyError.value = err.message;
    } finally {
      if (id === historyRequest) historyLoading.value = false;
    }
  }

  function goToHistoryPage(page) {
    const total = historyPagination.value.totalPages;
    if (!Number.isInteger(page) || page < 1 || page > total) return;
    if (page !== historyPage.value) loadHistory(page);
  }

  onMounted(() => {
    loadProfile();
    loadHistory(1);
  });

  return {
    profile,
    profileLoading,
    profileError,
    reloadProfile: loadProfile,
    history,
    historyPage,
    historyPagination,
    historyPages: computed(() =>
      pageItems(historyPage.value, historyPagination.value.totalPages)
    ),
    historyLoading,
    historyError,
    reloadHistory: () => loadHistory(historyPage.value),
    goToHistoryPage,
  };
}
