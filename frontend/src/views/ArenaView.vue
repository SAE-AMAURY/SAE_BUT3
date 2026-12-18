<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import MatchmakingModal from '../components/MatchmakingModal.vue';
import { useClasses } from '../composables/useClasses.js';
import { useMatchmaking } from '../composables/useMatchmaking.js';
import { useMatchReplay } from '../composables/useMatchReplay.js';
import { useSocket } from '../composables/useSocket.js';
import { useScripts } from '../composables/useScripts.js';
import { useReplayPlayer } from '../composables/useReplayPlayer.js';
import { useTraining } from '../composables/useTraining.js';
import { BOT_API_REFERENCE, STARTER_SCRIPT } from '../utils/botTemplates.js';
import { DEFAULT_GRID, botColor, drawArena } from '../utils/arenaRenderer.js';
import demoReplay from '../assets/replays/demo-match.json';
import { LazyCodeEditor as CodeEditor } from '../components/LazyCodeEditor.js';

const { saveScript } = useScripts();
const router = useRouter();
const { connected } = useSocket();
const { selectedCard, loading: classLoading } = useClasses();
const {
  state: queueState,
  elapsed: queueElapsed,
  join: joinQueue,
  cancel: cancelQueue,
  retry: retryQueue,
} = useMatchmaking({
  // Bascule immédiate vers l'interface de match live.
  onMatchFound: (match) =>
    router.push({ name: 'Match', params: { matchId: match.matchId } }),
});
const canSearchMatch = computed(
  () => Boolean(selectedCard.value) && connected.value
);

// « Rejouer » depuis l'écran de fin (#101) : relance la recherche dès que
// la classe et la connexion sont prêtes.
const route = useRoute();
watch(
  [() => route.query.rejouer, canSearchMatch],
  ([rejouer, ready]) => {
    if (!rejouer || !ready) return;
    router.replace({ query: {} });
    joinQueue(selectedCard.value.id);
  },
  { immediate: true }
);
const canvasRef = ref(null);
const fileInputRef = ref(null);
const arenaWidth = 800;
const arenaHeight = 450;
const speeds = [0.5, 1, 2, 4];
const saveState = ref('idle');
const saveMessage = ref('');
let canvasResizeObserver;
const botCode = ref(STARTER_SCRIPT);

const {
  opponents,
  opponentId,
  opponent,
  running: soloRunning,
  error: soloError,
  outcome: soloOutcome,
  mode: soloMode,
  loadLatestScript,
  runSolo,
} = useTraining();

const {
  replay,
  error: replayError,
  index,
  isPlaying,
  isFinished,
  speed,
  currentFrame,
  scene,
  journal,
  load,
  setSpeed,
  toggle,
  reset,
  stepForward,
  stepBack,
  nextTurn,
  previousTurn,
} = useReplayPlayer();

/** Charge un log et lance la lecture (replay d'un match passé, #63). */
function loadAndPlay(log) {
  const ok = load(log);
  if (ok && !isPlaying.value) toggle();
  return ok;
}

// Replay d'un match passé depuis le profil : /arena?match=12&round=2 (#63).
const matchReplay = useMatchReplay({
  load: loadAndPlay,
  onExit: () => load(demoReplay),
});
const ROUND_OUTCOME_LABELS = {
  won: 'gagnée',
  lost: 'perdue',
  draw: 'nulle',
};

// Match de démo affiché tant qu'aucun entraînement solo ni replay n'est lancé.
if (!matchReplay.active.value) load(demoReplay);

const grid = computed(() => replay.value?.grid ?? DEFAULT_GRID);
const totalActions = computed(() =>
  replay.value ? replay.value.frames.length - 1 : 0
);
const bots = computed(() => scene.value?.bots ?? []);
const replayControls = [
  {
    id: 'btn-replay-prev-turn',
    label: '⏮',
    title: 'Tour précédent',
    action: previousTurn,
  },
  {
    id: 'btn-replay-prev',
    label: '◀',
    title: 'Action précédente',
    action: stepBack,
  },
  {
    id: 'btn-replay-next',
    label: '▶',
    title: 'Action suivante',
    action: stepForward,
  },
  {
    id: 'btn-replay-next-turn',
    label: '⏭',
    title: 'Tour suivant',
    action: nextTurn,
  },
];
/** Largeur d'une jauge en %, bornée à [0, 100] même si PV < 0 ou max à 0. */
function barPercent(value, max) {
  if (!max) return 0;
  return Math.min(100, Math.max(0, (value / max) * 100));
}

const statusLabel = computed(() => {
  if (isFinished.value) return 'Match terminé';
  if (isPlaying.value) return `Lecture en cours (x${speed.value})`;
  return 'En pause';
});

onMounted(() => {
  restoreLatestScript();

  const canvas = canvasRef.value;
  if (!canvas) return;

  drawResponsiveArena();
  canvasResizeObserver = new ResizeObserver(drawResponsiveArena);
  canvasResizeObserver.observe(canvas);
});

onBeforeUnmount(() => canvasResizeObserver?.disconnect());

watch(scene, () => renderArena());

function drawResponsiveArena() {
  const canvas = canvasRef.value;
  if (!canvas) return;

  const ctx = canvas.getContext('2d');
  const displayWidth = canvas.clientWidth;
  const displayHeight = canvas.clientHeight;
  if (!ctx || !displayWidth || !displayHeight) return;

  const pixelRatio = window.devicePixelRatio || 1;
  canvas.width = Math.round(displayWidth * pixelRatio);
  canvas.height = Math.round(displayHeight * pixelRatio);
  ctx.setTransform(
    (displayWidth / arenaWidth) * pixelRatio,
    0,
    0,
    (displayHeight / arenaHeight) * pixelRatio,
    0,
    0
  );

  renderArena();
}

function renderArena() {
  const ctx = canvasRef.value?.getContext('2d');
  if (!ctx) return;
  drawArena(ctx, arenaWidth, arenaHeight, grid.value, scene.value);
}

async function handleReplayFile(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  load(await file.text());
  event.target.value = '';
}

/** Recharge le dernier script sauvegardé, sauf si le joueur a déjà tapé. */
async function restoreLatestScript() {
  try {
    const saved = await loadLatestScript();
    if (saved && botCode.value === STARTER_SCRIPT) {
      botCode.value = saved;
      saveMessage.value = 'Dernier script sauvegardé chargé.';
    }
  } catch (error) {
    saveState.value = 'error';
    saveMessage.value = `Script sauvegardé indisponible : ${error.message}`;
  }
}

async function handleRunSolo() {
  const log = await runSolo(botCode.value);
  if (!log || !load(log)) return;
  if (!isPlaying.value) toggle();
}

async function handleSaveCode() {
  saveState.value = 'saving';
  saveMessage.value = '';

  try {
    await saveScript(botCode.value);
    saveState.value = 'saved';
    saveMessage.value = 'Code enregistré.';
  } catch (error) {
    saveState.value = 'error';
    saveMessage.value = error.message || "Impossible d'enregistrer le code.";
  }
}
</script>

<template>
  <div class="py-6 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto space-y-6">
    <!-- Header -->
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
          Ar&egrave;ne de Combat 2D
        </h1>
        <p class="text-sm text-arena-soft/80 mt-1">
          Visualisation temps r&eacute;el des affrontements algorithmiques
        </p>
      </div>

      <!-- Controls -->
      <div class="flex flex-wrap items-center gap-3">
        <button
          id="btn-find-match"
          type="button"
          @click="joinQueue(selectedCard?.id)"
          :disabled="!canSearchMatch || queueState.open"
          :title="
            connected ? undefined : 'Serveur de jeu hors ligne pour le moment'
          "
          class="px-4 py-2 rounded-lg font-semibold text-sm bg-arena-coral hover:bg-arena-pink text-arena-bg transition-all disabled:opacity-50"
        >
          &#9876; Trouver un match
        </button>
        <RouterLink
          v-if="!classLoading && !selectedCard"
          to="/classes"
          class="text-xs text-arena-amber underline underline-offset-2"
        >
          Choisissez une classe pour jouer en ligne
        </RouterLink>
        <button
          id="btn-arena-toggle"
          @click="toggle"
          :disabled="!replay"
          class="px-4 py-2 rounded-lg font-semibold text-sm transition-all disabled:opacity-50"
          :class="
            isPlaying
              ? 'bg-arena-amber hover:bg-arena-amber/80 text-arena-bg'
              : 'bg-arena-primary hover:bg-arena-soft text-arena-bg'
          "
        >
          {{
            isPlaying
              ? '&#10074;&#10074; Pause'
              : isFinished
                ? '&#8635; Rejouer'
                : '&#9654; D&eacute;marrer'
          }}
        </button>
        <button
          id="btn-arena-reset"
          @click="reset"
          class="px-4 py-2 rounded-lg font-semibold text-sm bg-arena-deep hover:bg-arena-surface text-slate-200 border border-arena-soft/20 transition-all"
        >
          &#8635; R&eacute;initialiser
        </button>
      </div>
    </div>

    <MatchmakingModal
      :state="queueState"
      :elapsed="queueElapsed"
      :class-name="selectedCard?.name ?? ''"
      @cancel="cancelQueue"
      @retry="retryQueue"
    />

    <!-- Replay d'un match passé (#63) -->
    <section
      v-if="matchReplay.active.value"
      id="match-replay-banner"
      aria-label="Replay d'un match passé"
      class="rounded-xl border border-arena-primary/40 bg-arena-primary/10 px-4 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3"
    >
      <div class="text-sm">
        <p class="font-bold text-white">
          Replay du match #{{ matchReplay.matchId.value }}
          <template v-if="matchReplay.current.value">
            · Manche {{ matchReplay.current.value.roundNumber }}
            <span class="font-normal text-arena-soft"
              >({{
                ROUND_OUTCOME_LABELS[matchReplay.current.value.outcome]
              }})</span
            >
          </template>
        </p>
        <p
          v-if="matchReplay.loading.value"
          class="text-xs text-arena-soft"
          aria-live="polite"
        >
          Chargement des manches…
        </p>
        <p
          v-else-if="matchReplay.error.value"
          role="alert"
          class="text-xs text-arena-pink"
        >
          {{ matchReplay.error.value }}
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button
          v-for="round in matchReplay.rounds.value"
          :key="round.roundNumber"
          type="button"
          class="px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors"
          :class="
            round.roundNumber === matchReplay.current.value?.roundNumber
              ? 'bg-arena-primary text-arena-bg border-arena-primary'
              : 'bg-arena-deep text-slate-200 border-arena-soft/20 hover:bg-arena-surface'
          "
          :aria-pressed="
            round.roundNumber === matchReplay.current.value?.roundNumber
          "
          @click="matchReplay.selectRound(round.roundNumber)"
        >
          Manche {{ round.roundNumber }}
        </button>
        <RouterLink
          to="/profile"
          class="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-200 bg-arena-deep hover:bg-arena-surface border border-arena-soft/20 transition-colors"
        >
          ← Profil
        </RouterLink>
        <button
          type="button"
          class="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-200 bg-arena-deep hover:bg-arena-surface border border-arena-soft/20 transition-colors"
          @click="matchReplay.exit"
        >
          Quitter le replay
        </button>
      </div>
    </section>

    <!-- Arena Grid Layout -->
    <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <!-- Canvas Area (2 cols) -->
      <div
        class="lg:col-span-2 bg-arena-deep/80 border border-arena-soft/20 rounded-xl p-4 shadow-xl flex flex-col items-center"
      >
        <canvas
          ref="canvasRef"
          :width="arenaWidth"
          :height="arenaHeight"
          id="arena-canvas"
          :aria-label="`Plateau tactique de ${grid.width} colonnes et ${grid.height} lignes`"
          class="w-full max-w-full h-auto rounded-lg border border-arena-soft/20 shadow-inner bg-arena-bg"
        >
          Votre navigateur ne prend pas en charge l’élément Canvas.
        </canvas>

        <div
          class="w-full flex items-center justify-between text-xs text-arena-soft/80 mt-3 px-1"
        >
          <span
            >Plateau : {{ grid.width }} × {{ grid.height }} cases<template
              v-if="replay"
            >
              · {{ replay.matchId }}</template
            ></span
          >
          <span class="flex items-center gap-1.5">
            <span
              class="w-2 h-2 rounded-full"
              :class="
                isPlaying
                  ? 'bg-arena-primary animate-pulse'
                  : 'bg-arena-soft/40'
              "
            ></span>
            {{ statusLabel }}
          </span>
        </div>

        <!-- Replay controls -->
        <div
          class="w-full flex flex-wrap items-center justify-between gap-3 mt-3 px-3 py-2 rounded-lg bg-arena-bg/60 border border-arena-soft/20"
        >
          <div class="flex items-center gap-1">
            <button
              v-for="ctrl in replayControls"
              :key="ctrl.id"
              :id="ctrl.id"
              type="button"
              :title="ctrl.title"
              :aria-label="ctrl.title"
              :disabled="!replay"
              @click="ctrl.action()"
              class="w-8 h-8 rounded-md text-sm text-slate-200 bg-arena-deep hover:bg-arena-surface border border-arena-soft/20 disabled:opacity-50 transition-colors"
            >
              {{ ctrl.label }}
            </button>
          </div>

          <span class="text-xs text-arena-soft/80 font-mono">
            <template v-if="currentFrame">
              Action {{ index }} / {{ totalActions }}
              <template v-if="currentFrame.round">
                · Round {{ currentFrame.round }}</template
              >
            </template>
          </span>

          <div class="flex items-center gap-2">
            <label for="replay-speed" class="text-xs text-arena-soft/80"
              >Vitesse</label
            >
            <select
              id="replay-speed"
              :value="speed"
              @change="setSpeed($event.target.value)"
              class="text-xs bg-arena-deep text-slate-200 border border-arena-soft/20 rounded-md px-2 py-1"
            >
              <option v-for="s in speeds" :key="s" :value="s">x{{ s }}</option>
            </select>
            <button
              id="btn-replay-load"
              type="button"
              @click="fileInputRef?.click()"
              class="px-3 py-1.5 rounded-md text-xs font-semibold text-slate-200 bg-arena-deep hover:bg-arena-surface border border-arena-soft/20 transition-colors"
            >
              Charger un replay
            </button>
            <input
              ref="fileInputRef"
              type="file"
              accept=".json,application/json"
              class="hidden"
              @change="handleReplayFile"
            />
          </div>
        </div>
        <p
          v-if="replayError"
          class="w-full mt-2 text-xs text-arena-pink"
          role="alert"
        >
          {{ replayError }}
        </p>

        <!-- Monaco Editor -->
        <div
          class="w-full mt-4 rounded-lg border border-arena-soft/20 bg-arena-bg overflow-hidden shadow-inner"
        >
          <div
            class="flex items-center justify-between gap-3 px-3 py-2 border-b border-arena-soft/20 bg-arena-deep/60"
          >
            <div class="flex items-center gap-2">
              <span class="w-2 h-2 rounded-full bg-arena-primary"></span>
              <h2 class="text-sm font-bold text-slate-200">Script de combat</h2>
            </div>
            <span
              class="text-[11px] uppercase tracking-wider text-arena-primary bg-arena-primary/10 border border-arena-primary/30 rounded px-2 py-1"
            >
              Python
            </span>
            <button
              id="btn-save-code"
              type="button"
              :disabled="saveState === 'saving'"
              @click="handleSaveCode"
              class="px-3 py-1.5 rounded-md text-xs font-semibold text-arena-bg bg-arena-primary hover:bg-arena-soft disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {{ saveState === 'saving' ? 'Enregistrement...' : 'Enregistrer' }}
            </button>
          </div>

          <div class="h-80">
            <CodeEditor v-model="botCode" language="python" />
          </div>

          <div
            class="flex items-center justify-between px-3 py-2 border-t border-arena-soft/20 bg-arena-deep/60 text-xs text-arena-soft/80"
          >
            <span>Monaco Editor</span>
            <span
              role="status"
              :class="
                saveState === 'error'
                  ? 'text-arena-pink'
                  : saveState === 'saved'
                    ? 'text-arena-primary'
                    : 'text-arena-soft/80'
              "
            >
              {{ saveMessage || 'Prêt à compiler' }}
            </span>
          </div>
        </div>

        <!-- Aide API Bot (#97) -->
        <details
          id="bot-api-help"
          class="w-full mt-4 rounded-lg border border-arena-soft/20 bg-arena-bg/60 group"
        >
          <summary
            class="flex items-center justify-between gap-3 px-3 py-2 cursor-pointer select-none text-sm font-bold text-slate-200"
          >
            <span class="flex items-center gap-2">
              <span class="w-2 h-2 rounded-full bg-arena-amber"></span>
              Aide API Bot
              <code class="font-mono text-xs text-arena-primary font-normal"
                >on_tick(game)</code
              >
            </span>
            <span
              class="text-arena-soft/80 text-xs transition-transform group-open:rotate-180"
              aria-hidden="true"
              >▼</span
            >
          </summary>
          <div class="px-3 pb-3 space-y-4 text-xs">
            <p class="text-arena-soft/90 leading-relaxed">
              Votre script doit définir
              <code class="font-mono text-arena-primary"
                >def on_tick(game):</code
              >. Elle est appelée chaque fois que votre bot doit agir et ne
              réalise
              <strong class="text-slate-200">qu'une action par appel</strong>.
              Chaque bot dispose de points d'action (PA) par round ; les
              distances se comptent en cases.
            </p>
            <section v-for="section in BOT_API_REFERENCE" :key="section.title">
              <h3
                class="text-[11px] font-bold uppercase tracking-widest text-arena-soft/80 mb-1.5"
              >
                {{ section.title }}
              </h3>
              <dl class="space-y-1.5">
                <div
                  v-for="entry in section.entries"
                  :key="entry.name"
                  class="grid sm:grid-cols-[minmax(0,16rem)_1fr] gap-x-3 gap-y-0.5"
                >
                  <dt class="font-mono text-arena-primary break-words">
                    {{ entry.signature }}
                  </dt>
                  <dd class="text-arena-soft/90">{{ entry.description }}</dd>
                </div>
              </dl>
            </section>
          </div>
        </details>
      </div>

      <!-- Status Panel (1 col) -->
      <div class="space-y-4">
        <!-- Entraînement solo (#97) -->
        <div
          class="bg-arena-deep/80 border border-arena-soft/20 rounded-xl p-4 shadow-xl space-y-3"
        >
          <h2
            class="text-sm font-bold uppercase tracking-wider text-arena-soft/80"
          >
            Entra&icirc;nement solo
          </h2>

          <div class="space-y-1">
            <label for="solo-opponent" class="text-xs text-arena-soft/80"
              >Adversaire IA</label
            >
            <select
              id="solo-opponent"
              v-model="opponentId"
              :disabled="soloRunning"
              class="w-full text-sm bg-arena-bg text-slate-200 border border-arena-soft/20 rounded-md px-2 py-1.5"
            >
              <option v-for="ia in opponents" :key="ia.id" :value="ia.id">
                {{ ia.name }} ({{ ia.class }})
              </option>
            </select>
            <p class="text-xs text-arena-soft/80">{{ opponent.description }}</p>
          </div>

          <button
            id="btn-run-solo"
            type="button"
            :disabled="soloRunning"
            @click="handleRunSolo"
            class="w-full px-4 py-2 rounded-lg font-semibold text-sm text-arena-bg bg-gradient-to-r from-arena-primary to-arena-soft hover:from-arena-soft hover:to-arena-primary shadow-md shadow-arena-primary/20 disabled:opacity-50 disabled:cursor-wait transition-all"
          >
            {{ soloRunning ? 'Simulation en cours…' : '▶ Tester en solo' }}
          </button>

          <p
            v-if="soloError"
            role="alert"
            class="px-3 py-2 rounded-lg text-xs bg-arena-coral/10 border border-arena-coral/40 text-arena-pink"
          >
            {{ soloError }}
          </p>
          <div
            v-else-if="soloOutcome"
            role="status"
            class="px-3 py-2 rounded-lg text-xs border"
            :class="{
              'bg-arena-primary/10 border-arena-primary/40 text-arena-primary':
                soloOutcome.tone === 'win',
              'bg-arena-coral/10 border-arena-coral/40 text-arena-pink':
                soloOutcome.tone === 'loss',
              'bg-arena-amber/10 border-arena-amber/40 text-arena-amber':
                soloOutcome.tone === 'draw',
            }"
          >
            <p class="font-bold text-sm">{{ soloOutcome.title }}</p>
            <p v-if="soloOutcome.detail">{{ soloOutcome.detail }}</p>
          </div>
          <p
            v-if="soloMode === 'internal'"
            class="text-[11px] leading-snug text-arena-soft/80"
          >
            Moteur interne : la strat&eacute;gie est d&eacute;duite des
            mots-cl&eacute;s de votre script (attaque, fuite, attente). Le code
            Python est r&eacute;ellement ex&eacute;cut&eacute; quand la sandbox
            Docker est activ&eacute;e.
          </p>
        </div>

        <!-- Bot Cards -->
        <div
          class="bg-arena-deep/80 border border-arena-soft/20 rounded-xl p-4 shadow-xl space-y-4"
        >
          <h2
            class="text-sm font-bold uppercase tracking-wider text-arena-soft/80"
          >
            Bots engag&eacute;s
          </h2>

          <div
            v-for="bot in bots"
            :key="bot.id"
            class="p-3 rounded-lg bg-arena-bg/60 border border-arena-soft/20 space-y-2"
          >
            <div class="flex items-center justify-between">
              <span
                class="font-bold text-sm text-white"
                :style="{ color: botColor(bot.slot) }"
                >{{ bot.name }}</span
              >
              <span
                class="text-xs px-2 py-0.5 rounded bg-arena-surface text-arena-soft font-medium"
                >{{ bot.class }}</span
              >
            </div>

            <!-- Health Bar -->
            <div class="space-y-1">
              <div class="flex justify-between text-xs text-arena-soft/80">
                <span>Sant&eacute;</span>
                <span>{{ Math.round(bot.hp) }} / {{ bot.maxHp }}</span>
              </div>
              <div
                class="w-full bg-arena-surface h-2 rounded-full overflow-hidden"
              >
                <div
                  class="bg-arena-coral h-full rounded-full transition-all duration-300"
                  :style="{ width: `${barPercent(bot.hp, bot.maxHp)}%` }"
                ></div>
              </div>
            </div>

            <!-- Action Points Bar -->
            <div class="space-y-1">
              <div class="flex justify-between text-xs text-arena-soft/80">
                <span>Points d&rsquo;action</span>
                <span>{{ bot.ap }} / {{ bot.maxAp }}</span>
              </div>
              <div
                class="w-full bg-arena-surface h-1.5 rounded-full overflow-hidden"
              >
                <div
                  class="bg-arena-primary h-full rounded-full transition-all duration-300"
                  :style="{ width: `${barPercent(bot.ap, bot.maxAp)}%` }"
                ></div>
              </div>
            </div>
          </div>
        </div>

        <!-- Terminal Logs -->
        <div
          class="bg-arena-deep/80 border border-arena-soft/20 rounded-xl p-4 shadow-xl space-y-2"
        >
          <h2
            class="text-sm font-bold uppercase tracking-wider text-arena-soft/80"
          >
            Journal de combat
          </h2>
          <div
            tabindex="0"
            role="region"
            aria-label="Journal de combat"
            class="bg-arena-bg rounded-lg p-3 font-mono text-xs text-arena-soft h-44 overflow-y-auto space-y-1.5 border border-arena-soft/20"
          >
            <div
              v-for="entry in journal"
              :key="entry.key"
              class="flex gap-2 leading-relaxed"
              :class="
                entry.alert
                  ? 'text-arena-coral font-semibold'
                  : entry.failed
                    ? 'text-arena-pink'
                    : ''
              "
            >
              <span class="text-arena-primary select-none shrink-0"
                >[{{ entry.label }}]</span
              >
              <span>{{ entry.text }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
