<script setup>
/**
 * Écran de fin de partie (issue #101) : vainqueur, scores, variation d'ELO,
 * progression des missions et classes débloquées.
 */
import { RouterLink } from 'vue-router';

defineProps({
  /** Résultat de `summarizeMatchEnd`. */
  summary: { type: Object, required: true },
});
const emit = defineEmits(['replay']);

const OUTCOME_STYLES = {
  victory: 'text-arena-primary',
  defeat: 'text-arena-coral',
  draw: 'text-arena-amber',
};
</script>

<template>
  <section
    id="match-end"
    aria-labelledby="match-end-title"
    class="rounded-2xl border border-arena-soft/20 bg-arena-deep p-6 shadow-2xl space-y-6 text-center"
  >
    <div class="space-y-1">
      <h2
        id="match-end-title"
        class="text-4xl font-black uppercase tracking-wider"
        :class="OUTCOME_STYLES[summary.outcome]"
      >
        {{ summary.title }}
      </h2>
      <p v-if="summary.reasonLabel" class="text-sm text-arena-soft/80">
        {{ summary.reasonLabel }}
      </p>
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 text-left">
      <div class="rounded-xl border border-arena-soft/20 bg-arena-bg/60 p-4">
        <p class="text-xs uppercase tracking-widest text-arena-soft/80">
          Score final
        </p>
        <p
          id="match-end-score"
          class="font-mono text-3xl font-extrabold tabular-nums text-white"
        >
          <template v-if="summary.myScore !== null">
            {{ summary.myScore }} – {{ summary.opponentScore }}
          </template>
          <template v-else>{{ summary.neutralScore }}</template>
        </p>
        <p class="text-xs text-arena-soft/80">manches gagnées · vous – lui</p>
      </div>

      <div
        v-if="summary.elo"
        class="rounded-xl border border-arena-soft/20 bg-arena-bg/60 p-4"
      >
        <p class="text-xs uppercase tracking-widest text-arena-soft/80">
          Classement ELO
        </p>
        <p class="font-mono text-3xl font-extrabold tabular-nums text-white">
          {{ summary.elo.after }}
          <span
            id="match-end-elo-delta"
            class="text-lg"
            :class="
              summary.elo.delta > 0
                ? 'text-arena-primary'
                : summary.elo.delta < 0
                  ? 'text-arena-coral'
                  : 'text-arena-soft'
            "
            >{{ summary.eloLabel }}</span
          >
        </p>
        <p class="text-xs text-arena-soft/80">
          avant le match : {{ summary.elo.before }}
        </p>
      </div>
    </div>

    <div
      v-if="summary.unlockedClasses.length"
      id="match-end-unlocks"
      class="rounded-xl border border-arena-primary/40 bg-arena-primary/10 p-4 text-left"
    >
      <p class="text-sm font-bold text-arena-primary">
        🔓 Nouvelle classe débloquée !
      </p>
      <ul class="mt-1 text-sm text-slate-200">
        <li v-for="cls in summary.unlockedClasses" :key="cls.class_id">
          <span class="font-semibold">{{ cls.name }}</span>
          <template v-if="cls.description"> — {{ cls.description }}</template>
        </li>
      </ul>
    </div>

    <div
      v-if="summary.missions.length"
      id="match-end-missions"
      class="text-left"
    >
      <p class="text-xs uppercase tracking-widest text-arena-soft/80 mb-2">
        Missions
      </p>
      <ul class="space-y-2">
        <li
          v-for="mission in summary.missions"
          :key="mission.mission_id"
          class="rounded-lg border border-arena-soft/20 bg-arena-bg/60 px-3 py-2"
        >
          <div class="flex items-center justify-between gap-3 text-sm">
            <span class="text-slate-200">{{ mission.description }}</span>
            <span
              class="font-mono text-xs shrink-0"
              :class="
                mission.completed ? 'text-arena-primary' : 'text-arena-soft'
              "
            >
              {{ mission.completed ? '✔ ' : '' }}{{ mission.current_wins }} /
              {{ mission.required_wins }}
            </span>
          </div>
          <div
            class="mt-1.5 h-1.5 rounded-full bg-arena-bg overflow-hidden"
            role="progressbar"
            :aria-label="mission.description"
            :aria-valuenow="mission.current_wins"
            aria-valuemin="0"
            :aria-valuemax="mission.required_wins"
          >
            <div
              class="h-full rounded-full bg-arena-primary"
              :style="{
                width: `${Math.min(100, (mission.current_wins / mission.required_wins) * 100)}%`,
              }"
            ></div>
          </div>
        </li>
      </ul>
    </div>

    <div class="flex flex-wrap justify-center gap-3">
      <button
        id="btn-match-replay"
        type="button"
        class="px-5 py-2.5 rounded-lg font-bold text-sm bg-arena-coral hover:bg-arena-pink text-arena-bg transition-colors"
        @click="emit('replay')"
      >
        ⚔ Rejouer
      </button>
      <RouterLink
        to="/classes"
        class="px-5 py-2.5 rounded-lg font-semibold text-sm bg-arena-bg hover:bg-arena-surface text-slate-200 border border-arena-soft/20 transition-colors"
      >
        Voir mes classes
      </RouterLink>
      <RouterLink
        to="/arena"
        class="px-5 py-2.5 rounded-lg font-semibold text-sm bg-arena-bg hover:bg-arena-surface text-slate-200 border border-arena-soft/20 transition-colors"
      >
        Retour à l’arène
      </RouterLink>
    </div>
  </section>
</template>
