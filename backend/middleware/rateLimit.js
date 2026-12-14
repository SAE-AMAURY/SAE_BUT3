/**
 * Middleware léger de limitation de débit (fenêtre fixe en mémoire) sans timer persistant.
 */
function parsePositiveInt(rawValue, fallback) {
  const parsed = Number(rawValue);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function defaultKeyGenerator(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function pruneExpiredEntries(store, currentTime, maxEntries) {
  for (const [key, entry] of store.entries()) {
    if (currentTime >= entry.resetAt) {
      store.delete(key);
    }
  }

  while (store.size >= maxEntries) {
    const oldestKey = store.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    store.delete(oldestKey);
  }
}

/**
 * Construit un middleware Express de rate-limiting en mémoire.
 *
 * @param {object} [options]
 * @returns {import('express').RequestHandler}
 */
export function createRateLimiter({
  windowMs = 60_000,
  max = 60,
  maxEntries = 10_000,
  message = 'Trop de requêtes, veuillez réessayer ultérieurement.',
  keyGenerator = defaultKeyGenerator,
  skip = null,
  now = () => Date.now(),
} = {}) {
  const safeWindowMs = parsePositiveInt(windowMs, 60_000);
  const safeMax = parsePositiveInt(max, 60);
  const safeMaxEntries = parsePositiveInt(maxEntries, 10_000);
  const store = new Map();

  return (req, res, next) => {
    if (typeof skip === 'function' && skip(req)) {
      return next();
    }

    const currentTime = now();
    const key = String(keyGenerator(req) || 'unknown');
    let entry = store.get(key);

    if (!entry || currentTime >= entry.resetAt) {
      if (!entry && store.size >= safeMaxEntries) {
        pruneExpiredEntries(store, currentTime, safeMaxEntries);
      }
      entry = {
        count: 0,
        resetAt: currentTime + safeWindowMs,
      };
      store.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, safeMax - entry.count);
    const resetSeconds = Math.max(
      1,
      Math.ceil((entry.resetAt - currentTime) / 1000)
    );

    res.setHeader('X-RateLimit-Limit', String(safeMax));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(resetSeconds));

    if (entry.count > safeMax) {
      res.setHeader('Retry-After', String(resetSeconds));
      return res.status(429).json({ error: message });
    }

    return next();
  };
}

/**
 * Construit les profils de rate-limiting par défaut (auth, simulation, API générale).
 *
 * @param {NodeJS.ProcessEnv} [env]
 */
export function createDefaultRateLimiters(env = process.env) {
  const windowMs = parsePositiveInt(env.RATE_LIMIT_WINDOW_MS, 60_000);
  const skipInTest = () =>
    env.NODE_ENV === 'test' && env.ENABLE_RATE_LIMIT_IN_TEST !== 'true';

  return {
    authLimiter: createRateLimiter({
      windowMs,
      max: parsePositiveInt(env.RATE_LIMIT_AUTH_MAX, 15),
      message:
        "Trop de tentatives d'authentification, veuillez patienter avant de réessayer.",
      skip: skipInTest,
    }),
    simulateLimiter: createRateLimiter({
      windowMs,
      max: parsePositiveInt(env.RATE_LIMIT_SIMULATE_MAX, 10),
      message:
        'Trop de simulations demandées, veuillez patienter avant de relancer.',
      skip: skipInTest,
    }),
    apiLimiter: createRateLimiter({
      windowMs,
      max: parsePositiveInt(env.RATE_LIMIT_API_MAX, 120),
      message: 'Trop de requêtes API, veuillez ralentir.',
      skip: skipInTest,
    }),
  };
}
