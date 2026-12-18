<script setup>
/**
 * Profil du joueur connecté (issue #63) : avatar (initiales et badge de rang),
 * ELO, statistiques V/D/N, classes débloquées et historique des matchs avec
 * accès au replay de chaque manche dans l'arène.
 */
import { computed } from 'vue';
import { RouterLink } from 'vue-router';
import { useProfile } from '../composables/useProfile.js';
import { formatWinRate } from '../utils/leaderboard.js';
import { initials, rankTier, winLossRatio } from '../utils/profile.js';

const {
  profile,
  profileLoading,
  profileError,
  reloadProfile,
  history,
  historyPage,
  historyPagination,
  historyPages,
  historyLoading,
  historyError,
  reloadHistory,
  goToHistoryPage,
} = useProfile();

const TIER_STYLES = {
  bronze: 'from-amber-700 to-amber-500 text-amber-50',
  silver: 'from-slate-400 to-slate-200 text-slate-900',
  gold: 'from-arena-amber to-yellow-300 text-arena-bg',
  platinum: 'from-arena-primary to-arena-soft text-arena-bg',
  diamond: 'from-sky-400 to-indigo-400 text-white',
};
const OUTCOME_STYLES = {
  victory: 'text-arena-primary border-arena-primary/40 bg-arena-primary/10',
  defeat: 'text-arena-coral border-arena-coral/40 bg-arena-coral/10',
  draw: 'text-arena-amber border-arena-amber/40 bg-arena-amber/10',
};

const user = computed(() => profile.value?.user ?? null);
const stats = computed(() => profile.value?.stats ?? null);
const classes = computed(() => profile.value?.unlocked_classes ?? []);
const tier = computed(() => rankTier(user.value?.elo_rank));

const statTiles = computed(() => {
  if (!stats.value) return [];
  return [
    { label: 'Matchs', value: stats.value.matches_played },
    { label: 'Victoires', value: stats.value.wins, tone: 'text-arena-primary' },
    { label: 'Défaites', value: stats.value.losses, tone: 'text-arena-coral' },
    { label: 'Nuls', value: stats.value.draws, tone: 'text-arena-amber' },
    { label: 'Taux de victoire', value: formatWinRate(stats.value.win_rate) },
    { label: 'Ratio V/D', value: winLossRatio(stats.value) },
  ];
});
</script>

<template>
  <div class="py-6 px-4 sm:px-6 lg:px-8 max-w-5xl mx-auto space-y-6">
    <h1 class="text-2xl sm:text-3xl font-extrabold text-white">Profil</h1>

    <!-- Identité et statistiques -->
    <div
      v-if="profileError"
      role="alert"
      class="rounded-xl border border-arena-coral/40 bg-arena-coral/10 p-4 text-sm text-arena-pink flex flex-wrap items-center justify-between gap-3"
    >
      <span>{{ profileError }}</span>
      <button
        id="btn-profile-retry"
        type="button"
        class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-arena-coral hover:bg-arena-pink text-arena-bg transition-colors"
        @click="reloadProfile"
      >
        Réessayer
      </button>
    </div>

    <div
      v-else-if="profileLoading"
      class="h-40 rounded-2xl bg-arena-deep/80 animate-pulse"
      aria-busy="true"
      aria-label="Chargement du profil"
    ></div>

    <template v-else-if="user">
      <section
        id="profile-identity"
        class="rounded-2xl border border-arena-soft/20 bg-arena-deep/80 p-5 flex flex-col sm:flex-row items-center gap-5"
      >
        <div
          class="relative w-24 h-24 shrink-0 rounded-2xl bg-gradient-to-br flex items-center justify-center text-3xl font-black shadow-lg"
          :class="TIER_STYLES[tier.tone]"
          aria-hidden="true"
        >
          {{ initials(user.username) }}
        </div>
        <div class="flex-1 min-w-0 text-center sm:text-left space-y-1">
          <p class="text-2xl font-extrabold text-white truncate">
            {{ user.username }}
          </p>
          <p class="text-sm text-arena-soft">
            Rang
            <span id="profile-tier" class="font-bold text-white">{{
              tier.name
            }}</span>
          </p>
        </div>
        <div class="text-center sm:text-right">
          <p class="text-xs uppercase tracking-widest text-arena-soft/80">
            ELO actuel
          </p>
          <p
            id="profile-elo"
            class="font-mono text-4xl font-extrabold tabular-nums text-arena-primary"
          >
            {{ user.elo_rank }}
          </p>
        </div>
      </section>

      <section
        id="profile-stats"
        aria-label="Statistiques"
        class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3"
      >
        <div
          v-for="tile in statTiles"
          :key="tile.label"
          class="rounded-xl border border-arena-soft/20 bg-arena-deep/60 p-3 text-center"
        >
          <p
            class="font-mono text-2xl font-extrabold tabular-nums"
            :class="tile.tone ?? 'text-white'"
          >
            {{ tile.value }}
          </p>
          <p class="text-[11px] uppercase tracking-wider text-arena-soft/80">
            {{ tile.label }}
          </p>
        </div>
      </section>

      <section id="profile-classes" aria-labelledby="profile-classes-title">
        <div class="flex items-center justify-between gap-3 mb-3">
          <h2
            id="profile-classes-title"
            class="text-lg font-bold text-slate-200"
          >
            Classes débloquées
          </h2>
          <RouterLink
            to="/classes"
            class="text-xs text-arena-primary underline underline-offset-2"
          >
            Changer de classe
          </RouterLink>
        </div>
        <ul class="flex flex-wrap gap-2">
          <li
            v-for="cls in classes"
            :key="cls.class_id"
            class="px-3 py-1.5 rounded-full border text-sm font-semibold"
            :class="
              cls.class_id === user.selected_class_id
                ? 'border-arena-primary bg-arena-primary/15 text-arena-primary'
                : 'border-arena-soft/20 bg-arena-deep/60 text-slate-200'
            "
            :title="cls.description ?? ''"
          >
            {{ cls.name }}
            <span
              v-if="cls.class_id === user.selected_class_id"
              class="text-xs font-normal"
              >· active</span
            >
          </li>
        </ul>
      </section>
    </template>

    <!-- Historique -->
    <section
      id="profile-history"
      aria-labelledby="profile-history-title"
      class="space-y-3"
    >
      <h2 id="profile-history-title" class="text-lg font-bold text-slate-200">
        Derniers matchs
        <span
          v-if="historyPagination.total"
          class="text-sm font-normal text-arena-soft"
          >({{ historyPagination.total }})</span
        >
      </h2>

      <div
        v-if="historyError"
        role="alert"
        class="rounded-xl border border-arena-coral/40 bg-arena-coral/10 p-4 text-sm text-arena-pink flex flex-wrap items-center justify-between gap-3"
      >
        <span>{{ historyError }}</span>
        <button
          id="btn-history-retry"
          type="button"
          class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-arena-coral hover:bg-arena-pink text-arena-bg transition-colors"
          @click="reloadHistory"
        >
          Réessayer
        </button>
      </div>

      <div
        v-else-if="historyLoading && !history.length"
        class="space-y-2"
        aria-busy="true"
        aria-label="Chargement de l'historique"
      >
        <div
          v-for="n in 3"
          :key="n"
          class="h-16 rounded-xl bg-arena-deep/80 animate-pulse"
        ></div>
      </div>

      <div
        v-else-if="!history.length"
        id="profile-history-empty"
        class="rounded-xl border border-arena-soft/20 bg-arena-deep/60 p-6 text-center space-y-3"
      >
        <p class="text-sm text-arena-soft">
          Aucun match disputé pour le moment.
        </p>
        <RouterLink
          :to="{ name: 'Arena', query: { rejouer: '1' } }"
          class="inline-block px-4 py-2 rounded-lg font-semibold text-sm bg-arena-coral hover:bg-arena-pink text-arena-bg transition-colors"
        >
          ⚔ Trouver un match
        </RouterLink>
      </div>

      <template v-else>
        <ul class="space-y-2" :aria-busy="historyLoading">
          <li
            v-for="match in history"
            :key="match.matchId"
            class="rounded-xl border border-arena-soft/20 bg-arena-deep/60 p-3 flex flex-col sm:flex-row sm:items-center gap-3"
          >
            <span
              class="self-start sm:self-auto shrink-0 px-2.5 py-1 rounded-lg border text-xs font-bold uppercase tracking-wider"
              :class="OUTCOME_STYLES[match.outcome]"
            >
              {{ match.label }}
            </span>
            <div class="flex-1 min-w-0">
              <p class="text-sm text-white truncate">
                contre
                <span class="font-semibold">{{ match.opponentName }}</span>
                <span v-if="match.opponentClass" class="text-arena-soft">
                  ({{ match.opponentClass }})</span
                >
              </p>
              <p class="text-xs text-arena-soft/80">
                <template v-if="match.myClass"
                  >avec {{ match.myClass }} ·
                </template>
                {{ match.dateLabel }}
              </p>
            </div>
            <div class="flex items-center gap-4">
              <span class="font-mono text-lg font-bold text-white">{{
                match.score
              }}</span>
              <span
                class="font-mono text-sm font-bold w-12 text-right"
                :class="
                  match.outcome === 'victory'
                    ? 'text-arena-primary'
                    : match.outcome === 'defeat'
                      ? 'text-arena-coral'
                      : 'text-arena-soft'
                "
                :title="`ELO après le match : ${match.eloAfter}`"
              >
                {{ match.eloDelta }}
              </span>
              <RouterLink
                :to="{
                  name: 'Arena',
                  query: { match: String(match.matchId), round: '1' },
                }"
                :aria-label="`Voir le replay du match contre ${match.opponentName}, ${match.dateLabel}`"
                class="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-200 bg-arena-bg hover:bg-arena-surface border border-arena-soft/20 transition-colors whitespace-nowrap"
              >
                ▶ Voir le replay
              </RouterLink>
            </div>
          </li>
        </ul>

        <nav
          v-if="historyPagination.totalPages > 1"
          aria-label="Pages de l'historique"
          class="flex flex-wrap items-center justify-center gap-1"
        >
          <template v-for="(item, i) in historyPages" :key="`${item}-${i}`">
            <span v-if="item === '…'" class="px-2 text-arena-soft">…</span>
            <button
              v-else
              type="button"
              class="min-w-9 px-3 py-1.5 rounded-lg text-sm font-mono border transition-colors"
              :class="
                item === historyPage
                  ? 'bg-arena-primary text-arena-bg border-arena-primary font-bold'
                  : 'text-slate-200 bg-arena-deep hover:bg-arena-surface border-arena-soft/20'
              "
              :aria-current="item === historyPage ? 'page' : undefined"
              @click="goToHistoryPage(item)"
            >
              {{ item }}
            </button>
          </template>
        </nav>
      </template>
    </section>
  </div>
</template>
