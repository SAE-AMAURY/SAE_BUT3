<script setup>
import { RouterLink } from 'vue-router';
import ClassCard from '../components/ClassCard.vue';
import { useClasses } from '../composables/useClasses.js';

const {
  cards,
  selectedCard,
  loading,
  error,
  notice,
  selectingId,
  load,
  select,
} = useClasses();
</script>

<template>
  <div class="py-6 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto space-y-6">
    <!-- En-tête -->
    <div
      class="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-4 border-b border-arena-soft/20"
    >
      <div>
        <h1
          class="text-2xl sm:text-3xl font-extrabold text-white flex items-center gap-3"
        >
          <span
            class="inline-block w-3 h-3 rounded-full bg-arena-primary"
          ></span>
          Sélection de classe
        </h1>
        <p class="text-sm text-arena-soft/80 mt-1">
          Choisissez le châssis de votre bot avant d'entrer dans l'arène.
        </p>
      </div>

      <div class="flex items-center gap-3">
        <span
          id="active-class"
          class="text-sm text-arena-soft px-3 py-2 rounded-lg bg-arena-deep border border-arena-soft/20"
        >
          Classe active :
          <span class="font-semibold text-arena-primary">{{
            selectedCard?.name ?? 'aucune'
          }}</span>
        </span>
        <RouterLink
          to="/arena"
          class="px-4 py-2 rounded-lg font-semibold text-sm bg-arena-deep hover:bg-arena-surface text-slate-200 border border-arena-soft/20 transition-all"
        >
          Aller à l'arène →
        </RouterLink>
      </div>
    </div>

    <!-- Messages -->
    <div
      v-if="error"
      role="alert"
      class="flex items-center justify-between gap-4 px-4 py-3 rounded-lg text-sm bg-arena-coral/10 border border-arena-coral/40 text-arena-pink"
    >
      <span>{{ error }}</span>
      <button
        v-if="!cards.length"
        type="button"
        class="px-3 py-1 rounded-md text-xs font-semibold bg-arena-deep border border-arena-soft/20 text-slate-200 hover:bg-arena-surface"
        @click="load"
      >
        Réessayer
      </button>
    </div>
    <p
      v-if="notice"
      role="status"
      class="px-4 py-3 rounded-lg text-sm bg-arena-primary/10 border border-arena-primary/40 text-arena-primary"
    >
      {{ notice }}
    </p>

    <!-- Chargement -->
    <div
      v-if="loading"
      class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6"
      aria-busy="true"
    >
      <div
        v-for="n in 3"
        :key="n"
        class="h-96 rounded-xl bg-arena-deep/80 border border-arena-soft/10 animate-pulse"
      ></div>
    </div>

    <!-- Cartes -->
    <div
      v-else-if="cards.length"
      class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6"
    >
      <ClassCard
        v-for="card in cards"
        :key="card.id"
        :card="card"
        :selecting="selectingId === card.id"
        :busy="selectingId !== null"
        @select="select"
      />
    </div>

    <p v-else-if="!error" class="text-sm text-arena-soft/80">
      Aucune classe disponible pour le moment.
    </p>
  </div>
</template>
