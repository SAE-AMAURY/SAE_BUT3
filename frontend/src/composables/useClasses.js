import { computed, onMounted, ref } from 'vue';
import { useAuth } from './useAuth.js';
import { buildClassCards } from '../utils/classCatalog.js';
import { createClassesApi } from '../utils/classesApi.js';

/**
 * Sélecteur de classe (issue #44) : charge le catalogue, la classe active
 * (persistée côté serveur) et les déblocages du joueur, puis enregistre son choix.
 */
export function useClasses() {
  const { token } = useAuth();
  const api = createClassesApi({ getToken: () => token.value });

  const classes = ref([]);
  const missions = ref([]);
  const unlockedIds = ref([]);
  const selectedId = ref(null);
  const loading = ref(true);
  const error = ref('');
  const notice = ref('');
  const selectingId = ref(null);

  const cards = computed(() =>
    buildClassCards({
      classes: classes.value,
      unlockedIds: unlockedIds.value,
      missions: missions.value,
      selectedId: selectedId.value,
    })
  );
  const selectedCard = computed(
    () => cards.value.find((card) => card.isSelected) ?? null
  );

  async function load() {
    loading.value = true;
    error.value = '';

    // Missions et déblocages sont secondaires : leur échec ne bloque pas l'écran.
    const [catalog, selected, unlocked, missionList] = await Promise.allSettled(
      [
        api.listClasses(),
        api.getSelectedId(),
        api.getUnlockedIds(),
        api.listMissions(),
      ]
    );

    if (catalog.status === 'fulfilled') classes.value = catalog.value;
    else error.value = catalog.reason.message;

    if (selected.status === 'fulfilled') selectedId.value = selected.value;
    else if (!error.value) error.value = selected.reason.message;

    unlockedIds.value = unlocked.status === 'fulfilled' ? unlocked.value : [];
    missions.value =
      missionList.status === 'fulfilled' ? missionList.value : [];
    loading.value = false;
  }

  async function select(card) {
    if (!card || card.isLocked || card.isSelected || selectingId.value) return;

    selectingId.value = card.id;
    error.value = '';
    notice.value = '';
    try {
      selectedId.value = await api.selectClass(card.id);
      notice.value = `${card.name} est votre classe pour les prochains matchs.`;
    } catch (err) {
      error.value = err.message;
      // Le serveur a refusé : la classe n'est pas (ou plus) débloquée.
      if (err.status === 403) {
        unlockedIds.value = unlockedIds.value.filter((id) => id !== card.id);
      }
    } finally {
      selectingId.value = null;
    }
  }

  onMounted(load);

  return {
    cards,
    selectedCard,
    loading,
    error,
    notice,
    selectingId,
    load,
    select,
  };
}
