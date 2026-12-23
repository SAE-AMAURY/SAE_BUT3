/**
 * Télémétrie d'édition non-intrusive, score de suspicion et file de revue
 * modération anti-triche (Issue #184).
 *
 * Principe strict : JAMAIS de bannissement automatique sur un signal unique.
 */

export const REVIEW_QUEUE_THRESHOLD = 60;
export const HIGH_SEVERITY_THRESHOLD = 80;

export const ALLOWED_REVIEW_STATUSES = Object.freeze([
  'PENDING',
  'IN_REVIEW',
  'DISMISSED',
  'CONFIRMED',
]);

function toNonNegativeInt(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.floor(num);
}

function classifySeverity(score) {
  if (score >= HIGH_SEVERITY_THRESHOLD) return 'HIGH';
  if (score >= REVIEW_QUEUE_THRESHOLD) return 'MEDIUM';
  return 'LOW';
}

/**
 * Évalue des métriques agrégées d'édition en Ranked et calcule le score (0-100).
 * Ignore systématiquement les modes OFFLINE et CASUAL.
 */
export function evaluateEditTelemetry(metrics = {}) {
  const mode = String(metrics?.mode || 'RANKED').toUpperCase();
  if (mode !== 'RANKED') {
    return {
      mode,
      ignored: true,
      suspicionScore: 0,
      severity: 'LOW',
      signals: [],
      shouldQueueReview: false,
      autoBanned: false,
    };
  }

  const keystrokeCount = toNonNegativeInt(
    metrics.keystrokeCount ?? metrics.keystroke_count
  );
  const backspaceCount = toNonNegativeInt(
    metrics.backspaceCount ?? metrics.backspace_count
  );
  const pasteAttempts = toNonNegativeInt(
    metrics.pasteAttempts ?? metrics.paste_attempts
  );
  const burstInsertEvents = toNonNegativeInt(
    metrics.burstInsertEvents ?? metrics.burst_insert_events
  );
  const maxBurstChars = toNonNegativeInt(
    metrics.maxBurstChars ?? metrics.max_burst_chars
  );
  const blurCount = toNonNegativeInt(metrics.blurCount ?? metrics.blur_count);
  const blurTotalMs = toNonNegativeInt(
    metrics.blurTotalMs ?? metrics.blur_total_ms
  );
  const editDurationMs = toNonNegativeInt(
    metrics.editDurationMs ?? metrics.edit_duration_ms
  );
  const finalCodeLength = toNonNegativeInt(
    metrics.finalCodeLength ?? metrics.final_code_length
  );

  const signals = [];
  let score = 0;

  if (pasteAttempts >= 1) {
    const weight = Math.min(30, 10 + (pasteAttempts - 1) * 5);
    score += weight;
    signals.push({
      code: 'PASTE_ATTEMPTS',
      weight,
      value: pasteAttempts,
      detail: `${pasteAttempts} tentative(s) de copier-coller détectée(s) en Ranked.`,
    });
  }

  if (burstInsertEvents >= 1 || maxBurstChars >= 80) {
    const weight = maxBurstChars >= 200 ? 35 : maxBurstChars >= 80 ? 25 : 15;
    score += weight;
    signals.push({
      code: 'BURST_INSERT',
      weight,
      value: { burstInsertEvents, maxBurstChars },
      detail: `Rafale d'insertion anormale (max ${maxBurstChars} caractères).`,
    });
  }

  if (finalCodeLength >= 180 && keystrokeCount >= 120) {
    const backspaceRatio = backspaceCount / keystrokeCount;
    if (backspaceRatio < 0.02) {
      const weight = 25;
      score += weight;
      signals.push({
        code: 'LINEAR_TYPING_LOW_BACKSPACE',
        weight,
        value: Number(backspaceRatio.toFixed(4)),
        detail: `Saisie quasi linéaire (ratio de correction ${(backspaceRatio * 100).toFixed(1)}%).`,
      });
    }
  }

  if (blurCount >= 5 || blurTotalMs >= 60_000) {
    const weight = blurCount >= 10 || blurTotalMs >= 120_000 ? 25 : 15;
    score += weight;
    signals.push({
      code: 'FREQUENT_TAB_BLUR',
      weight,
      value: { blurCount, blurTotalMs },
      detail: `Sorties d'onglet fréquentes (${blurCount} fois, ${Math.round(blurTotalMs / 1000)} s).`,
    });
  }

  if (finalCodeLength >= 250 && editDurationMs > 0) {
    const charsPerSec = finalCodeLength / (editDurationMs / 1000);
    if (charsPerSec >= 18) {
      const weight = 30;
      score += weight;
      signals.push({
        code: 'SUPERHUMAN_SUBMISSION_SPEED',
        weight,
        value: Number(charsPerSec.toFixed(2)),
        detail: `Vitesse de saisie atypique (${charsPerSec.toFixed(1)} car/s).`,
      });
    }
  }

  const suspicionScore = Math.min(100, score);
  const severity = classifySeverity(suspicionScore);
  const shouldQueueReview =
    (suspicionScore >= REVIEW_QUEUE_THRESHOLD && signals.length >= 2) ||
    suspicionScore >= HIGH_SEVERITY_THRESHOLD;

  return {
    mode: 'RANKED',
    ignored: false,
    suspicionScore,
    severity,
    signals,
    shouldQueueReview,
    autoBanned: false,
    normalizedMetrics: {
      keystrokeCount,
      backspaceCount,
      pasteAttempts,
      burstInsertEvents,
      maxBurstChars,
      blurCount,
      blurTotalMs,
      editDurationMs,
      finalCodeLength,
    },
  };
}

/**
 * Enregistre la télémétrie d'édition et crée une entrée en file de revue si nécessaire.
 * Aucun bannissement automatique n'est jamais déclenché.
 */
export async function recordEditTelemetry(
  db,
  { playerId, matchId = null, roundNumber = 1, mode = 'RANKED', metrics = {} }
) {
  const evaluation = evaluateEditTelemetry({ ...metrics, mode });
  if (evaluation.ignored) {
    return {
      saved: false,
      reviewQueued: false,
      reviewId: null,
      ...evaluation,
    };
  }

  const m = evaluation.normalizedMetrics;
  const insertRes = await db.query(
    `INSERT INTO match_edit_telemetry (
       match_id, player_id, round_number, mode,
       keystroke_count, backspace_count, paste_attempts,
       burst_insert_events, max_burst_chars, blur_count,
       blur_total_ms, edit_duration_ms, final_code_length,
       suspicion_score, signals
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb)
     RETURNING telemetry_id`,
    [
      matchId,
      playerId,
      roundNumber,
      evaluation.mode,
      m.keystrokeCount,
      m.backspaceCount,
      m.pasteAttempts,
      m.burstInsertEvents,
      m.maxBurstChars,
      m.blurCount,
      m.blurTotalMs,
      m.editDurationMs,
      m.finalCodeLength,
      evaluation.suspicionScore,
      JSON.stringify(evaluation.signals),
    ]
  );

  let reviewId = null;
  if (evaluation.shouldQueueReview) {
    const revRes = await db.query(
      `INSERT INTO anticheat_review_queue (
         player_id, match_id, source_type, suspicion_score,
         severity, status, signals, auto_banned
       )
       VALUES ($1, $2, 'EDIT_TELEMETRY', $3, $4, 'PENDING', $5::jsonb, FALSE)
       RETURNING review_id`,
      [
        playerId,
        matchId,
        evaluation.suspicionScore,
        evaluation.severity,
        JSON.stringify(evaluation.signals),
      ]
    );
    reviewId = revRes.rows?.[0]?.review_id ?? null;
  }

  return {
    saved: true,
    telemetryId: insertRes.rows?.[0]?.telemetry_id ?? null,
    reviewQueued: evaluation.shouldQueueReview,
    reviewId,
    ...evaluation,
  };
}
