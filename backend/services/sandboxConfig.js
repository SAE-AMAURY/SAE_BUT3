export const DEFAULT_SANDBOX_IMAGE = 'codearena-sandbox:latest';
export const DEFAULT_SANDBOX_TIMEOUT_MS = 5000;
export const DEFAULT_SANDBOX_MEMORY_LIMIT = '128m';
export const DEFAULT_SANDBOX_CPU_CORES = 0.5;
export const DEFAULT_SANDBOX_PIDS_LIMIT = 64;
export const DEFAULT_SANDBOX_MAX_OUTPUT_BYTES = 1048576;
export const DEFAULT_SANDBOX_MAX_CONCURRENCY = 4;
export const DEFAULT_SANDBOX_MAX_QUEUE_SIZE = 32;
export const SANDBOX_CONTAINER_LABEL = 'codearena.sandbox';
export const SANDBOX_V2_PROFILE = Object.freeze({
  timeoutMs: 8000,
  maxOutputBytes: 4 * 1024 * 1024,
});

const MIN_CONTAINER_MEMORY_BYTES = 6 * 1024 * 1024;
const MAX_MEMORY_BYTES = 1024 * 1024 * 1024;
const MAX_TIMEOUT_MS = 60000;
const MAX_CPU_CORES = 4;
const MAX_PIDS_LIMIT = 1024;
const MIN_OUTPUT_BYTES = 256;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

const MEMORY_UNIT_MULTIPLIERS = {
  b: 1,
  k: 1024,
  kb: 1024,
  m: 1024 * 1024,
  mb: 1024 * 1024,
  g: 1024 * 1024 * 1024,
  gb: 1024 * 1024 * 1024,
};

/**
 * Convertit une limite mémoire (entier en octets ou chaîne type "128m") en octets.
 *
 * @param {number|string} value
 * @returns {number}
 */
export function parseMemoryLimit(value) {
  let bytes;

  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
      throw new Error('Limite mémoire sandbox invalide.');
    }
    bytes = value;
  } else if (typeof value === 'string') {
    const match = value
      .trim()
      .match(/^(\d+(?:\.\d+)?)\s*(b|k|kb|m|mb|g|gb)?$/i);
    if (!match) {
      throw new Error(`Limite mémoire sandbox invalide : "${value}".`);
    }
    const amount = Number(match[1]);
    const unit = (match[2] || 'b').toLowerCase();
    const multiplier = MEMORY_UNIT_MULTIPLIERS[unit];
    bytes = Math.floor(amount * multiplier);
  } else {
    throw new Error('Limite mémoire sandbox invalide.');
  }

  if (!Number.isFinite(bytes) || bytes <= 0 || bytes > MAX_MEMORY_BYTES) {
    throw new Error(
      `La limite mémoire sandbox doit être comprise entre 1 et ${MAX_MEMORY_BYTES} octets.`
    );
  }

  return bytes;
}

/**
 * Indique si l'exécution via la sandbox Docker est activée.
 *
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {boolean}
 */
export function isSandboxEnabled(env = process.env) {
  return env?.SANDBOX_ENABLED === 'true';
}

function parsePositiveInt(rawValue, defaultValue, min, max, label) {
  const value =
    rawValue === undefined || rawValue === null || rawValue === ''
      ? defaultValue
      : Number(rawValue);

  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(
      `${label} doit être un entier compris entre ${min} et ${max}.`
    );
  }
  return value;
}

function parsePositiveFloat(rawValue, defaultValue, min, max, label) {
  const value =
    rawValue === undefined || rawValue === null || rawValue === ''
      ? defaultValue
      : Number(rawValue);

  if (!Number.isFinite(value) || value <= 0 || value < min || value > max) {
    throw new Error(`${label} doit être compris entre ${min} et ${max}.`);
  }
  return value;
}

/**
 * Charge et valide la configuration de ressources et d'isolation de la sandbox.
 *
 * @param {NodeJS.ProcessEnv} [env=process.env]
 */
export function loadSandboxConfig(env = process.env) {
  const rawImage = env?.SANDBOX_IMAGE ?? DEFAULT_SANDBOX_IMAGE;
  if (typeof rawImage !== 'string' || !rawImage.trim()) {
    throw new Error("L'image Docker de la sandbox est requise.");
  }

  const timeoutMs = parsePositiveInt(
    env?.SANDBOX_TIMEOUT_MS,
    DEFAULT_SANDBOX_TIMEOUT_MS,
    1,
    MAX_TIMEOUT_MS,
    'SANDBOX_TIMEOUT_MS'
  );

  const memoryBytes = parseMemoryLimit(
    env?.SANDBOX_MEMORY_LIMIT ?? DEFAULT_SANDBOX_MEMORY_LIMIT
  );
  if (memoryBytes < MIN_CONTAINER_MEMORY_BYTES) {
    throw new Error(
      `SANDBOX_MEMORY_LIMIT doit être au moins de ${MIN_CONTAINER_MEMORY_BYTES} octets.`
    );
  }

  const cpuCores = parsePositiveFloat(
    env?.SANDBOX_CPU_CORES,
    DEFAULT_SANDBOX_CPU_CORES,
    0.05,
    MAX_CPU_CORES,
    'SANDBOX_CPU_CORES'
  );

  const pidsLimit = parsePositiveInt(
    env?.SANDBOX_PIDS_LIMIT,
    DEFAULT_SANDBOX_PIDS_LIMIT,
    1,
    MAX_PIDS_LIMIT,
    'SANDBOX_PIDS_LIMIT'
  );

  const maxOutputBytes = parsePositiveInt(
    env?.SANDBOX_MAX_OUTPUT_BYTES,
    DEFAULT_SANDBOX_MAX_OUTPUT_BYTES,
    MIN_OUTPUT_BYTES,
    MAX_OUTPUT_BYTES,
    'SANDBOX_MAX_OUTPUT_BYTES'
  );

  const maxConcurrency = parsePositiveInt(
    env?.SANDBOX_MAX_CONCURRENCY,
    DEFAULT_SANDBOX_MAX_CONCURRENCY,
    1,
    32,
    'SANDBOX_MAX_CONCURRENCY'
  );

  const maxQueueSize = parsePositiveInt(
    env?.SANDBOX_MAX_QUEUE_SIZE,
    DEFAULT_SANDBOX_MAX_QUEUE_SIZE,
    0,
    500,
    'SANDBOX_MAX_QUEUE_SIZE'
  );

  return {
    image: rawImage.trim(),
    timeoutMs,
    memoryBytes,
    cpuCores,
    nanoCpus: Math.round(cpuCores * 1_000_000_000),
    pidsLimit,
    maxOutputBytes,
    maxConcurrency,
    maxQueueSize,
  };
}
