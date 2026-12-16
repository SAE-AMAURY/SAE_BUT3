/**
 * Client Socket.io du joueur (issue #49), sans dépendance à Vue.
 * `io` est injecté : testable avec un faux socket ou le vrai serveur (#46).
 *
 * Contrat (docs/architecture/v1-contracts.md §1.1) :
 * - JWT transmis au handshake via `auth: { token }`, relu à chaque tentative ;
 * - refus du handshake avec `AUTH_MISSING` / `AUTH_INVALID` ;
 * - un seul socket par joueur : une nouvelle connexion coupe l'ancienne ;
 * - `match:reconnect { matchId }` réabonne le joueur à son match en cours.
 */

export const SOCKET_STATUS = Object.freeze({
  IDLE: 'idle',
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  RECONNECTING: 'reconnecting',
  DISCONNECTED: 'disconnected',
  ERROR: 'error',
});

const AUTH_ERROR_CODES = new Set(['AUTH_MISSING', 'AUTH_INVALID']);

const ERRORS = {
  AUTH: 'Session refusée par le serveur de jeu : reconnectez-vous.',
  UNREACHABLE: 'Serveur de jeu injoignable, nouvelle tentative en cours…',
  REPLACED:
    'Connexion ouverte dans un autre onglet : celui-ci est déconnecté du jeu.',
};

const DEFAULT_OPTIONS = {
  autoConnect: false,
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 10000,
};

/**
 * @param {Object} params
 * @param {Function} params.io - fonction `io` de socket.io-client
 * @param {string} [params.url] - même origine que l'API par défaut
 * @param {() => string|null} params.getToken - JWT courant
 * @param {(state: Object) => void} [params.onStateChange]
 * @param {Object} [params.options] - options Socket.io supplémentaires
 */
export function createSocketClient({
  io,
  url,
  getToken,
  onStateChange = () => {},
  options = {},
}) {
  let socket = null;
  let activeMatchId = null;
  const listeners = new Map();
  let state = {
    status: SOCKET_STATUS.IDLE,
    error: null,
    serverError: null,
    attempts: 0,
    activeMatchId: null,
  };

  function setState(patch) {
    state = { ...state, ...patch, activeMatchId };
    onStateChange(state);
  }

  function handleConnect() {
    setState({ status: SOCKET_STATUS.CONNECTED, error: null, attempts: 0 });
    // Le serveur remet déjà le socket dans la room du match actif ;
    // match:reconnect renvoie en plus le snapshot match:state.
    if (activeMatchId !== null) {
      socket.emit('match:reconnect', { matchId: activeMatchId });
    }
  }

  function handleConnectError(err) {
    const code = err?.data?.code ?? err?.message;
    if (AUTH_ERROR_CODES.has(code)) {
      // Jeton refusé : réessayer avec le même jeton ne servirait à rien.
      socket.disconnect();
      setState({
        status: SOCKET_STATUS.ERROR,
        error: { code, message: ERRORS.AUTH },
      });
      return;
    }
    setState({
      status: SOCKET_STATUS.RECONNECTING,
      error: { code: 'UNREACHABLE', message: ERRORS.UNREACHABLE },
    });
  }

  function handleDisconnect(reason) {
    if (reason === 'io client disconnect') return;
    if (reason === 'io server disconnect') {
      // Le serveur ne garde qu'un socket par joueur (autre onglet ouvert).
      setState({
        status: SOCKET_STATUS.DISCONNECTED,
        error: { code: 'REPLACED', message: ERRORS.REPLACED },
      });
      return;
    }
    // Coupure réseau, ping timeout… : Socket.io se reconnecte seul.
    setState({ status: SOCKET_STATUS.RECONNECTING });
  }

  function createSocket() {
    socket = io(url, {
      ...DEFAULT_OPTIONS,
      ...options,
      // Fonction : le jeton est relu à chaque handshake, reconnexions comprises.
      auth: (cb) => cb({ token: getToken() }),
    });
    socket.on('connect', handleConnect);
    socket.on('connect_error', handleConnectError);
    socket.on('disconnect', handleDisconnect);
    socket.on('socket:error', (payload) => setState({ serverError: payload }));
    socket.io.on('reconnect_attempt', (attempt) =>
      setState({ status: SOCKET_STATUS.RECONNECTING, attempts: attempt })
    );
    for (const [event, handlers] of listeners) {
      for (const handler of handlers) socket.on(event, handler);
    }
  }

  return {
    getState: () => state,

    /** Ouvre la connexion si un jeton est disponible. */
    connect() {
      if (!getToken()) return;
      if (!socket) createSocket();
      if (socket.connected) return;
      setState({ status: SOCKET_STATUS.CONNECTING });
      socket.connect();
    },

    /** Relance manuelle (après refus du jeton ou reprise par un autre onglet). */
    retry() {
      if (!socket) return this.connect();
      if (socket.connected || !getToken()) return;
      setState({ status: SOCKET_STATUS.CONNECTING, error: null });
      socket.connect();
    },

    /** Déconnexion volontaire (logout) : rien n'est conservé. */
    disconnect() {
      activeMatchId = null;
      if (socket) {
        const closing = socket;
        socket = null;
        closing.disconnect();
        closing.removeAllListeners();
      }
      setState({
        status: SOCKET_STATUS.IDLE,
        error: null,
        serverError: null,
        attempts: 0,
      });
    },

    /** Match en cours : réabonné automatiquement après une reconnexion. */
    setActiveMatch(matchId) {
      activeMatchId = matchId;
      setState({});
    },

    clearActiveMatch() {
      activeMatchId = null;
      setState({});
    },

    /** Abonnement conservé même si le socket est recréé. Renvoie le désabonnement. */
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(handler);
      socket?.on(event, handler);
      return () => {
        listeners.get(event)?.delete(handler);
        socket?.off(event, handler);
      };
    },

    /** Émet seulement si la connexion est établie ; renvoie true si envoyé. */
    emit(event, payload) {
      if (!socket?.connected) return false;
      socket.emit(event, payload);
      return true;
    },
  };
}

/**
 * Texte et couleur du voyant réseau affiché dans l'en-tête.
 * @returns {{ visible: boolean, tone: 'ok'|'pending'|'error', label: string, detail: string|null, canRetry: boolean }}
 */
export function describeNetworkStatus({ status, error, attempts }) {
  const view = (tone, label, canRetry = false) => ({
    visible: true,
    tone,
    label,
    detail: error?.message ?? null,
    canRetry,
  });

  switch (status) {
    case SOCKET_STATUS.CONNECTED:
      return view('ok', 'En ligne');
    case SOCKET_STATUS.CONNECTING:
      return view('pending', 'Connexion…');
    case SOCKET_STATUS.RECONNECTING:
      return view(
        'pending',
        attempts > 0 ? `Reconnexion… (tentative ${attempts})` : 'Reconnexion…'
      );
    case SOCKET_STATUS.DISCONNECTED:
      return view('error', 'Hors ligne', true);
    case SOCKET_STATUS.ERROR:
      return view('error', 'Erreur réseau', true);
    default:
      return { ...view('pending', ''), visible: false };
  }
}
