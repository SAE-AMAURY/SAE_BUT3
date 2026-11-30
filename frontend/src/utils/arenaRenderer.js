/**
 * Rendu Canvas de l'arène (issues #36 et #41). Ne contient que du dessin :
 * toute la logique d'animation vient de buildScene (replayScene.js).
 */
import { cellCenter, computeLayout } from './replayScene.js';

export const BOT_COLORS = ['#2CCED2', '#F38071', '#F5B95B', '#F69495'];
export const DEFAULT_GRID = { width: 16, height: 9, obstacles: [] };

const COLORS = {
  outside: '#222A31',
  cell: '#2C363F',
  line: '#3D4B54',
  majorLine: '#53636C',
  obstacle: '#4A5A65',
  obstacleHatch: '#3A4750',
  obstacleEdge: '#76CDCD',
  text: '#f8fafc',
  damage: '#F38071',
  failure: '#F69495',
  info: '#76CDCD',
  projectile: '#F5B95B',
};

const ANGLES = {
  EAST: 0,
  RIGHT: 0,
  SOUTH: Math.PI / 2,
  DOWN: Math.PI / 2,
  WEST: Math.PI,
  LEFT: Math.PI,
  NORTH: -Math.PI / 2,
  UP: -Math.PI / 2,
};

export const botColor = (slot) =>
  BOT_COLORS[(slot >= 0 ? slot : 0) % BOT_COLORS.length];

function drawGrid(ctx, layout, grid) {
  const { offsetX, offsetY, cellSize, cols, rows } = layout;
  const w = cols * cellSize;
  const h = rows * cellSize;

  ctx.fillStyle = COLORS.cell;
  ctx.fillRect(offsetX, offsetY, w, h);

  const lines = (step, color, width) => {
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    for (let c = 0; c <= cols; c += step) {
      ctx.moveTo(offsetX + c * cellSize, offsetY);
      ctx.lineTo(offsetX + c * cellSize, offsetY + h);
    }
    for (let r = 0; r <= rows; r += step) {
      ctx.moveTo(offsetX, offsetY + r * cellSize);
      ctx.lineTo(offsetX + w, offsetY + r * cellSize);
    }
    ctx.stroke();
  };
  lines(1, COLORS.line, 1);
  lines(5, COLORS.majorLine, 1.5);

  for (const obstacle of grid.obstacles ?? []) {
    drawObstacle(ctx, layout, obstacle);
  }
}

/** Case bloquante (#41) : bloc plein, contour et hachures diagonales. */
function drawObstacle(ctx, layout, { x, y }) {
  const { offsetX, offsetY, cellSize } = layout;
  const inset = cellSize * 0.08;
  const left = offsetX + x * cellSize + inset;
  const top = offsetY + y * cellSize + inset;
  const size = cellSize - inset * 2;

  ctx.save();
  ctx.fillStyle = COLORS.obstacle;
  ctx.fillRect(left, top, size, size);

  ctx.beginPath();
  ctx.rect(left, top, size, size);
  ctx.clip();
  ctx.beginPath();
  ctx.strokeStyle = COLORS.obstacleHatch;
  ctx.lineWidth = Math.max(1, cellSize * 0.04);
  const gap = size / 4;
  for (let d = gap; d < size * 2; d += gap) {
    ctx.moveTo(left + d, top);
    ctx.lineTo(left, top + d);
  }
  ctx.stroke();
  ctx.restore();

  ctx.strokeStyle = COLORS.obstacleEdge;
  ctx.lineWidth = Math.max(1, cellSize * 0.03);
  ctx.strokeRect(left, top, size, size);
}

function drawBot(ctx, layout, bot) {
  const { x, y } = cellCenter(layout, bot);
  const radius = layout.cellSize * 0.3;
  const color = botColor(bot.slot);

  ctx.save();
  ctx.globalAlpha = bot.alpha;

  if (bot.isActive && bot.isAlive) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(x, y, radius * 1.4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.fillStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = bot.isActive ? 16 : 8;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;

  // Orientation du bot
  const angle = ANGLES[bot.direction] ?? 0;
  ctx.strokeStyle = COLORS.text;
  ctx.lineWidth = Math.max(2, layout.cellSize * 0.05);
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius);
  ctx.stroke();

  // Barre de PV au-dessus du bot
  if (bot.maxHp) {
    const barW = layout.cellSize * 0.7;
    const barH = Math.max(3, layout.cellSize * 0.07);
    const barX = x - barW / 2;
    const barY = y - radius - barH * 2.5;
    const ratio = Math.max(0, Math.min(1, bot.hp / bot.maxHp));
    ctx.fillStyle = COLORS.outside;
    ctx.fillRect(barX, barY, barW, barH);
    ctx.fillStyle = ratio > 0.3 ? color : COLORS.damage;
    ctx.fillRect(barX, barY, barW * ratio, barH);
  }

  ctx.restore();
}

function drawFloatingText(ctx, layout, at, text, color, t) {
  const { x, y } = cellCenter(layout, at);
  ctx.save();
  ctx.globalAlpha = 1 - t;
  ctx.fillStyle = color;
  ctx.font = `bold ${Math.max(11, layout.cellSize * 0.26)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText(text, x, y - layout.cellSize * (0.5 + 0.4 * t));
  ctx.restore();
}

function drawEffects(ctx, layout, scene) {
  const posOf = (id) => scene.bots.find((b) => b.id === id);

  for (const effect of scene.effects) {
    if (effect.type === 'projectile') {
      const from = posOf(effect.attackerId);
      const to = posOf(effect.targetId);
      if (!from || !to) continue;
      const a = cellCenter(layout, from);
      const b = cellCenter(layout, to);
      const px = a.x + (b.x - a.x) * effect.t;
      const py = a.y + (b.y - a.y) * effect.t;

      ctx.save();
      ctx.strokeStyle = COLORS.projectile;
      ctx.globalAlpha = 0.35;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(px, py);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = COLORS.projectile;
      ctx.shadowColor = COLORS.projectile;
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.arc(px, py, layout.cellSize * 0.08, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      continue;
    }

    const target = posOf(effect.botId);
    if (!target) continue;

    if (effect.type === 'damage') {
      drawFloatingText(
        ctx,
        layout,
        target,
        effect.text,
        COLORS.damage,
        effect.t
      );
    } else if (effect.type === 'failure') {
      drawFloatingText(
        ctx,
        layout,
        target,
        effect.text,
        COLORS.failure,
        effect.t
      );
    } else if (effect.type === 'pass') {
      drawFloatingText(ctx, layout, target, effect.text, COLORS.info, effect.t);
    } else if (effect.type === 'elimination') {
      const { x, y } = cellCenter(layout, target);
      ctx.save();
      ctx.globalAlpha = 1 - effect.t;
      ctx.strokeStyle = COLORS.damage;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x, y, layout.cellSize * (0.3 + 0.5 * effect.t), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }
}

/**
 * Dessine le plateau complet.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} width - largeur logique du plateau
 * @param {number} height - hauteur logique du plateau
 * @param {Object|null} grid - metadata.grid du replay (grille 16 x 9 vide par défaut)
 * @param {Object|null} scene - résultat de buildScene
 */
export function drawArena(ctx, width, height, grid, scene) {
  const activeGrid = grid ?? DEFAULT_GRID;
  const layout = computeLayout(activeGrid, width, height);

  ctx.fillStyle = COLORS.outside;
  ctx.fillRect(0, 0, width, height);
  drawGrid(ctx, layout, activeGrid);

  if (!scene) return;
  // Bots éliminés dessous, bot actif au-dessus.
  const ordered = [...scene.bots].sort(
    (a, b) => a.isAlive - b.isAlive || a.isActive - b.isActive
  );
  for (const bot of ordered) drawBot(ctx, layout, bot);
  drawEffects(ctx, layout, scene);
}
