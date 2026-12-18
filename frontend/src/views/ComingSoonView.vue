<script setup>
/**
 * Page provisoire (issue #104) : la navigation mène déjà aux sections v1.0
 * dont la vue arrive dans un ticket suivant (Profil #63, Missions #64).
 */
import { RouterLink } from 'vue-router';

defineProps({
  title: { type: String, required: true },
  description: { type: String, default: '' },
});
</script>

<template>
  <div class="py-16 px-4 max-w-xl mx-auto text-center space-y-4">
    <p class="text-5xl" aria-hidden="true">🛠</p>
    <h1 class="text-2xl sm:text-3xl font-extrabold text-white">{{ title }}</h1>
    <p class="text-arena-soft">
      Cette section arrive bientôt.
      <template v-if="description"> {{ description }}</template>
    </p>
    <div class="flex flex-wrap justify-center gap-3 pt-2">
      <RouterLink
        to="/arena"
        class="px-4 py-2 rounded-lg font-semibold text-sm bg-arena-primary hover:bg-arena-soft text-arena-bg transition-colors"
      >
        Aller à l’arène
      </RouterLink>
      <RouterLink
        to="/leaderboard"
        class="px-4 py-2 rounded-lg font-semibold text-sm bg-arena-deep hover:bg-arena-surface text-slate-200 border border-arena-soft/20 transition-colors"
      >
        Voir le classement
      </RouterLink>
    </div>
  </div>
</template>
