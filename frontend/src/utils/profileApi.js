/**
 * Client HTTP du profil joueur (issue #63).
 * `fetch` et le jeton sont injectés : testable sans navigateur.
 *
 * Routes consommées (backend/routes/meta.js, v1-contracts.md §5), toutes JWT :
 * - GET /api/profile
 * - GET /api/matches/history?page=&limit=
 * - GET /api/matches/:id/rounds
 */

export class ProfileApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'ProfileApiError';
    this.status = status;
  }
}

export function createProfileApi({
  fetch: fetchFn = (...args) => globalThis.fetch(...args),
  getToken = () => null,
} = {}) {
  async function request(path) {
    let response;
    try {
      response = await fetchFn(path, {
        method: 'GET',
        headers: { Authorization: `Bearer ${getToken()}` },
      });
    } catch {
      throw new ProfileApiError(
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
        throw new ProfileApiError(
          'Session expirée : reconnectez-vous pour voir votre profil.',
          401
        );
      }
      throw new ProfileApiError(
        data?.error ?? `Erreur du serveur (code ${response.status}).`,
        response.status
      );
    }
    return data ?? {};
  }

  return {
    getProfile: () => request('/api/profile'),
    getHistory: (page, limit) =>
      request(`/api/matches/history?page=${page}&limit=${limit}`),
    getMatchRounds: (matchId) => request(`/api/matches/${matchId}/rounds`),
  };
}
