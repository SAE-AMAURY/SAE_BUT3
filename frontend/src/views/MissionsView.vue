<script setup>
/**
 * Missions du joueur (issue #64) : progression vers chaque objectif, statut
 * et classe débloquée, avec mise en avant des déblocages récents.
 */
import { RouterLink } from 'vue-router';
import { useMissions } from '../composables/useMissions.js';
import { RECENT_UNLOCK_DAYS } from '../utils/missions.js';

const { missions, loading, error, summary, unlocks, reload } = useMissions();
</script>

<template>
  <div class="py-6 px-4 sm:px-6 lg:px-8 max-w-4xl mx-auto space-y-6">
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 class="text-2xl sm:text-3xl font-extrabold text-white">Missions</h1>
        <p class="text-sm text-arena-soft">
          Remportez des victoires pour débloquer de nouvelles classes.
        </p>
      </div>
      <p
        v-if="!loading && !error && summary.total"
        id="missions-summary"
        class="text-sm text-arena-soft"
      >
        <span class="font-mono text-xl font-extrabold text-white tabular-nums">
          {{ summary.completed }} / {{ summary.total }}
        </span>
        complétée{{ summary.completed > 1 ? 's' : '' }}
      </p>
    </div>

    <div
      v-if="error"
      role="alert"
      class="rounded-xl border border-arena-coral/40 bg-arena-coral/10 p-4 text-sm text-arena-pink flex flex-wrap items-center justify-between gap-3"
    >
      <span>{{ error }}</span>
      <button
        id="btn-missions-retry"
        type="button"
        class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-arena-coral hover:bg-arena-pink text-arena-bg transition-colors"
        @click="reload"
      >
        Réessayer
      </button>
    </div>

    <div
      v-else-if="loading"
      class="space-y-3"
      aria-busy="true"
      aria-label="Chargement des missions"
    >
      <div
        v-for="n in 2"
        :key="n"
        class="h-32 rounded-2xl bg-arena-deep/80 animate-pulse"
      ></div>
    </div>

    <template v-else>
      <!-- Classes débloquées récemment -->
      <section
        v-if="unlocks.length"
        id="missions-unlocks"
        aria-labelledby="missions-unlocks-title"
        class="rounded-2xl border border-arena-amber/50 bg-arena-amber/10 p-5 flex flex-col sm:flex-row sm:items-center gap-4"
      >
        <div class="flex-1 space-y-2">
          <h2
            id="missions-unlocks-title"
            class="text-sm font-bold uppercase tracking-wider text-arena-amber"
          >
            🔓 Nouvelle{{ unlocks.length > 1 ? 's' : '' }} classe{{
              unlocks.length > 1 ? 's' : ''
            }}
            débloquée{{ unlocks.length > 1 ? 's' : '' }}
          </h2>
          <ul class="flex flex-wrap gap-2">
            <li
              v-for="cls in unlocks"
              :key="cls.id"
              class="px-3 py-1.5 rounded-full border border-arena-amber bg-arena-bg/60 text-sm font-semibold text-white"
            >
              {{ cls.name }}
              <span class="text-xs font-normal text-arena-soft"
                >· {{ cls.completedLabel }}</span
              >
            </li>
          </ul>
          <p class="text-xs text-arena-soft/80">
            Affichées pendant {{ RECENT_UNLOCK_DAYS }} jours après le déblocage.
          </p>
        </div>
        <RouterLink
          id="btn-missions-classes"
          to="/classes"
          class="shrink-0 text-center px-4 py-2.5 rounded-lg font-semibold text-sm bg-arena-amber hover:bg-yellow-300 text-arena-bg transition-colors"
        >
          Choisir ma classe
        </RouterLink>
      </section>

      <p
        v-if="!missions.length"
        class="rounded-2xl border border-arena-soft/20 bg-arena-deep/60 p-6 text-center text-arena-soft"
      >
        Aucune mission disponible pour le moment.
      </p>

      <ul v-else id="missions-list" class="space-y-3">
        <li
          v-for="mission in missions"
          :key="mission.id"
          :data-mission-id="mission.id"
          class="rounded-2xl border p-4 sm:p-5 space-y-3"
          :class="
            mission.completed
              ? 'border-arena-primary/40 bg-arena-primary/5'
              : 'border-arena-soft/20 bg-arena-deep/80'
          "
        >
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div class="min-w-0 space-y-1">
              <p class="font-bold text-white">{{ mission.description }}</p>
              <p v-if="mission.conditionLabel" class="text-xs text-arena-soft">
                {{ mission.conditionLabel }}
              </p>
            </div>
            <span
              class="shrink-0 px-2.5 py-1 rounded-full border text-xs font-bold"
              :class="
                mission.completed
                  ? 'border-arena-primary/50 bg-arena-primary/15 text-arena-primary'
                  : 'border-arena-soft/30 bg-arena-bg/60 text-arena-soft'
              "
            >
              {{ mission.completed ? '✓ ' : '' }}{{ mission.statusLabel }}
            </span>
          </div>

          <div>
            <div class="flex justify-between text-xs text-arena-soft mb-1">
              <span>{{ mission.progressLabel }}</span>
              <span class="font-mono tabular-nums"
                >{{ mission.percent }} %</span
              >
            </div>
            <div
              role="progressbar"
              :aria-valuenow="mission.current"
              aria-valuemin="0"
              :aria-valuemax="mission.required"
              :aria-label="`Progression : ${mission.progressLabel}`"
              class="h-2.5 rounded-full bg-arena-bg overflow-hidden"
            >
              <div
                class="h-full rounded-full transition-[width] duration-500"
                :class="
                  mission.completed ? 'bg-arena-primary' : 'bg-arena-soft'
                "
                :style="{ width: `${mission.percent}%` }"
              ></div>
            </div>
          </div>

          <div
            v-if="mission.reward"
            class="flex flex-wrap items-center justify-between gap-2 text-sm"
          >
            <p class="text-arena-soft">
              Récompense :
              <span
                class="ml-1 px-2.5 py-0.5 rounded-full border text-xs font-semibold"
                :class="
                  mission.completed
                    ? 'border-arena-primary bg-arena-primary/15 text-arena-primary'
                    : 'border-arena-soft/30 bg-arena-bg/60 text-slate-300'
                "
              >
                {{ mission.completed ? '🔓' : '🔒' }} {{ mission.reward.name }}
              </span>
              <span
                v-if="mission.isRecent"
                class="ml-1 px-2 py-0.5 rounded-full bg-arena-amber text-arena-bg text-[10px] font-black uppercase"
                >Nouveau</span
              >
            </p>
            <p v-if="mission.completedLabel" class="text-xs text-arena-soft/80">
              Complétée le {{ mission.completedLabel }}
            </p>
          </div>
        </li>
      </ul>
    </template>
  </div>
</template>
