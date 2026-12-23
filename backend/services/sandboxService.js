import { PassThrough } from 'node:stream';
import Docker from 'dockerode';
import {
  SANDBOX_CONTAINER_LABEL,
  SANDBOX_V2_PROFILE,
  loadSandboxConfig,
} from './sandboxConfig.js';

/**
 * Erreur typée remontée lors d'un échec ou dépassement de quota dans la sandbox Docker.
 */
export class SandboxError extends Error {
  constructor(statusCode, code, message, details = null) {
    super(message);
    this.name = 'SandboxError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

/**
 * Construit les options de création de conteneur Dockerode avec isolation réseau et quotas stricts.
 *
 * @param {ReturnType<typeof loadSandboxConfig>} config
 */
export function buildContainerOptions(config) {
  return {
    Image: config.image,
    User: '1000:1000',
    Labels: {
      [SANDBOX_CONTAINER_LABEL]: 'true',
    },
    NetworkDisabled: true,
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    OpenStdin: true,
    StdinOnce: true,
    Tty: false,
    HostConfig: {
      NetworkMode: 'none',
      Memory: config.memoryBytes,
      MemorySwap: config.memoryBytes,
      NanoCpus: config.nanoCpus,
      PidsLimit: config.pidsLimit,
      ReadonlyRootfs: true,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges:true'],
      AutoRemove: false,
      Ulimits: [{ Name: 'nofile', Soft: 64, Hard: 64 }],
    },
  };
}

function validateMatchPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new SandboxError(
      400,
      'SANDBOX_INVALID_PAYLOAD',
      'Le payload transmis à la sandbox est invalide.'
    );
  }
  if (!payload.bot1 || !payload.bot2) {
    throw new SandboxError(
      400,
      'SANDBOX_INVALID_PAYLOAD',
      'Les configurations bot1 et bot2 sont obligatoires.'
    );
  }
  if (typeof payload.code1 !== 'string' || typeof payload.code2 !== 'string') {
    throw new SandboxError(
      400,
      'SANDBOX_INVALID_PAYLOAD',
      'Les scripts code1 et code2 sont obligatoires.'
    );
  }
}

function waitForStreamEnd(stream, fallbackMs = 150) {
  if (!stream || stream.readableEnded || stream.destroyed) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stream.removeListener('end', finish);
      stream.removeListener('close', finish);
      resolve();
    };
    const timer = setTimeout(finish, fallbackMs);
    stream.once('end', finish);
    stream.once('close', finish);
  });
}

function parseJudgeOutput(stdoutText) {
  const trimmed = stdoutText.trim();
  if (!trimmed) {
    throw new SandboxError(
      502,
      'SANDBOX_INVALID_OUTPUT',
      'La sandbox n’a produit aucune sortie JSON.'
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    throw new SandboxError(
      502,
      'SANDBOX_INVALID_OUTPUT',
      'La sortie de la sandbox n’est pas un JSON valide.',
      error.message
    );
  }

  if (!parsed || typeof parsed !== 'object' || !parsed.log) {
    throw new SandboxError(
      502,
      'SANDBOX_INVALID_OUTPUT',
      'La structure JSON retournée par la sandbox est incomplète.'
    );
  }

  return {
    log: parsed.log,
    winner: parsed.winner ?? null,
    finishReason: parsed.finishReason ?? parsed.log?.result?.reason ?? null,
  };
}

/**
 * Construit le service d'exécution de matchs dans des conteneurs Docker éphémères isolés.
 */
export function createSandboxService({
  docker = null,
  config = null,
  env = process.env,
} = {}) {
  const baseConfig = config || loadSandboxConfig(env);
  let dockerClient = docker;
  let activeCount = 0;
  const waitQueue = [];

  function getDockerClient() {
    if (!dockerClient) {
      dockerClient = new Docker();
    }
    return dockerClient;
  }

  function acquireSlot() {
    if (activeCount < baseConfig.maxConcurrency) {
      activeCount += 1;
      return Promise.resolve();
    }
    if (waitQueue.length >= baseConfig.maxQueueSize) {
      return Promise.reject(
        new SandboxError(
          503,
          'SANDBOX_QUEUE_FULL',
          'La file d’exécution de la sandbox est saturée. Veuillez réessayer.'
        )
      );
    }
    return new Promise((resolve) => {
      waitQueue.push(resolve);
    });
  }

  function releaseSlot() {
    const next = waitQueue.shift();
    if (next) {
      next();
    } else {
      activeCount = Math.max(0, activeCount - 1);
    }
  }

  async function executeInContainer(matchPayload, overrides = {}) {
    const isV2 = String(matchPayload?.engineVersion ?? '').startsWith('2.');
    const effectiveConfig = {
      ...baseConfig,
      timeoutMs: isV2
        ? Math.max(baseConfig.timeoutMs, SANDBOX_V2_PROFILE.timeoutMs)
        : baseConfig.timeoutMs,
      maxOutputBytes: isV2
        ? Math.max(baseConfig.maxOutputBytes, SANDBOX_V2_PROFILE.maxOutputBytes)
        : baseConfig.maxOutputBytes,
      ...(overrides.timeoutMs !== undefined
        ? { timeoutMs: Number(overrides.timeoutMs) }
        : {}),
      ...(overrides.maxOutputBytes !== undefined
        ? { maxOutputBytes: Number(overrides.maxOutputBytes) }
        : {}),
    };

    const client = getDockerClient();
    let container = null;
    let stream = null;
    let timer = null;
    let timedOut = false;
    let outputExceeded = false;

    const stdoutStream = new PassThrough();
    const stderrStream = new PassThrough();
    const stdoutChunks = [];
    const stderrChunks = [];
    let totalOutputBytes = 0;

    const forceKillContainer = () => {
      if (container) {
        container.kill({ signal: 'SIGKILL' }).catch(() => {});
      }
      if (stream && !stream.destroyed) {
        stream.destroy();
      }
    };

    const onOutputChunk = (targetList) => (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalOutputBytes += buf.length;
      if (totalOutputBytes > effectiveConfig.maxOutputBytes) {
        if (!outputExceeded) {
          outputExceeded = true;
          forceKillContainer();
        }
        return;
      }
      targetList.push(buf);
    };

    stdoutStream.on('data', onOutputChunk(stdoutChunks));
    stderrStream.on('data', onOutputChunk(stderrChunks));

    try {
      try {
        container = await client.createContainer(
          buildContainerOptions(effectiveConfig)
        );
      } catch (error) {
        throw new SandboxError(
          503,
          'SANDBOX_UNAVAILABLE',
          'Impossible de créer le conteneur sandbox Docker.',
          error.message
        );
      }

      stream = await container.attach({
        stream: true,
        stdin: true,
        stdout: true,
        stderr: true,
        hijack: true,
      });
      stream.on('error', () => {});

      client.modem.demuxStream(stream, stdoutStream, stderrStream);

      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          forceKillContainer();
          reject(
            new SandboxError(
              504,
              'SANDBOX_TIMEOUT',
              'La simulation dans la sandbox a dépassé le délai maximal autorisé.'
            )
          );
        }, effectiveConfig.timeoutMs);
      });

      await container.start();

      const serializedInput = JSON.stringify(matchPayload);
      stream.write(serializedInput);
      stream.end();

      const waitResult = await Promise.race([container.wait(), timeoutPromise]);

      if (timer) {
        clearTimeout(timer);
        timer = null;
      }

      await waitForStreamEnd(stream);

      if (timedOut) {
        throw new SandboxError(
          504,
          'SANDBOX_TIMEOUT',
          'La simulation dans la sandbox a dépassé le délai maximal autorisé.'
        );
      }

      if (outputExceeded) {
        throw new SandboxError(
          422,
          'SANDBOX_OUTPUT_LIMIT_EXCEEDED',
          'La sortie de la simulation dépasse la limite autorisée.'
        );
      }

      const exitCode = waitResult?.StatusCode ?? 1;
      const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim();

      if (exitCode !== 0) {
        let oomKilled = false;
        try {
          const inspectData = await container.inspect();
          oomKilled = Boolean(inspectData?.State?.OOMKilled);
        } catch {
          oomKilled = false;
        }

        if (oomKilled) {
          throw new SandboxError(
            422,
            'SANDBOX_MEMORY_LIMIT_EXCEEDED',
            'La simulation a dépassé la limite mémoire allouée.'
          );
        }

        throw new SandboxError(
          502,
          'SANDBOX_EXECUTION_FAILED',
          "L'exécution du match dans la sandbox a échoué.",
          stderrText || `Exit code ${exitCode}`
        );
      }

      const stdoutText = Buffer.concat(stdoutChunks).toString('utf8');
      return parseJudgeOutput(stdoutText);
    } catch (error) {
      if (error instanceof SandboxError) {
        throw error;
      }
      throw new SandboxError(
        502,
        'SANDBOX_EXECUTION_FAILED',
        "Erreur lors de l'exécution dans la sandbox Docker.",
        error?.message || null
      );
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
      stdoutStream.destroy();
      stderrStream.destroy();
      if (stream && !stream.destroyed) {
        stream.destroy();
      }
      if (container) {
        await container.remove({ force: true }).catch(() => {});
      }
    }
  }

  return {
    config: baseConfig,

    getQueueStats() {
      return {
        active: activeCount,
        queued: waitQueue.length,
        maxConcurrency: baseConfig.maxConcurrency,
        maxQueueSize: baseConfig.maxQueueSize,
      };
    },

    async reapOrphanContainers() {
      const client = getDockerClient();
      if (typeof client.listContainers !== 'function') {
        return { scanned: 0, removed: 0, failed: 0 };
      }
      const containers = await client.listContainers({
        all: true,
        filters: { label: [`${SANDBOX_CONTAINER_LABEL}=true`] },
      });
      let removed = 0;
      let failed = 0;
      for (const info of Array.isArray(containers) ? containers : []) {
        try {
          const orphan = client.getContainer(info.Id);
          await orphan.remove({ force: true });
          removed += 1;
        } catch {
          failed += 1;
        }
      }
      return {
        scanned: Array.isArray(containers) ? containers.length : 0,
        removed,
        failed,
      };
    },

    async runMatchInSandbox(matchPayload, overrides = {}) {
      validateMatchPayload(matchPayload);
      await acquireSlot();
      try {
        return await executeInContainer(matchPayload, overrides);
      } finally {
        releaseSlot();
      }
    },
  };
}
