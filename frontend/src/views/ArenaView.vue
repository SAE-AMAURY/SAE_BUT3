<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { defineAsyncComponent } from 'vue';
import { useScripts } from '../composables/useScripts.js';
import { useReplayPlayer } from '../composables/useReplayPlayer.js';
import { DEFAULT_GRID, botColor, drawArena } from '../utils/arenaRenderer.js';
import demoReplay from '../assets/replays/demo-match.json';
const CodeEditor = defineAsyncComponent(
  () => import('../components/CodeEditor.vue')
);

const { saveScript } = useScripts();
const canvasRef = ref(null);
const fileInputRef = ref(null);
const arenaWidth = 800;
const arenaHeight = 450;
const speeds = [0.5, 1, 2, 4];
const saveState = ref('idle');
const saveMessage = ref('');
let canvasResizeObserver;
const botCode = ref(`# Script du bot Alpha-Guerrier
def on_tick(game):
    enemy = game.nearest_enemy()

    if enemy and game.distance_to(enemy) < 120:
        game.attack(enemy)
    else:
        game.move_towards(enemy)
`);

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

// En attendant l'endpoint de simulation (#32), on rejoue un match de démo.
load(demoReplay);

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
const statusLabel = computed(() => {
  if (isFinished.value) return 'Match terminé';
  if (isPlaying.value) return `Lecture en cours (x${speed.value})`;
  return 'En pause';
});

onMounted(() => {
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
      <div class="flex items-center gap-3">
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
      </div>

      <!-- Status Panel (1 col) -->
      <div class="space-y-4">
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
                  :style="{ width: `${(bot.hp / bot.maxHp) * 100}%` }"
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
                  :style="{ width: `${(bot.ap / bot.maxAp) * 100}%` }"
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
            class="bg-arena-bg rounded-lg p-3 font-mono text-xs text-arena-soft h-44 overflow-y-auto space-y-1.5 border border-arena-soft/20"
          >
            <div
              v-for="entry in journal"
              :key="entry.key"
              class="flex gap-2 leading-relaxed"
              :class="entry.failed ? 'text-arena-pink' : ''"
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
