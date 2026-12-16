import {
  computed,
  effectScope,
  getCurrentScope,
  onScopeDispose,
  ref,
  watch,
} from 'vue';
import { io } from 'socket.io-client';
import { isTokenValid, useAuth } from './useAuth.js';
import {
  SOCKET_STATUS,
  createSocketClient,
  describeNetworkStatus,
} from '../utils/socketClient.js';

/*
 * Connexion Socket.io unique pour toute l'application (issue #49) :
 * ouverte dès que le joueur a un JWT valide, fermée au logout,
 * rouverte si le joueur change de compte.
 */
const state = ref({
  status: SOCKET_STATUS.IDLE,
  error: null,
  serverError: null,
  attempts: 0,
  activeMatchId: null,
});
let client = null;

function init() {
  if (client) return;
  const { token } = useAuth();

  client = createSocketClient({
    io,
    getToken: () => (isTokenValid(token.value) ? token.value : null),
    onStateChange: (next) => {
      state.value = next;
    },
  });

  // Portée détachée : la connexion survit au démontage des composants.
  effectScope(true).run(() => {
    watch(
      token,
      (value, previous) => {
        if (previous && value !== previous) client.disconnect();
        if (isTokenValid(value)) client.connect();
        else client.disconnect();
      },
      { immediate: true }
    );
  });
}

export function useSocket() {
  init();

  /**
   * Écoute un événement serveur ; désabonnement automatique au démontage
   * du composant appelant.
   */
  function onEvent(event, handler) {
    const off = client.on(event, handler);
    if (getCurrentScope()) onScopeDispose(off);
    return off;
  }

  return {
    state,
    status: computed(() => state.value.status),
    connected: computed(() => state.value.status === SOCKET_STATUS.CONNECTED),
    reconnecting: computed(
      () => state.value.status === SOCKET_STATUS.RECONNECTING
    ),
    error: computed(() => state.value.error),
    serverError: computed(() => state.value.serverError),
    network: computed(() => describeNetworkStatus(state.value)),
    emit: (event, payload) => client.emit(event, payload),
    onEvent,
    setActiveMatch: (matchId) => client.setActiveMatch(matchId),
    clearActiveMatch: () => client.clearActiveMatch(),
    retry: () => client.retry(),
  };
}
