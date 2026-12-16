<script setup>
/**
 * Vue de match live, version minimale (issue #45) : ouverte dès `match:found`,
 * elle confirme sa présence (`match:ready`) et affiche l'adversaire, la phase
 * et le minuteur. L'éditeur et le replay du round arrivent avec #101.
 */
import { computed, ref, watch } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import CountdownTimer from '../components/CountdownTimer.vue';
import { useSocket } from '../composables/useSocket.js';
import { useFoundMatch } from '../composables/useMatchmaking.js';

const route = useRoute();
const socket = useSocket();
const foundMatch = useFoundMatch();
const matchState = ref(null);

const matchId = computed(() => Number(route.params.matchId));
// Infos de match:found, absentes après un rechargement de la page.
const match = computed(() =>
  foundMatch.value?.matchId === matchId.value ? foundMatch.value : null
);

const STATUS_LABELS = {
  CODING: 'Phase de code',
  SIMULATING: 'Simulation en cours',
  INTERMISSION: 'Intermède',
  FINISHED: 'Match terminé',
  CANCELLED: 'Match annulé',
};
const statusLabel = computed(
  () => STATUS_LABELS[matchState.value?.status] ?? 'Préparation du match…'
);

socket.onEvent('match:state', (payload) => {
  if (payload?.matchId === matchId.value) matchState.value = payload;
});

watch(
  matchId,
  (id) => {
    matchState.value = null;
    // Réabonnement automatique au match après une coupure réseau (#49).
    socket.setActiveMatch(id);
    // Hors ligne : le socket enverra match:reconnect à la reconnexion.
    socket.emit('match:ready', { matchId: id });
  },
  { immediate: true }
);
</script>

<template>
  <div class="py-6 px-4 sm:px-6 lg:px-8 max-w-4xl mx-auto space-y-6">
    <div
      class="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-4 border-b border-arena-soft/20"
    >
      <div>
        <h1 class="text-2xl sm:text-3xl font-extrabold text-white">
          Match #{{ matchId }}
        </h1>
        <p id="match-status" class="text-sm text-arena-soft/80 mt-1">
          {{ statusLabel }}
          <template v-if="matchState">
            · Manche {{ matchState.currentRound }} · Score
            {{ matchState.scores.p1 }} – {{ matchState.scores.p2 }}
          </template>
        </p>
      </div>
      <RouterLink
        to="/arena"
        class="px-4 py-2 rounded-lg font-semibold text-sm bg-arena-deep hover:bg-arena-surface text-slate-200 border border-arena-soft/20 transition-colors"
      >
        Retour à l’arène
      </RouterLink>
    </div>

    <div
      v-if="match"
      id="match-versus"
      class="grid grid-cols-[1fr_auto_1fr] items-center gap-4 rounded-xl border border-arena-soft/20 bg-arena-deep/80 p-4"
    >
      <div>
        <p class="text-xs uppercase tracking-widest text-arena-soft/80">Vous</p>
        <p class="font-bold text-arena-primary">{{ match.yourClass?.name }}</p>
      </div>
      <span class="font-black text-arena-soft">VS</span>
      <div class="text-right">
        <p class="text-xs uppercase tracking-widest text-arena-soft/80">
          {{ match.opponent?.username }} · {{ match.opponent?.elo_rank }} ELO
        </p>
        <p class="font-bold text-arena-coral">
          {{ match.opponent?.class?.name }}
        </p>
      </div>
    </div>

    <CountdownTimer :match-id="matchId" />
  </div>
</template>
