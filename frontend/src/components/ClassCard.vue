<script setup>
/**
 * Carte d'une classe de bot (issue #44) : statistiques, compétences,
 * état actif ou verrouillé (cadenas et condition de déblocage).
 */
const props = defineProps({
  card: { type: Object, required: true },
  selecting: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
});
const emit = defineEmits(['select']);

const STAT_BAR = {
  health: 'bg-arena-coral',
  damage: 'bg-arena-amber',
  range: 'bg-arena-primary',
  action_points: 'bg-arena-soft',
};

function choose() {
  if (!props.card.isLocked && !props.card.isSelected && !props.busy) {
    emit('select', props.card);
  }
}
</script>

<template>
  <article
    :data-class-id="card.id"
    class="relative flex flex-col rounded-xl border p-5 shadow-xl transition-all"
    :class="[
      card.isSelected
        ? 'border-arena-primary bg-arena-deep shadow-arena-primary/20 ring-1 ring-arena-primary/60'
        : 'border-arena-soft/20 bg-arena-deep/80',
      card.isLocked
        ? 'opacity-80'
        : 'hover:border-arena-primary/60 hover:-translate-y-0.5',
    ]"
  >
    <!-- En-tête -->
    <header class="flex items-start justify-between gap-3">
      <div>
        <h2
          class="text-xl font-extrabold tracking-wide"
          :class="card.isLocked ? 'text-arena-soft' : 'text-white'"
        >
          {{ card.name }}
        </h2>
        <p class="text-sm text-arena-soft/80 mt-1 leading-snug">
          {{ card.description }}
        </p>
      </div>

      <span
        v-if="card.isSelected"
        class="shrink-0 px-2.5 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider bg-arena-primary text-arena-bg"
      >
        Active
      </span>
      <span
        v-else-if="card.isLocked"
        class="shrink-0 w-9 h-9 rounded-full flex items-center justify-center bg-arena-bg border border-arena-soft/30 text-arena-amber"
        title="Classe verrouillée"
        aria-label="Classe verrouillée"
      >
        <svg
          viewBox="0 0 24 24"
          class="w-4.5 h-4.5"
          fill="none"
          stroke="currentColor"
          stroke-width="2.2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <rect x="4" y="11" width="16" height="10" rx="2" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
      </span>
    </header>

    <!-- Statistiques -->
    <dl class="mt-5 space-y-2.5">
      <div v-for="stat in card.stats" :key="stat.key">
        <div class="flex items-center justify-between text-xs">
          <dt class="text-arena-soft/90">{{ stat.label }}</dt>
          <dd class="font-mono font-semibold text-slate-100">
            {{ stat.value }}
          </dd>
        </div>
        <div class="mt-1 h-1.5 rounded-full bg-arena-bg overflow-hidden">
          <div
            class="h-full rounded-full transition-all"
            :class="STAT_BAR[stat.key]"
            :style="{ width: `${Math.round(stat.ratio * 100)}%` }"
          ></div>
        </div>
      </div>
    </dl>

    <!-- Compétences -->
    <section class="mt-5 flex-1">
      <h3
        class="text-[11px] font-bold uppercase tracking-widest text-arena-soft/80 mb-2"
      >
        Compétences
      </h3>
      <ul class="space-y-1.5">
        <li
          v-for="fn in card.functions"
          :key="fn.name"
          class="flex items-start justify-between gap-3 text-xs"
          :title="fn.description"
        >
          <code class="font-mono text-arena-primary">{{ fn.signature }}</code>
          <span
            class="shrink-0 px-1.5 py-0.5 rounded bg-arena-bg font-mono text-arena-soft"
          >
            {{ fn.apCost }} PA
          </span>
        </li>
        <li v-if="!card.functions.length" class="text-xs text-arena-soft/80">
          Aucune compétence déclarée.
        </li>
      </ul>
    </section>

    <!-- Action -->
    <footer class="mt-5">
      <p
        v-if="card.isLocked"
        class="flex items-start gap-2 px-3 py-2 rounded-lg text-xs bg-arena-amber/10 border border-arena-amber/30 text-arena-amber"
      >
        <span aria-hidden="true">🔒</span>
        <span>{{ card.unlockHint }}</span>
      </p>
      <button
        v-else
        type="button"
        class="w-full px-4 py-2 rounded-lg font-semibold text-sm transition-all disabled:cursor-not-allowed"
        :class="
          card.isSelected
            ? 'bg-arena-primary/15 text-arena-primary border border-arena-primary/40'
            : 'bg-gradient-to-r from-arena-primary to-arena-soft text-arena-bg shadow-md shadow-arena-primary/20 hover:from-arena-soft hover:to-arena-primary disabled:opacity-50'
        "
        :disabled="card.isSelected || busy"
        :aria-pressed="card.isSelected"
        @click="choose"
      >
        <template v-if="card.isSelected">Classe active</template>
        <template v-else-if="selecting">Enregistrement…</template>
        <template v-else>Choisir {{ card.name }}</template>
      </button>
    </footer>
  </article>
</template>
