<script setup>
/**
 * Modale de recherche d'adversaire (issue #45) : classe jouée, temps écoulé,
 * position en file, état de la connexion et bouton « Annuler ».
 * Purement visuelle : l'état vient de `useMatchmaking`.
 */
import { computed, nextTick, ref, watch } from 'vue';
import NetworkStatus from './NetworkStatus.vue';
import { QUEUE_PHASE } from '../utils/matchmaking.js';

const props = defineProps({
  /** État de `createMatchmaking` (phase, open, position, error, connectionLost). */
  state: { type: Object, required: true },
  /** Temps d'attente au format MM:SS. */
  elapsed: { type: String, default: '00:00' },
  /** Nom de la classe choisie pour le match. */
  className: { type: String, default: '' },
});
const emit = defineEmits(['cancel', 'retry']);

const cancelButton = ref(null);
const isError = computed(() => props.state.phase === QUEUE_PHASE.ERROR);

const title = computed(() =>
  isError.value ? 'Recherche interrompue' : 'Recherche d’un adversaire'
);

const detail = computed(() => {
  if (props.state.connectionLost) {
    return 'Connexion perdue : vous serez remis en file dès son retour.';
  }
  if (props.state.phase === QUEUE_PHASE.JOINING) {
    return 'Inscription dans la file d’attente…';
  }
  if (props.state.position) {
    return `Position dans la file : ${props.state.position}`;
  }
  return 'En attente d’un adversaire de niveau proche…';
});

watch(
  () => props.state.open,
  async (open) => {
    if (!open) return;
    await nextTick();
    cancelButton.value?.focus();
  }
);
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-active-class="transition-opacity duration-150"
      enter-from-class="opacity-0"
      leave-active-class="transition-opacity duration-150"
      leave-to-class="opacity-0"
    >
      <div
        v-if="state.open"
        class="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-arena-bg/80 backdrop-blur-sm"
        @keydown.esc="emit('cancel')"
      >
        <div
          id="matchmaking-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="matchmaking-title"
          aria-describedby="matchmaking-detail"
          class="w-full max-w-sm rounded-2xl border border-arena-soft/20 bg-arena-deep p-6 shadow-2xl text-center space-y-5"
        >
          <div class="flex items-center justify-between gap-3">
            <h2
              id="matchmaking-title"
              class="text-lg font-extrabold text-white text-left"
            >
              {{ title }}
            </h2>
            <NetworkStatus />
          </div>

          <!-- Radar animé pendant la recherche -->
          <div
            v-if="!isError"
            class="relative mx-auto w-24 h-24"
            aria-hidden="true"
          >
            <span
              class="absolute inset-0 rounded-full border-2 border-arena-primary/40 animate-ping"
            ></span>
            <span
              class="absolute inset-3 rounded-full border-2 border-arena-primary/60"
            ></span>
            <span class="absolute inset-9 rounded-full bg-arena-primary"></span>
          </div>

          <div v-if="!isError" class="space-y-1">
            <p
              id="matchmaking-elapsed"
              role="timer"
              :aria-label="`Temps d'attente : ${elapsed}`"
              class="font-mono text-4xl font-extrabold tabular-nums text-white"
            >
              {{ elapsed }}
            </p>
            <p
              id="matchmaking-detail"
              aria-live="polite"
              class="text-sm"
              :class="
                state.connectionLost ? 'text-arena-amber' : 'text-arena-soft/80'
              "
            >
              {{ detail }}
            </p>
          </div>

          <p
            v-else
            id="matchmaking-detail"
            role="alert"
            class="text-sm text-arena-pink"
          >
            {{ state.error }}
          </p>

          <p
            class="text-sm text-arena-soft/80 rounded-lg border border-arena-soft/20 bg-arena-bg/60 px-3 py-2"
          >
            Classe :
            <span
              id="matchmaking-class"
              class="font-semibold text-arena-primary"
            >
              {{ className || 'non choisie' }}
            </span>
          </p>

          <div class="flex justify-center gap-3">
            <button
              v-if="isError"
              id="btn-matchmaking-retry"
              type="button"
              class="px-4 py-2 rounded-lg font-semibold text-sm bg-arena-primary hover:bg-arena-soft text-arena-bg transition-colors"
              @click="emit('retry')"
            >
              Réessayer
            </button>
            <button
              id="btn-matchmaking-cancel"
              ref="cancelButton"
              type="button"
              class="px-4 py-2 rounded-lg font-semibold text-sm bg-arena-bg hover:bg-arena-surface text-slate-200 border border-arena-soft/20 transition-colors"
              @click="emit('cancel')"
            >
              {{ isError ? 'Fermer' : 'Annuler' }}
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
