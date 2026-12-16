/**
 * Client HTTP des classes de bot (issue #44).
 * `fetch` et le jeton sont injectés : testable sans navigateur.
 *
 * Routes consommées (backend/routes/arena.js et backend/routes/auth.js) :
 * - GET  /api/classes            (public)
 * - GET  /api/classes/selected   (JWT)
 * - POST /api/classes/select     (JWT) { class_id }
 * - GET  /auth/me                (JWT) → unlocked_classes
 * - GET  /api/missions           (public)
 */

export class ClassesApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'ClassesApiError';
    this.status = status;
  }
}

export function createClassesApi({
  fetch: fetchFn = (...args) => globalThis.fetch(...args),
  getToken = () => null,
} = {}) {
  async function request(path, { method = 'GET', body, auth = false } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth) headers.Authorization = `Bearer ${getToken()}`;

    let response;
    try {
      response = await fetchFn(path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ClassesApiError(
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
        throw new ClassesApiError(
          'Session expirée : reconnectez-vous pour choisir votre classe.',
          401
        );
      }
      throw new ClassesApiError(
        data?.error ?? `Erreur du serveur (code ${response.status}).`,
        response.status
      );
    }
    return data ?? {};
  }

  return {
    async listClasses() {
      return (await request('/api/classes')).classes ?? [];
    },
    async getSelectedId() {
      const data = await request('/api/classes/selected', { auth: true });
      return data.selected_class_id ?? null;
    },
    async getUnlockedIds() {
      const data = await request('/auth/me', { auth: true });
      return (data.unlocked_classes ?? []).map((c) => c.class_id);
    },
    async listMissions() {
      return (await request('/api/missions')).missions ?? [];
    },
    async selectClass(classId) {
      const data = await request('/api/classes/select', {
        method: 'POST',
        body: { class_id: classId },
        auth: true,
      });
      return data.selected_class_id ?? classId;
    },
  };
}
