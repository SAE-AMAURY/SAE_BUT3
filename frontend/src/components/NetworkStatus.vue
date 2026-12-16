<script setup>
/** Voyant de connexion au serveur de jeu temps réel (issue #49). */
import { useSocket } from '../composables/useSocket.js';

const { network, retry } = useSocket();

const TONES = {
  ok: {
    dot: 'bg-arena-primary',
    text: 'text-arena-primary',
    box: 'border-arena-primary/30 bg-arena-primary/10',
  },
  pending: {
    dot: 'bg-arena-amber animate-pulse',
    text: 'text-arena-amber',
    box: 'border-arena-amber/30 bg-arena-amber/10',
  },
  error: {
    dot: 'bg-arena-coral',
    text: 'text-arena-pink',
    box: 'border-arena-coral/40 bg-arena-coral/10',
  },
};
</script>

<template>
  <div
    v-if="network.visible"
    id="network-status"
    role="status"
    aria-live="polite"
    :title="network.detail ?? 'Serveur de jeu temps réel'"
    class="flex items-center gap-2 px-2.5 py-1 rounded-full border text-xs font-medium"
    :class="[TONES[network.tone].box, TONES[network.tone].text]"
  >
    <span
      class="w-2 h-2 rounded-full shrink-0"
      :class="TONES[network.tone].dot"
      aria-hidden="true"
    ></span>
    <span class="hidden sm:inline">{{ network.label }}</span>
    <span class="sr-only sm:hidden">{{ network.label }}</span>
    <button
      v-if="network.canRetry"
      type="button"
      class="ml-1 underline underline-offset-2 hover:text-white"
      @click="retry"
    >
      Réessayer
    </button>
  </div>
</template>
