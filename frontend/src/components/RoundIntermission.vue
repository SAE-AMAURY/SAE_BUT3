<script setup>
/**
 * Écran d'intermède entre deux manches (issue #53) : vainqueur et raison de
 * fin du round, score global, enjeu de la suite, accès au replay et décompte
 * avant la phase d'adaptation (minuteur #50, phase INTERMISSION).
 */
import CountdownTimer from './CountdownTimer.vue';

defineProps({
  /** Résultat de `describeIntermission`. */
  intermission: { type: Object, required: true },
  matchId: { type: Number, required: true },
});
const emit = defineEmits(['replay']);

const OUTCOME_STYLES = {
  won: 'text-arena-primary border-arena-primary/40 bg-arena-primary/10',
  lost: 'text-arena-coral border-arena-coral/40 bg-arena-coral/10',
  draw: 'text-arena-amber border-arena-amber/40 bg-arena-amber/10',
};
</script>

<template>
  <section
    id="round-intermission"
    role="status"
    aria-live="polite"
    aria-labelledby="round-intermission-title"
    class="rounded-2xl border p-5 shadow-xl space-y-4"
    :class="OUTCOME_STYLES[intermission.outcome]"
  >
    <div
      class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4"
    >
      <div>
        <h2
          id="round-intermission-title"
          class="text-2xl sm:text-3xl font-black uppercase tracking-wide"
        >
          {{ intermission.title }}
        </h2>
        <p id="round-intermission-reason" class="text-sm text-slate-200">
          {{ intermission.reasonLabel }}
        </p>
      </div>

      <div class="text-center sm:text-right">
        <p class="text-xs uppercase tracking-widest text-arena-soft/80">
          Score du match
        </p>
        <p
          id="round-intermission-score"
          class="font-mono text-4xl font-extrabold tabular-nums text-white"
        >
          <template v-if="intermission.myScore !== null">
            {{ intermission.myScore }}<span class="text-arena-soft mx-2">–</span
            >{{ intermission.opponentScore }}
          </template>
          <template v-else>{{ intermission.neutralScore }}</template>
        </p>
        <p class="text-[11px] text-arena-soft/80">vous – adversaire</p>
      </div>
    </div>

    <p
      v-if="intermission.stakes"
      id="round-intermission-stakes"
      class="text-sm font-bold text-white"
    >
      ⚡ {{ intermission.stakes }}
    </p>

    <div class="grid grid-cols-1 sm:grid-cols-[1fr_auto] items-center gap-4">
      <div class="space-y-1">
        <p class="text-xs text-arena-soft/80">
          Manche {{ intermission.nextRound }} : phase d’adaptation dans
        </p>
        <CountdownTimer :match-id="matchId" />
      </div>
      <button
        v-if="intermission.hasReplay"
        id="btn-intermission-replay"
        type="button"
        class="px-4 py-2 rounded-lg font-semibold text-sm bg-arena-bg hover:bg-arena-surface text-slate-200 border border-arena-soft/20 transition-colors"
        @click="emit('replay')"
      >
        ↺ Revoir le replay de la manche {{ intermission.roundNumber }}
      </button>
    </div>
  </section>
</template>
