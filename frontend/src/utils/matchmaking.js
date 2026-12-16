/**
 * Recherche de match en file d'attente (issue #45), logique pure sans Vue.
 * L'émission Socket.io est injectée : testable avec un faux transport.
 *
 * Contrat (docs/architecture/v1-contracts.md §1.2 et §1.3) :
 * - client → serveur : `queue:join { class_id }`, `queue:leave {}` ;
 * - serveur → client : `queue:status { inQueue, position, classId, joinedAt }`,
 *   `match:found { matchId, opponent, yourClass, map, bo3 }`,
 *   `socket:error { code, message }` en cas de refus ;
 * - le serveur retire le joueur de la file à la déconnexion et n'envoie pas
 *   de `queue:status` lors de l'appariement (seulement `match:found`).
 */

export const QUEUE_PHASE = Object.freeze({
  IDLE: 'idle',
  JOINING: 'joining',
  SEARCHING: 'searching',
  ERROR: 'error',
  FOUND: 'found',
});

const OPEN_PHASES = new Set([
  QUEUE_PHASE.JOINING,
  QUEUE_PHASE.SEARCHING,
  QUEUE_PHASE.ERROR,
]);
const QUEUED_PHASES = new Set([QUEUE_PHASE.JOINING, QUEUE_PHASE.SEARCHING]);

const ERROR_MESSAGES = {
  CLASS_LOCKED:
    'Votre classe est verrouillée : terminez la mission requise ou choisissez-en une autre.',
  INVALID_CLASS:
    'Classe introuvable : choisissez une classe avant de lancer une recherche.',
  ALREADY_IN_MATCH: 'Vous participez déjà à un match en cours.',
};
const DEFAULT_ERROR = 'Impossible de rejoindre la file d’attente.';
const UNREACHABLE_ERROR =
  'Serveur de jeu injoignable : vérifiez votre connexion puis réessayez.';
const DROPPED_ERROR = 'Vous n’êtes plus dans la file d’attente.';

const pad = (n) => String(n).padStart(2, '0');
const isPositiveInt = (v) => Number.isInteger(v) && v > 0;

/** Temps d'attente au format MM:SS (secondes entières écoulées). */
export function formatElapsed(ms) {
  const seconds = Number.isFinite(ms) ? Math.floor(Math.max(0, ms) / 1000) : 0;
  return `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
}

/** Message affichable pour un `socket:error` reçu pendant l'inscription. */
export function queueErrorMessage(payload) {
  return ERROR_MESSAGES[payload?.code] ?? (payload?.message || DEFAULT_ERROR);
}

function initialState() {
  return {
    phase: QUEUE_PHASE.IDLE,
    open: false,
    classId: null,
    position: null,
    error: null,
    connectionLost: false,
    matchId: null,
    match: null,
  };
}

/**
 * @param {Object} params
 * @param {(event: string, payload: Object) => boolean} params.emit - true si envoyé
 * @param {() => number} [params.now]
 * @param {(state: Object) => void} [params.onChange]
 */
export function createMatchmaking({
  emit,
  now = () => Date.now(),
  onChange = () => {},
}) {
  let state = initialState();
  let startedAt = null;
  // Annulé pendant la validation asynchrone de queue:join : si le serveur
  // confirme quand même l'inscription, on ressort aussitôt de la file.
  let cancelled = false;

  function setState(patch) {
    state = { ...state, ...patch };
    state.open = OPEN_PHASES.has(state.phase);
    onChange(state);
  }

  function sendJoin(classId) {
    return emit('queue:join', { class_id: classId });
  }

  function fail(message) {
    setState({
      phase: QUEUE_PHASE.ERROR,
      error: message,
      position: null,
      connectionLost: false,
    });
  }

  return {
    getState: () => state,

    /** Temps d'attente en ms, mesuré depuis le clic (horloge locale). */
    elapsedMs(at = now()) {
      return startedAt === null ? 0 : Math.max(0, at - startedAt);
    },

    /** Lance la recherche avec la classe choisie ; true si la demande est partie. */
    join(classId) {
      if (!isPositiveInt(classId) || QUEUED_PHASES.has(state.phase)) {
        return false;
      }
      cancelled = false;
      startedAt = now();
      const sent = sendJoin(classId);
      setState({
        ...initialState(),
        phase: sent ? QUEUE_PHASE.JOINING : QUEUE_PHASE.ERROR,
        classId,
        error: sent ? null : UNREACHABLE_ERROR,
      });
      return sent;
    },

    /** Relance après une erreur, avec la même classe. */
    retry() {
      if (state.phase !== QUEUE_PHASE.ERROR) return false;
      return this.join(state.classId);
    },

    /** Bouton « Annuler » : quitte la file et ferme la modale tout de suite. */
    cancel() {
      if (QUEUED_PHASES.has(state.phase)) {
        cancelled = true;
        emit('queue:leave', {});
      }
      startedAt = null;
      setState({ ...initialState(), classId: state.classId });
    },

    /** Retour à l'état initial (par ex. en revenant d'un match). */
    reset() {
      cancelled = false;
      startedAt = null;
      setState(initialState());
    },

    /** `queue:status` */
    handleStatus(payload) {
      if (!payload) return;

      if (payload.inQueue) {
        if (QUEUED_PHASES.has(state.phase)) {
          setState({
            phase: QUEUE_PHASE.SEARCHING,
            position: payload.position ?? null,
          });
        } else if (cancelled && state.phase === QUEUE_PHASE.IDLE) {
          emit('queue:leave', {});
        }
        return;
      }

      // Sortie de file : demandée (Annuler) ou due à la coupure réseau.
      if (state.phase === QUEUE_PHASE.SEARCHING && !state.connectionLost) {
        fail(DROPPED_ERROR);
      }
    },

    /** `match:found` : renvoie le match à ouvrir, ou null si invalide. */
    handleMatchFound(payload) {
      if (!isPositiveInt(payload?.matchId)) return null;
      // Suivi même après Annuler : l'appariement est déjà fait côté serveur.
      cancelled = false;
      startedAt = null;
      setState({
        ...initialState(),
        phase: QUEUE_PHASE.FOUND,
        classId: state.classId,
        matchId: payload.matchId,
        match: payload,
      });
      return payload;
    },

    /** `socket:error` : seuls les refus de queue:join concernent la modale. */
    handleServerError(payload) {
      if (state.phase !== QUEUE_PHASE.JOINING) return;
      if (payload?.code === 'ALREADY_IN_QUEUE') {
        setState({ phase: QUEUE_PHASE.SEARCHING });
        return;
      }
      fail(queueErrorMessage(payload));
    },

    /**
     * État de la connexion Socket.io. Le serveur vide la file à la
     * déconnexion : on se réinscrit dès le retour de la connexion.
     */
    handleConnection(connected) {
      if (!QUEUED_PHASES.has(state.phase)) return;
      if (!connected) {
        if (!state.connectionLost) setState({ connectionLost: true });
        return;
      }
      if (!state.connectionLost) return;
      sendJoin(state.classId);
      setState({ phase: QUEUE_PHASE.JOINING, connectionLost: false });
    },
  };
}
