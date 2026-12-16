/**
 * Minuteur de phase de match (issue #50), logique pure sans Vue ni DOM.
 *
 * Le serveur fait autorité (`timer:tick`, v1-contracts.md §1.3) : à chaque tick,
 * on mémorise l'instant de fin dans l'horloge locale (réception + temps restant)
 * et l'affichage calcule `fin - maintenant`. Un onglet en arrière-plan, dont les
 * minuteurs sont ralentis par le navigateur, affiche donc le bon temps dès
 * qu'il redevient visible, sans dérive accumulée.
 */

export const ALERT_LEVEL = Object.freeze({
  NORMAL: 'normal',
  WARNING: 'warning',
  CRITICAL: 'critical',
});

const WARNING_BELOW_SECONDS = 30;
const CRITICAL_BELOW_SECONDS = 10;

const pad = (n) => String(n).padStart(2, '0');

/** Temps restant au format MM:SS (seconde entamée comptée comme pleine). */
export function formatClock(seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) {
    return '--:--';
  }
  const whole = Math.max(0, Math.ceil(seconds));
  return `${pad(Math.floor(whole / 60))}:${pad(whole % 60)}`;
}

/** Libellé affiché au-dessus du compte à rebours. */
export function phaseLabel(phase, roundNumber) {
  switch (phase) {
    case 'CODING':
      return `Manche ${roundNumber}`;
    case 'ADAPTATION':
      return `Adaptation · Manche ${roundNumber}`;
    case 'INTERMISSION':
      return 'Intermède';
    default:
      return 'Phase en cours';
  }
}

/** Seuils visuels : ambre sous 30 s, rouge pulsant sous 10 s. */
export function alertLevel(seconds) {
  if (seconds < CRITICAL_BELOW_SECONDS) return ALERT_LEVEL.CRITICAL;
  if (seconds < WARNING_BELOW_SECONDS) return ALERT_LEVEL.WARNING;
  return ALERT_LEVEL.NORMAL;
}

const isNonNegativeNumber = (v) => typeof v === 'number' && v >= 0;

/**
 * Horloge synchronisée sur les ticks serveur.
 * @param {{ matchId?: number|null }} [options] - ignore les ticks d'un autre match
 */
export function createCountdownClock({ matchId = null } = {}) {
  let current = null;

  return {
    /**
     * Prend en compte un tick serveur.
     * @param {Object} payload - timer:tick
     * @param {number} receivedAt - Date.now() à la réception
     * @returns {boolean} true si le tick a été retenu
     */
    applyTick(payload, receivedAt) {
      if (
        !payload ||
        !isNonNegativeNumber(payload.remainingSeconds) ||
        (matchId !== null && payload.matchId !== matchId)
      ) {
        return false;
      }
      const totalSeconds = Math.max(
        payload.remainingSeconds,
        isNonNegativeNumber(payload.totalSeconds) ? payload.totalSeconds : 0
      );
      current = {
        phase: payload.phase,
        roundNumber: payload.roundNumber,
        totalMs: totalSeconds * 1000,
        // Jamais plus que ce que le serveur vient d'annoncer.
        maxRemainingMs: payload.remainingSeconds * 1000,
        endsAt: receivedAt + payload.remainingSeconds * 1000,
      };
      return true;
    },

    /** État affichable à l'instant `now`, ou null avant le premier tick. */
    snapshot(now) {
      if (!current) return null;
      const remainingMs = Math.min(
        current.maxRemainingMs,
        Math.max(0, current.endsAt - now)
      );
      const seconds = Math.ceil(remainingMs / 1000);
      return {
        phase: current.phase,
        roundNumber: current.roundNumber,
        label: phaseLabel(current.phase, current.roundNumber),
        remainingMs,
        display: formatClock(remainingMs / 1000),
        progress: current.totalMs > 0 ? remainingMs / current.totalMs : 0,
        level: alertLevel(seconds),
      };
    },

    reset() {
      current = null;
    },
  };
}
