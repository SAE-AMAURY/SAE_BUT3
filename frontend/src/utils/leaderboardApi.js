/**
 * Client HTTP du classement ELO (issue #104).
 * `fetch` et le jeton sont injectés : testable sans navigateur.
 *
 * Route consommée (backend/routes/leaderboard.js, v1-contracts.md §5) :
 * - GET /api/leaderboard?page=1&limit=20 (publique ; avec JWT, renvoie `myRank`)
 */

export class LeaderboardApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'LeaderboardApiError';
    this.status = status;
  }
}

export function createLeaderboardApi({
  fetch: fetchFn = (...args) => globalThis.fetch(...args),
  getToken = () => null,
} = {}) {
  return {
    async getPage(page, limit) {
      const headers = {};
      const token = getToken();
      if (token) headers.Authorization = `Bearer ${token}`;

      let response;
      try {
        response = await fetchFn(
          `/api/leaderboard?page=${page}&limit=${limit}`,
          { method: 'GET', headers }
        );
      } catch {
        throw new LeaderboardApiError(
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
        throw new LeaderboardApiError(
          data?.error ?? `Erreur du serveur (code ${response.status}).`,
          response.status
        );
      }
      return data ?? {};
    },
  };
}
