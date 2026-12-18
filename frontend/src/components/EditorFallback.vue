<script setup>
/**
 * Affiché à la place de l'éditeur Monaco pendant son chargement à la demande,
 * ou si ce chargement échoue (réseau coupé, nouvelle version déployée) (#68).
 */
defineProps({
  failed: { type: Boolean, default: false },
});

function reloadPage() {
  window.location.reload();
}
</script>

<template>
  <div
    v-if="failed"
    role="alert"
    class="h-full flex flex-col items-center justify-center gap-3 p-4 text-center text-sm text-arena-pink"
  >
    <p>L’éditeur de code n’a pas pu être chargé.</p>
    <button
      type="button"
      class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-arena-coral hover:bg-arena-pink text-arena-bg transition-colors"
      @click="reloadPage"
    >
      Recharger la page
    </button>
  </div>
  <div
    v-else
    class="h-full flex items-center justify-center text-sm text-arena-soft/80 animate-pulse"
    aria-busy="true"
  >
    Chargement de l’éditeur…
  </div>
</template>
