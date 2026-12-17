<script setup>
/**
 * Match live (issues #45 et #101) : bandeau adversaire / score, minuteur,
 * éditeur avec « Valider / Prêt » (verrouillé après envoi ou fin du temps),
 * replay de la manche jouée et écran de fin de partie.
 * En adaptation (#54), l'éditeur reprend le script retenu à la manche précédente.
 */
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import CountdownTimer from '../components/CountdownTimer.vue';
import MatchBanner from '../components/MatchBanner.vue';
import MatchEndScreen from '../components/MatchEndScreen.vue';
import RoundIntermission from '../components/RoundIntermission.vue';
import { useAuth } from '../composables/useAuth.js';
import { useLiveMatch } from '../composables/useLiveMatch.js';
import { useReplayPlayer } from '../composables/useReplayPlayer.js';
import { DEFAULT_GRID, drawArena } from '../utils/arenaRenderer.js';
import { STARTER_SCRIPT } from '../utils/botTemplates.js';
import { MATCH_PHASE, canRestorePreviousCode } from '../utils/liveMatch.js';
import { createTrainingApi } from '../utils/trainingApi.js';
const CodeEditor = defineAsyncComponent(
  () => import('../components/CodeEditor.vue')
);

const ARENA_WIDTH = 800;
const ARENA_HEIGHT = 450;
const ROUND_OUTCOMES = {
  won: { label: 'gagnée', class: 'text-arena-primary' },
  lost: { label: 'perdue', class: 'text-arena-coral' },
  draw: { label: 'nulle', class: 'text-arena-amber' },
};

const route = useRoute();
const router = useRouter();
const { token, currentUser } = useAuth();
// Un changement de match passe par /arena : l'identifiant est lu une fois.
const matchId = Number(route.params.matchId);

const botCode = ref(STARTER_SCRIPT);
// Le script chargé (brouillon ou dernier envoi) n'écrase jamais une frappe.
let codeTouched = false;
let loadedCode = STARTER_SCRIPT;

const { state, view, summary, intermission, submit } = useLiveMatch({
  matchId,
  getCode: () => botCode.value,
});

const isOver = computed(() =>
  [MATCH_PHASE.FINISHED, MATCH_PHASE.CANCELLED, MATCH_PHASE.NOT_FOUND].includes(
    state.value.phase
  )
);
// Pendant l'intermède, le décompte est affiché dans son propre écran (#53).
const showTimer = computed(
  () =>
    !isOver.value &&
    !intermission.value &&
    state.value.phase !== MATCH_PHASE.PREPARING
);
const submitLabel = computed(() => {
  if (state.value.submitting) return 'Envoi…';
  if (state.value.locked) return '✔ Prêt';
  return 'Valider / Prêt';
});

/* ---------- Éditeur ---------- */

function setCode(code) {
  if (!code || codeTouched) return;
  loadedCode = code;
  botCode.value = code;
}

watch(botCode, (value) => {
  if (value !== loadedCode) codeTouched = true;
});

function forceCode(code) {
  loadedCode = code;
  codeTouched = false;
  botCode.value = code;
}

// Début de l'adaptation (#54) : l'éditeur contient exactement le script
// retenu par le serveur, même si le joueur avait tapé depuis sa validation.
watch(
  () => state.value.codeInjection,
  (injection) => {
    if (injection) forceCode(injection.code);
  }
);

const canRestore = computed(() =>
  canRestorePreviousCode(state.value, botCode.value)
);

function restorePreviousCode() {
  if (canRestore.value) forceCode(state.value.previousRoundCode);
}

// Après un rechargement, le serveur renvoie le dernier script soumis.
watch(
  () => state.value.lastCode,
  (code) => setCode(code)
);

onMounted(async () => {
  try {
    const api = createTrainingApi({ getToken: () => token.value });
    const saved = await api.loadLatestScript();
    if (!state.value.lastCode) setCode(saved);
  } catch {
    // Pas de script sauvegardé : le modèle de départ reste affiché.
  }
});

/* ---------- Replay de la manche jouée ---------- */

const canvasRef = ref(null);
const replaySection = ref(null);
const { replay, scene, isPlaying, load, toggle, reset } = useReplayPlayer();
const grid = computed(() => replay.value?.grid ?? DEFAULT_GRID);
const lastRoundOutcome = computed(
  () => ROUND_OUTCOMES[state.value.lastRound?.outcome] ?? null
);

function renderArena() {
  const ctx = canvasRef.value?.getContext('2d');
  if (ctx) drawArena(ctx, ARENA_WIDTH, ARENA_HEIGHT, grid.value, scene.value);
}

watch(
  () => state.value.lastRound,
  (round) => {
    if (!round?.replayLog || !load(round.replayLog)) return;
    if (!isPlaying.value) toggle();
  }
);
watch(scene, renderArena);

/** « Revoir le replay » de l'intermède : relance la manche depuis le début. */
function replayRound() {
  reset();
  if (!isPlaying.value) toggle();
  replaySection.value?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
onMounted(renderArena);

/* ---------- Fin de partie ---------- */

function playAgain() {
  router.push({ name: 'Arena', query: { rejouer: '1' } });
}
</script>

<template>
  <div class="py-6 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto space-y-6">
    <div class="flex items-center justify-between gap-4">
      <h1 class="text-2xl sm:text-3xl font-extrabold text-white">
        Match #{{ matchId }}
      </h1>
      <RouterLink
        v-if="isOver"
        to="/arena"
        class="px-4 py-2 rounded-lg font-semibold text-sm bg-arena-deep hover:bg-arena-surface text-slate-200 border border-arena-soft/20 transition-colors"
      >
        Retour à l’arène
      </RouterLink>
    </div>

    <MatchBanner
      :state="state"
      :view="view"
      :username="currentUser?.username ?? 'Vous'"
    />

    <MatchEndScreen v-if="summary" :summary="summary" @replay="playAgain" />

    <div
      v-else-if="isOver"
      class="rounded-xl border border-arena-coral/40 bg-arena-coral/10 p-4 text-sm text-arena-pink space-y-3"
      role="alert"
    >
      <p>{{ state.error ?? 'Le match s’est interrompu.' }}</p>
      <button
        type="button"
        class="px-4 py-2 rounded-lg font-semibold text-sm bg-arena-coral hover:bg-arena-pink text-arena-bg transition-colors"
        @click="playAgain"
      >
        Relancer une recherche
      </button>
    </div>

    <RoundIntermission
      v-if="intermission"
      :intermission="intermission"
      :match-id="matchId"
      @replay="replayRound"
    />

    <CountdownTimer v-if="showTimer" :match-id="matchId" />

    <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <!-- Éditeur et bouton « Valider / Prêt » -->
      <section
        class="rounded-xl border border-arena-soft/20 bg-arena-bg overflow-hidden shadow-inner"
        aria-label="Script de combat"
      >
        <div
          class="flex items-center justify-between gap-3 px-3 py-2 border-b border-arena-soft/20 bg-arena-deep/60"
        >
          <h2 class="text-sm font-bold text-slate-200 flex items-center gap-2">
            <span
              class="w-2 h-2 rounded-full"
              :class="
                view.editorReadOnly ? 'bg-arena-soft' : 'bg-arena-primary'
              "
            ></span>
            Script de combat
            <span
              v-if="view.editorReadOnly && !isOver"
              class="text-[11px] font-normal text-arena-soft"
              >🔒 lecture seule</span
            >
          </h2>
          <div class="flex items-center gap-2">
            <button
              v-if="state.previousRoundCode"
              id="btn-match-restore"
              type="button"
              :disabled="!canRestore"
              title="Remplace le script actuel par celui retenu à la manche précédente"
              class="px-3 py-1.5 rounded-md text-xs font-semibold text-slate-200 bg-arena-bg hover:bg-arena-surface border border-arena-soft/20 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              @click="restorePreviousCode"
            >
              ↺ Rétablir le code du round précédent
            </button>
            <button
              id="btn-match-submit"
              type="button"
              :disabled="!view.canSubmit"
              class="px-4 py-1.5 rounded-md text-sm font-bold transition-colors disabled:cursor-not-allowed"
              :class="
                state.locked
                  ? 'bg-arena-primary/20 text-arena-primary border border-arena-primary/40'
                  : 'bg-arena-primary hover:bg-arena-soft text-arena-bg disabled:opacity-50'
              "
              @click="submit"
            >
              {{ submitLabel }}
            </button>
          </div>
        </div>
        <div class="h-96">
          <CodeEditor
            v-model="botCode"
            language="python"
            :read-only="view.editorReadOnly"
          />
        </div>
        <p
          v-if="state.error && !isOver"
          role="alert"
          class="px-3 py-2 text-xs text-arena-pink border-t border-arena-soft/20"
        >
          {{ state.error }}
        </p>
      </section>

      <!-- Replay de la dernière manche -->
      <section
        ref="replaySection"
        class="rounded-xl border border-arena-soft/20 bg-arena-deep/80 p-4 space-y-3"
        aria-label="Replay de la manche"
      >
        <h2 class="text-sm font-bold text-slate-200">
          <template v-if="state.lastRound">
            Replay de la manche {{ state.lastRound.roundNumber }} :
            <span :class="lastRoundOutcome?.class">{{
              lastRoundOutcome?.label
            }}</span>
          </template>
          <template v-else>Arène</template>
        </h2>
        <canvas
          ref="canvasRef"
          :width="ARENA_WIDTH"
          :height="ARENA_HEIGHT"
          class="w-full h-auto rounded-lg border border-arena-soft/20 bg-arena-bg"
          aria-label="Plateau de combat"
        ></canvas>
        <p v-if="!state.lastRound" class="text-xs text-arena-soft/80">
          Le replay de chaque manche s’affichera ici après la simulation.
        </p>
        <button
          v-else
          type="button"
          class="px-3 py-1.5 rounded-md text-xs font-semibold text-slate-200 bg-arena-bg hover:bg-arena-surface border border-arena-soft/20 transition-colors"
          @click="toggle"
        >
          {{ isPlaying ? '❚❚ Pause' : '▶ Lecture' }}
        </button>
      </section>
    </div>
  </div>
</template>
