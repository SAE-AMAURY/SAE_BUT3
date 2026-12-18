<script setup>
/**
 * Compte à rebours de la phase de match (issue #50), piloté par `timer:tick`.
 * L'affichage est recalculé depuis l'instant de fin annoncé par le serveur :
 * il reste juste même après un passage de l'onglet en arrière-plan.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useSocket } from '../composables/useSocket.js';
import { ALERT_LEVEL, createCountdownClock } from '../utils/countdown.js';

const props = defineProps({
  /** Ne retient que les ticks de ce match (tous si null). */
  matchId: { type: Number, default: null },
  /**
   * Source de ticks : (handler) => désabonnement. Par défaut, le socket
   * de jeu (`timer:tick`) ; injectable pour une démo ou un replay.
   */
  source: { type: Function, default: null },
});
const emit = defineEmits(['expire']);

const REFRESH_MS = 250;

let clock = createCountdownClock({ matchId: props.matchId });
const now = ref(Date.now());
const version = ref(0);
let expiredFor = null;
let refreshTimer = null;
let unsubscribe = null;

const view = computed(() => {
  version.value; // recalcul à chaque tick reçu
  return clock.snapshot(now.value);
});

function refresh() {
  now.value = Date.now();
}

function handleTick(payload) {
  if (clock.applyTick(payload, Date.now())) {
    version.value += 1;
    refresh();
  }
}

function subscribe() {
  unsubscribe?.();
  unsubscribe = props.source
    ? props.source(handleTick)
    : useSocket().onEvent('timer:tick', handleTick);
}

function handleVisibility() {
  if (document.visibilityState === 'visible') refresh();
}

watch(
  () => props.matchId,
  (matchId) => {
    clock = createCountdownClock({ matchId });
    expiredFor = null;
    version.value += 1;
  }
);

watch(view, (v) => {
  if (!v) return;
  const key = `${v.phase}:${v.roundNumber}`;
  if (v.remainingMs === 0 && expiredFor !== key) {
    expiredFor = key;
    emit('expire', { phase: v.phase, roundNumber: v.roundNumber });
  }
});

onMounted(() => {
  subscribe();
  refreshTimer = setInterval(refresh, REFRESH_MS);
  document.addEventListener('visibilitychange', handleVisibility);
});

onBeforeUnmount(() => {
  unsubscribe?.();
  clearInterval(refreshTimer);
  document.removeEventListener('visibilitychange', handleVisibility);
});

const STYLES = {
  [ALERT_LEVEL.NORMAL]: {
    text: 'text-white',
    bar: 'bg-arena-primary',
    box: 'border-arena-soft/20',
  },
  [ALERT_LEVEL.WARNING]: {
    text: 'text-arena-amber',
    bar: 'bg-arena-amber',
    box: 'border-arena-amber/50',
  },
  [ALERT_LEVEL.CRITICAL]: {
    text: 'text-arena-coral animate-pulse',
    bar: 'bg-arena-coral animate-pulse',
    box: 'border-arena-coral/70 shadow-lg shadow-arena-coral/20',
  },
};
const style = computed(() => STYLES[view.value?.level ?? ALERT_LEVEL.NORMAL]);
</script>

<template>
  <div
    class="rounded-xl border bg-arena-deep/80 px-4 py-3 transition-colors"
    :class="style.box"
    :data-level="view?.level ?? 'waiting'"
  >
    <template v-if="view">
      <div class="flex items-baseline justify-between gap-3">
        <span
          class="text-xs font-bold uppercase tracking-widest text-arena-soft/80"
        >
          {{ view.label }}
        </span>
        <span
          role="timer"
          :aria-label="`${view.label} : ${view.display} restantes`"
          class="font-mono text-3xl font-extrabold tabular-nums transition-colors"
          :class="style.text"
        >
          {{ view.display }}
        </span>
      </div>
      <div
        class="mt-2 h-2 rounded-full bg-arena-bg overflow-hidden"
        role="progressbar"
        aria-label="Temps restant"
        :aria-valuenow="Math.round(view.progress * 100)"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <div
          class="h-full rounded-full transition-[width] duration-300 ease-linear"
          :class="style.bar"
          :style="{ width: `${view.progress * 100}%` }"
        ></div>
      </div>
    </template>
    <p v-else class="text-xs text-arena-soft/80 font-mono">
      En attente du chrono serveur…
    </p>
  </div>
</template>
