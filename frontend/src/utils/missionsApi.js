/**
 * Client HTTP des missions du joueur (issue #64).
 * `fetch` et le jeton sont injectés : testable sans navigateur.
 *
 * Route consommée (backend/routes/meta.js) : GET /api/missions/me (JWT).
 */

export class MissionsApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'MissionsApiError';
    this.status = status;
  }
}

export function createMissionsApi({
  fetch: fetchFn = (...args) => globalThis.fetch(...args),
  getToken = () => null,
} = {}) {
  async function getMyMissions() {
    let response;
    try {
      response = await fetchFn('/api/missions/me', {
        method: 'GET',
        headers: { Authorization: `Bearer ${getToken()}` },
      });
    } catch {
      throw new MissionsApiError(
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
        throw new MissionsApiError(
          'Session expirée : reconnectez-vous pour voir vos missions.',
          401
        );
      }
      throw new MissionsApiError(
        data?.error ?? `Erreur du serveur (code ${response.status}).`,
        response.status
      );
    }
    return Array.isArray(data?.missions) ? data.missions : [];
  }

  return { getMyMissions };
}
