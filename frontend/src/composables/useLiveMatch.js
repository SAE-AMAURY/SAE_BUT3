import { computed, ref, watch } from 'vue';
import { useAuth } from './useAuth.js';
import { useFoundMatch } from './useMatchmaking.js';
import { useSocket } from './useSocket.js';
import {
  MATCH_PHASE,
  createLiveMatch,
  describeIntermission,
  describeLiveMatch,
  summarizeMatchEnd,
} from '../utils/liveMatch.js';

const FINAL_PHASES = new Set([
  MATCH_PHASE.FINISHED,
  MATCH_PHASE.CANCELLED,
  MATCH_PHASE.NOT_FOUND,
]);

/**
 * Match live (issue #101) : relie l'état du match au socket de jeu.
 *
 * @param {Object} params
 * @param {number} params.matchId
 * @param {() => string} params.getCode - contenu actuel de l'éditeur,
 *   envoyé automatiquement juste avant la fin du temps
 */
export function useLiveMatch({ matchId, getCode }) {
  const socket = useSocket();
  const { currentUser } = useAuth();
  const foundMatch = useFoundMatch();

  const state = ref(null);
  const live = createLiveMatch({
    matchId,
    selfId: currentUser.value?.player_id ?? null,
    found: foundMatch.value?.matchId === matchId ? foundMatch.value : null,
    emit: socket.emit,
    onChange: (next) => {
      state.value = next;
    },
  });
  state.value = live.getState();

  socket.onEvent('match:state', live.handleState);
  socket.onEvent('round:locked', live.handleLocked);
  socket.onEvent('round:simulating', live.handleSimulating);
  socket.onEvent('round:result', live.handleResult);
  socket.onEvent('round:intermission', live.handleIntermission);
  socket.onEvent('match:end', live.handleEnd);
  socket.onEvent(
    'match:opponent_disconnected',
    live.handleOpponentDisconnected
  );
  socket.onEvent('match:opponent_reconnected', live.handleOpponentReconnected);
  socket.onEvent('socket:error', live.handleServerError);
  socket.onEvent('timer:tick', (payload) => {
    if (live.handleTick(payload)) live.submit(getCode());
  });

  // Réabonnement automatique au match après une coupure réseau (#49).
  socket.setActiveMatch(matchId);
  // Hors ligne : le socket enverra match:reconnect à la reconnexion.
  socket.emit('match:ready', { matchId });

  watch(
    () => state.value.phase,
    (phase) => {
      if (FINAL_PHASES.has(phase)) socket.clearActiveMatch();
    }
  );

  return {
    state,
    view: computed(() => describeLiveMatch(state.value)),
    summary: computed(() => summarizeMatchEnd(state.value)),
    intermission: computed(() => describeIntermission(state.value)),
    submit: () => live.submit(getCode()),
  };
}
