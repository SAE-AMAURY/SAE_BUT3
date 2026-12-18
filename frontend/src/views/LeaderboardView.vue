<script setup>
/**
 * Classement ELO (issue #104) : podium, tableau paginé et mise en avant
 * du joueur connecté. Page publique : `myRank` n'existe qu'une fois connecté.
 */
import { computed } from 'vue';
import { useLeaderboard } from '../composables/useLeaderboard.js';
import { formatWinRate } from '../utils/leaderboard.js';

const {
  page,
  podium,
  table,
  pinned,
  pages,
  pagination,
  playerId,
  loading,
  error,
  updatedAt,
  reload,
  goTo,
} = useLeaderboard();

// Affichage classique du podium : 2e, 1er, 3e.
const PODIUM_ORDER = [1, 0, 2];
const PODIUM_STYLES = {
  1: {
    medal: '🥇',
    height: 'h-28',
    box: 'border-arena-amber/60 bg-arena-amber/15',
    text: 'text-arena-amber',
  },
  2: {
    medal: '🥈',
    height: 'h-20',
    box: 'border-slate-300/40 bg-slate-300/10',
    text: 'text-slate-200',
  },
  3: {
    medal: '🥉',
    height: 'h-14',
    box: 'border-arena-coral/50 bg-arena-coral/10',
    text: 'text-arena-coral',
  },
};

const orderedPodium = computed(() =>
  PODIUM_ORDER.map((i) => podium.value[i]).filter(Boolean)
);
const isMe = (row) =>
  playerId.value !== null && row.player_id === playerId.value;
const updatedLabel = computed(() =>
  updatedAt.value
    ? updatedAt.value.toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : null
);
</script>

<template>
  <div class="py-6 px-4 sm:px-6 lg:px-8 max-w-5xl mx-auto space-y-6">
    <div
      class="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pb-4 border-b border-arena-soft/20"
    >
      <div>
        <h1 class="text-2xl sm:text-3xl font-extrabold text-white">
          Classement
        </h1>
        <p class="text-sm text-arena-soft/80 mt-1">
          {{ pagination.total }} pilote{{
            pagination.total > 1 ? 's' : ''
          }}
          classé{{ pagination.total > 1 ? 's' : '' }} par ELO
        </p>
      </div>
      <p
        v-if="updatedLabel"
        class="text-xs text-arena-soft/80"
        aria-live="polite"
      >
        Mis à jour à {{ updatedLabel }} · actualisation automatique
      </p>
    </div>

    <!-- Erreur -->
    <div
      v-if="error"
      role="alert"
      class="rounded-xl border border-arena-coral/40 bg-arena-coral/10 p-4 text-sm text-arena-pink flex flex-wrap items-center justify-between gap-3"
    >
      <span>{{ error }}</span>
      <button
        id="btn-leaderboard-retry"
        type="button"
        class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-arena-coral hover:bg-arena-pink text-arena-bg transition-colors"
        @click="reload"
      >
        Réessayer
      </button>
    </div>

    <!-- Chargement -->
    <div
      v-else-if="loading && !table.length && !podium.length"
      class="space-y-2"
      aria-busy="true"
      aria-label="Chargement du classement"
    >
      <div
        v-for="n in 6"
        :key="n"
        class="h-11 rounded-lg bg-arena-deep/80 animate-pulse"
      ></div>
    </div>

    <p
      v-else-if="pagination.total === 0"
      class="rounded-xl border border-arena-soft/20 bg-arena-deep/60 p-6 text-center text-sm text-arena-soft"
    >
      Aucun pilote classé pour le moment.
    </p>

    <template v-else>
      <!-- Podium (page 1) -->
      <section
        v-if="orderedPodium.length"
        id="leaderboard-podium"
        aria-label="Podium"
        class="grid grid-cols-3 items-end gap-3 sm:gap-6 max-w-2xl mx-auto"
      >
        <div
          v-for="row in orderedPodium"
          :key="row.player_id"
          class="flex flex-col items-center text-center gap-2 min-w-0"
        >
          <span class="text-3xl" aria-hidden="true">{{
            PODIUM_STYLES[row.rank].medal
          }}</span>
          <p
            class="font-bold truncate max-w-full"
            :class="isMe(row) ? 'text-arena-primary' : 'text-white'"
          >
            {{ row.username }}
            <span v-if="isMe(row)" class="text-xs font-semibold">(vous)</span>
          </p>
          <p class="text-xs text-arena-soft/80">
            {{ row.elo_rank }} ELO · {{ formatWinRate(row.win_rate) }}
          </p>
          <div
            class="w-full rounded-t-xl border flex items-start justify-center pt-2 font-black text-2xl"
            :class="[
              PODIUM_STYLES[row.rank].height,
              PODIUM_STYLES[row.rank].box,
              PODIUM_STYLES[row.rank].text,
            ]"
          >
            {{ row.rank }}
          </div>
        </div>
      </section>

      <!-- Tableau -->
      <div
        class="overflow-x-auto rounded-xl border border-arena-soft/20 bg-arena-deep/60"
      >
        <table id="leaderboard-table" class="w-full text-sm">
          <caption class="sr-only">
            Classement ELO, page
            {{
              page
            }}
          </caption>
          <thead
            class="text-xs uppercase tracking-wider text-arena-soft/80 border-b border-arena-soft/20"
          >
            <tr>
              <th scope="col" class="px-4 py-3 text-left">Rang</th>
              <th scope="col" class="px-4 py-3 text-left">Pilote</th>
              <th scope="col" class="px-4 py-3 text-right">ELO</th>
              <th scope="col" class="px-4 py-3 text-right hidden sm:table-cell">
                V / D / N
              </th>
              <th scope="col" class="px-4 py-3 text-right">
                <abbr title="Taux de victoire" class="no-underline">% V</abbr>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in table"
              :key="row.player_id"
              class="border-b border-arena-soft/10 last:border-0"
              :class="
                isMe(row)
                  ? 'bg-arena-primary/15 text-white font-semibold'
                  : 'text-slate-200'
              "
              :aria-current="isMe(row) ? 'true' : undefined"
            >
              <td class="px-4 py-2.5 font-mono text-arena-soft">
                {{ row.rank }}
              </td>
              <td class="px-4 py-2.5">
                {{ row.username }}
                <span v-if="isMe(row)" class="text-xs text-arena-primary"
                  >(vous)</span
                >
              </td>
              <td class="px-4 py-2.5 text-right font-mono">
                {{ row.elo_rank }}
              </td>
              <td
                class="px-4 py-2.5 text-right font-mono text-arena-soft hidden sm:table-cell"
              >
                {{ row.wins }} / {{ row.losses }} / {{ row.draws }}
              </td>
              <td class="px-4 py-2.5 text-right font-mono">
                {{ formatWinRate(row.win_rate) }}
              </td>
            </tr>
            <tr v-if="!table.length && page !== 1">
              <td colspan="5" class="px-4 py-6 text-center text-arena-soft">
                Cette page est vide.
              </td>
            </tr>
          </tbody>
          <!-- Joueur connecté hors de la page affichée -->
          <tfoot v-if="pinned" id="leaderboard-me">
            <tr class="border-t-2 border-dashed border-arena-primary/40">
              <td
                colspan="5"
                class="px-4 pt-2 text-[11px] uppercase tracking-widest text-arena-primary"
              >
                Votre position
              </td>
            </tr>
            <tr class="bg-arena-primary/15 text-white font-semibold">
              <td class="px-4 py-2.5 font-mono">{{ pinned.rank }}</td>
              <td class="px-4 py-2.5">
                {{ pinned.username }}
                <span class="text-xs text-arena-primary">(vous)</span>
              </td>
              <td class="px-4 py-2.5 text-right font-mono">
                {{ pinned.elo_rank }}
              </td>
              <td class="px-4 py-2.5 text-right font-mono hidden sm:table-cell">
                {{ pinned.wins }} / {{ pinned.losses }} / {{ pinned.draws }}
              </td>
              <td class="px-4 py-2.5 text-right font-mono">
                {{ formatWinRate(pinned.win_rate) }}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      <!-- Pagination -->
      <nav
        v-if="pagination.totalPages > 1"
        id="leaderboard-pagination"
        aria-label="Pages du classement"
        class="flex flex-wrap items-center justify-center gap-1"
      >
        <button
          type="button"
          class="px-3 py-1.5 rounded-lg text-sm text-slate-200 bg-arena-deep hover:bg-arena-surface border border-arena-soft/20 disabled:opacity-40 disabled:cursor-not-allowed"
          :disabled="page <= 1"
          @click="goTo(page - 1)"
        >
          ‹ Précédent
        </button>
        <template v-for="(item, i) in pages" :key="`${item}-${i}`">
          <span v-if="item === '…'" class="px-2 text-arena-soft">…</span>
          <button
            v-else
            type="button"
            class="min-w-9 px-3 py-1.5 rounded-lg text-sm font-mono border transition-colors"
            :class="
              item === page
                ? 'bg-arena-primary text-arena-bg border-arena-primary font-bold'
                : 'text-slate-200 bg-arena-deep hover:bg-arena-surface border-arena-soft/20'
            "
            :aria-current="item === page ? 'page' : undefined"
            @click="goTo(item)"
          >
            {{ item }}
          </button>
        </template>
        <button
          type="button"
          class="px-3 py-1.5 rounded-lg text-sm text-slate-200 bg-arena-deep hover:bg-arena-surface border border-arena-soft/20 disabled:opacity-40 disabled:cursor-not-allowed"
          :disabled="page >= pagination.totalPages"
          @click="goTo(page + 1)"
        >
          Suivant ›
        </button>
      </nav>
    </template>
  </div>
</template>
