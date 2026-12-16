<script setup>
/**
 * Bandeau du match live (issue #101) : vous contre l'adversaire, score des
 * manches et état de la partie (code, attente, simulation, fin).
 */
import { computed } from 'vue';

const props = defineProps({
  /** État de `createLiveMatch`. */
  state: { type: Object, required: true },
  /** Résultat de `describeLiveMatch`. */
  view: { type: Object, required: true },
  /** Pseudo du joueur connecté. */
  username: { type: String, default: 'Vous' },
});

const TONES = {
  active: 'text-arena-primary border-arena-primary/40 bg-arena-primary/10',
  waiting: 'text-arena-amber border-arena-amber/40 bg-arena-amber/10',
  error: 'text-arena-pink border-arena-coral/40 bg-arena-coral/10',
  neutral: 'text-slate-200 border-arena-soft/20 bg-arena-bg/60',
};

const hasScores = computed(
  () => props.view.myScore !== null && props.view.opponentScore !== null
);
const dotClass = computed(() =>
  props.view.tone === 'waiting' ? 'bg-arena-amber animate-pulse' : 'bg-current'
);
</script>

<template>
  <section
    id="match-banner"
    aria-label="Bandeau du match"
    class="rounded-xl border border-arena-soft/20 bg-arena-deep/80 p-4 space-y-3"
  >
    <div class="grid grid-cols-[1fr_auto_1fr] items-center gap-4">
      <div class="min-w-0">
        <p
          class="text-xs uppercase tracking-widest text-arena-soft/80 truncate"
        >
          {{ username }}
        </p>
        <p class="font-bold text-arena-primary truncate">
          {{ state.yourClass?.name ?? 'Votre bot' }}
        </p>
      </div>

      <div class="text-center">
        <p
          id="match-score"
          class="font-mono text-3xl font-extrabold tabular-nums text-white"
          :aria-label="
            hasScores
              ? `Score : vous ${view.myScore}, adversaire ${view.opponentScore}`
              : `Score ${view.neutralScore}`
          "
        >
          <template v-if="hasScores">
            {{ view.myScore }}<span class="text-arena-soft mx-2">–</span
            >{{ view.opponentScore }}
          </template>
          <template v-else>{{ view.neutralScore }}</template>
        </p>
        <p class="text-[11px] uppercase tracking-widest text-arena-soft/80">
          Manche {{ state.round }} / 3
        </p>
      </div>

      <div class="min-w-0 text-right">
        <p
          class="text-xs uppercase tracking-widest text-arena-soft/80 truncate"
        >
          {{ state.opponent?.username ?? 'Adversaire' }}
          <template v-if="state.opponent?.elo_rank">
            · {{ state.opponent.elo_rank }} ELO
          </template>
        </p>
        <p class="font-bold text-arena-coral truncate">
          {{ state.opponent?.class?.name ?? 'Classe inconnue' }}
          <span
            v-if="state.opponentLocked && !state.end"
            class="ml-1 text-xs font-semibold text-arena-primary"
            title="L'adversaire a validé son script"
            >✔ prêt</span
          >
        </p>
      </div>
    </div>

    <div
      id="match-status"
      role="status"
      aria-live="polite"
      class="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-3 rounded-lg border px-3 py-2 text-sm font-semibold"
      :class="TONES[view.tone] ?? TONES.neutral"
    >
      <span class="flex items-center gap-2">
        <span
          class="w-2 h-2 rounded-full shrink-0"
          :class="dotClass"
          aria-hidden="true"
        ></span>
        {{ view.label }}
      </span>
      <span v-if="view.detail" class="text-xs font-normal text-slate-300">
        {{ view.detail }}
      </span>
    </div>
  </section>
</template>
