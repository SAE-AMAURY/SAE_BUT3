import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useSocket } from './useSocket.js';
import { createMatchmaking, formatElapsed } from '../utils/matchmaking.js';

const REFRESH_MS = 250;

/** Dernier match trouvé : relu par la vue de match après la redirection. */
const foundMatch = ref(null);

export function useFoundMatch() {
  return foundMatch;
}

/**
 * Recherche de match (issue #45) : relie la file d'attente au socket de jeu.
 * Quitte la file si le composant appelant est démonté pendant la recherche.
 *
 * @param {Object} [options]
 * @param {(match: Object) => void} [options.onMatchFound] - appelé sur `match:found`
 */
export function useMatchmaking({ onMatchFound = () => {} } = {}) {
  const socket = useSocket();
  const state = ref(null);
  const now = ref(Date.now());
  let refreshTimer = null;

  const mm = createMatchmaking({
    emit: socket.emit,
    onChange: (next) => {
      state.value = next;
    },
  });
  state.value = mm.getState();

  socket.onEvent('queue:status', (payload) => mm.handleStatus(payload));
  socket.onEvent('socket:error', (payload) => mm.handleServerError(payload));
  socket.onEvent('match:found', (payload) => {
    const match = mm.handleMatchFound(payload);
    if (!match) return;
    foundMatch.value = match;
    onMatchFound(match);
  });

  watch(socket.connected, (connected) => mm.handleConnection(connected));

  // Le chronomètre ne tourne que pendant que la modale est ouverte.
  watch(
    () => state.value.open,
    (open) => {
      clearInterval(refreshTimer);
      refreshTimer = null;
      if (!open) return;
      now.value = Date.now();
      refreshTimer = setInterval(() => {
        now.value = Date.now();
      }, REFRESH_MS);
    }
  );

  onBeforeUnmount(() => {
    clearInterval(refreshTimer);
    mm.cancel();
  });

  return {
    state,
    elapsed: computed(() => formatElapsed(mm.elapsedMs(now.value))),
    join: (classId) => mm.join(classId),
    cancel: () => mm.cancel(),
    retry: () => mm.retry(),
  };
}
