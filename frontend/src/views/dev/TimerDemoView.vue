<script setup>
/**
 * Page de démonstration du minuteur (#50), disponible uniquement en dev
 * (`/dev/minuteur`) tant que l'écran de match (#101) n'existe pas.
 * Un faux serveur émet des `timer:tick` calculés sur l'heure réelle, comme
 * backend/services/matchTimer.js.
 */
import { onBeforeUnmount, ref } from 'vue';
import CountdownTimer from '../../components/CountdownTimer.vue';

const phases = [
  { phase: 'CODING', roundNumber: 1, totalSeconds: 45 },
  { phase: 'INTERMISSION', roundNumber: 1, totalSeconds: 15 },
  { phase: 'ADAPTATION', roundNumber: 2, totalSeconds: 35 },
];
const handlers = new Set();
const log = ref([]);
let timer = null;

function source(handler) {
  handlers.add(handler);
  return () => handlers.delete(handler);
}

function start({ phase, roundNumber, totalSeconds }) {
  clearInterval(timer);
  const endsAt = Date.now() + totalSeconds * 1000;
  let remaining = totalSeconds;
  const emit = () => {
    const payload = {
      matchId: 1,
      roundNumber,
      phase,
      remainingSeconds: remaining,
      totalSeconds,
      serverTime: new Date().toISOString(),
    };
    handlers.forEach((h) => h(payload));
  };
  emit();
  timer = setInterval(() => {
    remaining = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    emit();
    if (remaining === 0) clearInterval(timer);
  }, 1000);
}

function onExpire(event) {
  log.value.unshift(
    `${new Date().toLocaleTimeString()} : fin de ${event.phase}`
  );
}

onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <div class="py-6 px-4 max-w-xl mx-auto space-y-6">
    <div>
      <h1 class="text-2xl font-extrabold text-white">Démo minuteur (#50)</h1>
      <p class="text-sm text-arena-soft/80 mt-1">
        Page de développement : faux serveur émettant des
        <code class="font-mono">timer:tick</code>.
      </p>
    </div>

    <CountdownTimer :match-id="1" :source="source" @expire="onExpire" />

    <div class="flex flex-wrap gap-2">
      <button
        v-for="p in phases"
        :key="p.phase"
        type="button"
        class="px-3 py-1.5 rounded-md text-xs font-semibold text-slate-200 bg-arena-deep hover:bg-arena-surface border border-arena-soft/20"
        @click="start(p)"
      >
        {{ p.phase }} ({{ p.totalSeconds }} s)
      </button>
    </div>

    <ul class="text-xs font-mono text-arena-soft/80 space-y-1">
      <li v-for="(line, i) in log" :key="i">{{ line }}</li>
    </ul>
  </div>
</template>
