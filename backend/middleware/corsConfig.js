/**
 * Découpe et normalise la liste des origines CORS autorisées depuis une variable
 * d'environnement. Retourne null si le mode wildcard (*) est actif.
 *
 * @param {string|undefined} rawOrigin
 * @returns {string[]|null}
 */
export function parseAllowedOrigins(rawOrigin) {
  if (typeof rawOrigin !== 'string') {
    return null;
  }

  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed === '*') {
    return null;
  }

  const origins = trimmed
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  if (origins.length === 0 || origins.includes('*')) {
    return null;
  }

  return origins;
}

/**
 * Construit les options du middleware cors() pour Express.
 * En développement (CORS_ORIGIN absent ou '*'), autorise toutes les origines.
 * En production, restreint aux origines explicitement listées.
 *
 * @param {string|undefined} rawOrigin
 * @returns {import('cors').CorsOptions}
 */
export function createCorsOptions(rawOrigin = process.env.CORS_ORIGIN) {
  const allowedOrigins = parseAllowedOrigins(rawOrigin);

  if (allowedOrigins === null) {
    return { origin: '*' };
  }

  return {
    origin(requestOrigin, callback) {
      if (!requestOrigin) {
        return callback(null, true);
      }

      const normalized = requestOrigin.replace(/\/+$/, '');
      return callback(null, allowedOrigins.includes(normalized));
    },
    credentials: true,
  };
}
