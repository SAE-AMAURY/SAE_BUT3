/**
 * Entraînement solo contre une IA (issue #97) : requêtes HTTP et mise en
 * forme du résultat. `fetch` et le jeton sont injectés (testable sans navigateur).
 *
 * Routes consommées :
 * - GET  /api/scripts            (JWT) dernier script sauvegardé, 404 si aucun
 * - GET  /api/classes/selected   (JWT) classe active du joueur
 * - POST /api/simulate           (JWT) simulation joueur (bot1) vs IA (bot2)
 */

const FINISH_REASONS = {
  ELIMINATION: 'par élimination',
  MAX_ROUNDS_REACHED: 'limite de rounds atteinte',
  DOUBLE_KO: 'double KO',
};

/** Identifiant du bot du joueur dans la simulation (bot1). */
export const PLAYER_BOT_ID = 'bot1';

export class TrainingApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'TrainingApiError';
    this.status = status;
  }
}

/** Corps de POST /api/simulate : script du joueur contre l'IA choisie. */
export function buildSimulationPayload({
  code,
  classId,
  playerName,
  opponent,
}) {
  const bot1 = { code, name: playerName?.trim() || 'Mon bot' };
  if (classId !== null && classId !== undefined) bot1.class_id = classId;

  return {
    bot1,
    bot2: { code: opponent.code, name: opponent.name, class: opponent.class },
  };
}

/** Bilan affiché après un combat d'entraînement. */
export function describeOutcome({ winner, finishReason }) {
  const reason = FINISH_REASONS[finishReason] ?? finishReason ?? '';
  if (!winner) {
    return { tone: 'draw', title: 'Match nul', detail: reason };
  }
  if (winner.id === PLAYER_BOT_ID) {
    return { tone: 'win', title: 'Victoire !', detail: reason };
  }
  return {
    tone: 'loss',
    title: `Défaite face à ${winner.name}`,
    detail: reason,
  };
}

export function createTrainingApi({
  fetch: fetchFn = (...args) => globalThis.fetch(...args),
  getToken = () => null,
} = {}) {
  async function request(path, { method = 'GET', body } = {}) {
    const headers = { Authorization: `Bearer ${getToken()}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    let response;
    try {
      response = await fetchFn(path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new TrainingApiError(
        'Impossible de joindre le serveur. Vérifiez votre connexion.'
      );
    }

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
      if (response.status === 401) {
        throw new TrainingApiError(
          'Session expirée : reconnectez-vous pour vous entraîner.',
          401
        );
      }
      if (response.status === 429) {
        throw new TrainingApiError(
          'Trop de simulations lancées : patientez quelques instants.',
          429
        );
      }
      throw new TrainingApiError(
        data?.error ?? `Erreur du serveur (code ${response.status}).`,
        response.status
      );
    }
    return data ?? {};
  }

  return {
    /** Dernier script sauvegardé, ou null si le joueur n'en a pas encore. */
    async loadLatestScript() {
      try {
        const data = await request('/api/scripts');
        return data.script?.code_content ?? null;
      } catch (err) {
        if (err.status === 404) return null;
        throw err;
      }
    },

    /** Classe active ; null en cas d'échec (le serveur prendra le Guerrier). */
    async getSelectedClassId() {
      try {
        const data = await request('/api/classes/selected');
        return data.selected_class_id ?? null;
      } catch {
        return null;
      }
    },

    async simulate(payload) {
      return request('/api/simulate', { method: 'POST', body: payload });
    },
  };
}
