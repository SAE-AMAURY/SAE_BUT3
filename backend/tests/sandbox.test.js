import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import {
  DEFAULT_SANDBOX_IMAGE,
  DEFAULT_SANDBOX_TIMEOUT_MS,
  DEFAULT_SANDBOX_MEMORY_LIMIT,
  DEFAULT_SANDBOX_CPU_CORES,
  DEFAULT_SANDBOX_PIDS_LIMIT,
  DEFAULT_SANDBOX_MAX_OUTPUT_BYTES,
  parseMemoryLimit,
  loadSandboxConfig,
  isSandboxEnabled,
} from '../services/sandboxConfig.js';
import {
  SandboxError,
  buildContainerOptions,
  createSandboxService,
} from '../services/sandboxService.js';
import { createSimulationService } from '../services/simulationService.js';
import { createSimulateHandler } from '../routes/simulation.js';

function encodeDockerStreamFrame(streamType, payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  const header = Buffer.alloc(8);
  header.writeUInt8(streamType, 0);
  header.writeUInt32BE(buf.length, 4);
  return Buffer.concat([header, buf]);
}

function createFakeDocker({
  stdoutText = '',
  stderrText = '',
  statusCode = 0,
  oomKilled = false,
  waitDelayMs = 5,
  hangForever = false,
  chunkStream = false,
} = {}) {
  const calls = {
    createContainer: [],
    start: 0,
    kill: [],
    remove: [],
    inspect: 0,
    stdinReceived: '',
  };

  let containerRef = null;

  const docker = {
    modem: {
      demuxStream(stream, stdoutTarget, stderrTarget) {
        stream.on('__docker_out', ({ type, chunk }) => {
          if (type === 1) {
            stdoutTarget.write(chunk);
          } else if (type === 2) {
            stderrTarget.write(chunk);
          }
        });
      },
    },
    async createContainer(options) {
      calls.createContainer.push(options);

      const stream = new PassThrough();
      stream.on('data', (chunk) => {
        calls.stdinReceived += chunk.toString('utf8');
      });

      let resolveWait;
      const waitPromise = new Promise((resolve) => {
        resolveWait = resolve;
      });
      let finished = false;
      let timer = null;

      const finishContainer = (code) => {
        if (finished) return;
        finished = true;
        if (timer) clearTimeout(timer);
        if (stdoutText) {
          if (chunkStream) {
            const half = Math.ceil(stdoutText.length / 2);
            stream.emit('__docker_out', {
              type: 1,
              chunk: Buffer.from(stdoutText.slice(0, half)),
            });
            stream.emit('__docker_out', {
              type: 1,
              chunk: Buffer.from(stdoutText.slice(half)),
            });
          } else {
            stream.emit('__docker_out', {
              type: 1,
              chunk: Buffer.from(stdoutText),
            });
          }
        }
        if (stderrText) {
          stream.emit('__docker_out', {
            type: 2,
            chunk: Buffer.from(stderrText),
          });
        }
        stream.push(null);
        resolveWait({ StatusCode: code });
      };

      containerRef = {
        id: 'fake-container-id-123',
        async attach() {
          return stream;
        },
        async start() {
          calls.start += 1;
          if (!hangForever) {
            timer = setTimeout(() => finishContainer(statusCode), waitDelayMs);
          }
        },
        async wait() {
          return waitPromise;
        },
        async kill(opts) {
          calls.kill.push(opts || {});
          finishContainer(137);
        },
        async inspect() {
          calls.inspect += 1;
          return {
            State: {
              OOMKilled: oomKilled,
              ExitCode: statusCode,
            },
          };
        },
        async remove(opts) {
          calls.remove.push(opts || {});
        },
      };

      return containerRef;
    },
  };

  return { docker, calls };
}

const SAMPLE_MATCH_OUTPUT = {
  log: {
    metadata: {
      matchId: 'match_sandbox_1',
      maxRounds: 20,
      grid: { width: 10, height: 6, obstacles: [] },
      bots: [
        { id: 'bot1', name: 'Alpha', class: 'Guerrier' },
        { id: 'bot2', name: 'Omega', class: 'Guerrier' },
      ],
    },
    rounds: [{ roundNumber: 1, turns: [] }],
    result: {
      winnerId: 'bot1',
      reason: 'ELIMINATION',
      totalRounds: 1,
      finalBots: [],
    },
  },
  winner: { id: 'bot1', name: 'Alpha', class: 'Guerrier', hp: 100 },
  finishReason: 'ELIMINATION',
};

const SAMPLE_MATCH_PAYLOAD = {
  matchId: 'match_sandbox_1',
  maxRounds: 20,
  gridOptions: { width: 10, height: 6, obstacles: [] },
  bot1: {
    id: 'bot1',
    name: 'Alpha',
    class: 'Guerrier',
    maxHp: 100,
    hp: 100,
    range: 1,
    damage: 25,
    maxAp: 3,
  },
  bot2: {
    id: 'bot2',
    name: 'Omega',
    class: 'Guerrier',
    maxHp: 100,
    hp: 100,
    range: 1,
    damage: 25,
    maxAp: 3,
  },
  code1: 'def on_tick(g): g.attack()',
  code2: 'def on_tick(g): g.wait()',
};

describe('Issues #38 & #39 - Sandbox Config & Dockerode Service', () => {
  describe('sandboxConfig.js (Issue #39)', () => {
    it('parse correctement les limites mémoire en octets', () => {
      assert.equal(parseMemoryLimit(DEFAULT_SANDBOX_MEMORY_LIMIT), 134217728);
      assert.equal(parseMemoryLimit('128m'), 128 * 1024 * 1024);
      assert.equal(parseMemoryLimit('64MB'), 64 * 1024 * 1024);
      assert.equal(parseMemoryLimit('512k'), 512 * 1024);
      assert.equal(parseMemoryLimit('1g'), 1024 * 1024 * 1024);
      assert.equal(parseMemoryLimit(33554432), 33554432);
    });

    it('rejette les limites mémoire invalides ou hors bornes', () => {
      assert.throws(() => parseMemoryLimit('0'), /mémoire/i);
      assert.throws(() => parseMemoryLimit('-128m'), /mémoire/i);
      assert.throws(() => parseMemoryLimit('abc'), /mémoire/i);
      assert.throws(() => parseMemoryLimit('4g'), /mémoire/i);
    });

    it('charge les valeurs par défaut sécurisées et valide les surcharges', () => {
      const defaults = loadSandboxConfig({});
      assert.equal(defaults.image, DEFAULT_SANDBOX_IMAGE);
      assert.equal(defaults.timeoutMs, DEFAULT_SANDBOX_TIMEOUT_MS);
      assert.equal(defaults.memoryBytes, 134217728);
      assert.equal(defaults.cpuCores, DEFAULT_SANDBOX_CPU_CORES);
      assert.equal(defaults.nanoCpus, 500000000);
      assert.equal(defaults.pidsLimit, DEFAULT_SANDBOX_PIDS_LIMIT);
      assert.equal(defaults.maxOutputBytes, DEFAULT_SANDBOX_MAX_OUTPUT_BYTES);

      const custom = loadSandboxConfig({
        SANDBOX_IMAGE: 'custom-sandbox:v1',
        SANDBOX_TIMEOUT_MS: '4000',
        SANDBOX_MEMORY_LIMIT: '96m',
        SANDBOX_CPU_CORES: '0.25',
        SANDBOX_PIDS_LIMIT: '32',
        SANDBOX_MAX_OUTPUT_BYTES: '65536',
      });
      assert.equal(custom.image, 'custom-sandbox:v1');
      assert.equal(custom.timeoutMs, 4000);
      assert.equal(custom.memoryBytes, 96 * 1024 * 1024);
      assert.equal(custom.nanoCpus, 250000000);
      assert.equal(custom.pidsLimit, 32);
      assert.equal(custom.maxOutputBytes, 65536);

      assert.throws(() => loadSandboxConfig({ SANDBOX_TIMEOUT_MS: '0' }));
      assert.throws(() => loadSandboxConfig({ SANDBOX_CPU_CORES: '-1' }));
      assert.throws(() => loadSandboxConfig({ SANDBOX_PIDS_LIMIT: '0' }));
    });

    it('isSandboxEnabled ne s’active que pour SANDBOX_ENABLED=true', () => {
      assert.equal(isSandboxEnabled({}), false);
      assert.equal(isSandboxEnabled({ SANDBOX_ENABLED: 'false' }), false);
      assert.equal(isSandboxEnabled({ SANDBOX_ENABLED: 'true' }), true);
    });
  });

  describe('buildContainerOptions & sandboxService.js (Issues #38 & #39)', () => {
    it('construit une configuration Docker strictement isolée sans réseau avec quotas', () => {
      const config = loadSandboxConfig({});
      const opts = buildContainerOptions(config);

      assert.equal(opts.Image, 'codearena-sandbox:latest');
      assert.equal(opts.User, '1000:1000');
      assert.equal(opts.NetworkDisabled, true);
      assert.equal(opts.AttachStdin, true);
      assert.equal(opts.AttachStdout, true);
      assert.equal(opts.AttachStderr, true);
      assert.equal(opts.OpenStdin, true);
      assert.equal(opts.StdinOnce, true);
      assert.equal(opts.Tty, false);

      assert.equal(opts.HostConfig.NetworkMode, 'none');
      assert.equal(opts.HostConfig.Memory, 134217728);
      assert.equal(opts.HostConfig.MemorySwap, 134217728);
      assert.equal(opts.HostConfig.NanoCpus, 500000000);
      assert.equal(opts.HostConfig.PidsLimit, 64);
      assert.equal(opts.HostConfig.ReadonlyRootfs, true);
      assert.deepEqual(opts.HostConfig.CapDrop, ['ALL']);
      assert.deepEqual(opts.HostConfig.SecurityOpt, ['no-new-privileges:true']);
      assert.equal(opts.HostConfig.AutoRemove, false);
      assert.deepEqual(opts.HostConfig.Ulimits, [
        { Name: 'nofile', Soft: 64, Hard: 64 },
      ]);
    });

    it('exécute un match nominal, parse la sortie JSON et supprime le conteneur', async () => {
      const { docker, calls } = createFakeDocker({
        stdoutText: JSON.stringify(SAMPLE_MATCH_OUTPUT) + '\n',
        statusCode: 0,
      });

      const service = createSandboxService({
        docker,
        config: loadSandboxConfig({}),
      });

      const result = await service.runMatchInSandbox(SAMPLE_MATCH_PAYLOAD);

      assert.equal(calls.createContainer.length, 1);
      assert.equal(calls.start, 1);
      assert.equal(calls.remove.length, 1);
      assert.deepEqual(calls.remove[0], { force: true });

      const sentPayload = JSON.parse(calls.stdinReceived);
      assert.equal(sentPayload.matchId, 'match_sandbox_1');
      assert.equal(result.finishReason, 'ELIMINATION');
      assert.equal(result.winner.id, 'bot1');
      assert.equal(result.log.metadata.matchId, 'match_sandbox_1');
    });

    it('tue le conteneur après dépassement du timeout et rejette SANDBOX_TIMEOUT (504)', async () => {
      const { docker, calls } = createFakeDocker({
        hangForever: true,
      });

      const service = createSandboxService({
        docker,
        config: loadSandboxConfig({ SANDBOX_TIMEOUT_MS: '80' }),
      });

      await assert.rejects(
        async () => service.runMatchInSandbox(SAMPLE_MATCH_PAYLOAD),
        (err) => {
          assert.ok(err instanceof SandboxError);
          assert.equal(err.code, 'SANDBOX_TIMEOUT');
          assert.equal(err.statusCode, 504);
          return true;
        }
      );

      assert.equal(calls.kill.length, 1);
      assert.deepEqual(calls.kill[0], { signal: 'SIGKILL' });
      assert.equal(calls.remove.length, 1);
      assert.deepEqual(calls.remove[0], { force: true });
    });

    it('détecte un OOMKilled et rejette SANDBOX_MEMORY_LIMIT_EXCEEDED (422)', async () => {
      const { docker, calls } = createFakeDocker({
        statusCode: 137,
        oomKilled: true,
      });

      const service = createSandboxService({
        docker,
        config: loadSandboxConfig({}),
      });

      await assert.rejects(
        async () => service.runMatchInSandbox(SAMPLE_MATCH_PAYLOAD),
        (err) => {
          assert.ok(err instanceof SandboxError);
          assert.equal(err.code, 'SANDBOX_MEMORY_LIMIT_EXCEEDED');
          assert.equal(err.statusCode, 422);
          return true;
        }
      );

      assert.equal(calls.inspect, 1);
      assert.equal(calls.remove.length, 1);
    });

    it('interrompt un conteneur qui dépasse maxOutputBytes et nettoie', async () => {
      const { docker, calls } = createFakeDocker({
        stdoutText: 'x'.repeat(2048),
        statusCode: 0,
      });

      const service = createSandboxService({
        docker,
        config: loadSandboxConfig({ SANDBOX_MAX_OUTPUT_BYTES: '512' }),
      });

      await assert.rejects(
        async () => service.runMatchInSandbox(SAMPLE_MATCH_PAYLOAD),
        (err) => {
          assert.ok(err instanceof SandboxError);
          assert.equal(err.code, 'SANDBOX_OUTPUT_LIMIT_EXCEEDED');
          assert.equal(err.statusCode, 422);
          return true;
        }
      );

      assert.equal(calls.kill.length, 1);
      assert.equal(calls.remove.length, 1);
    });

    it('rejette SANDBOX_INVALID_OUTPUT (502) si stdout n’est pas du JSON valide', async () => {
      const { docker, calls } = createFakeDocker({
        stdoutText: 'not-valid-json',
        statusCode: 0,
      });

      const service = createSandboxService({
        docker,
        config: loadSandboxConfig({}),
      });

      await assert.rejects(
        async () => service.runMatchInSandbox(SAMPLE_MATCH_PAYLOAD),
        (err) => {
          assert.ok(err instanceof SandboxError);
          assert.equal(err.code, 'SANDBOX_INVALID_OUTPUT');
          assert.equal(err.statusCode, 502);
          return true;
        }
      );

      assert.equal(calls.remove.length, 1);
    });
  });

  describe('Intégration avec simulationService et routes/simulation.js', () => {
    it('retourne mode=sandbox via createSimulationService', async () => {
      const { docker } = createFakeDocker({
        stdoutText: JSON.stringify(SAMPLE_MATCH_OUTPUT) + '\n',
        statusCode: 0,
      });
      const sandboxService = createSandboxService({
        docker,
        config: loadSandboxConfig({}),
      });
      const simService = createSimulationService({
        db: { query: async () => ({ rows: [] }) },
        sandboxRunner: (payload) => sandboxService.runMatchInSandbox(payload),
      });

      const simResult = await simService.runSimulation({
        bot1: {
          code: 'def on_tick(g): g.attack()',
          class: 'Guerrier',
          name: 'Alpha',
        },
        bot2: {
          code: 'def on_tick(g): g.wait()',
          class: 'Guerrier',
          name: 'Omega',
        },
      });

      assert.equal(simResult.mode, 'sandbox');
      assert.equal(simResult.winner.id, 'bot1');
      assert.equal(simResult.finishReason, 'ELIMINATION');
    });

    it('mappe SandboxError sur le bon code HTTP dans createSimulateHandler', async () => {
      const handler = createSimulateHandler(null, {
        async runSimulation() {
          throw new SandboxError(
            504,
            'SANDBOX_TIMEOUT',
            'La simulation dans la sandbox a dépassé le délai maximal autorisé.'
          );
        },
      });

      const res = {
        statusCode: 200,
        body: null,
        status(code) {
          this.statusCode = code;
          return this;
        },
        json(payload) {
          this.body = payload;
          return this;
        },
      };

      await handler({ body: {} }, res);
      assert.equal(res.statusCode, 504);
      assert.equal(res.body.code, 'SANDBOX_TIMEOUT');
    });

    it('encodeDockerStreamFrame helper sanity', () => {
      const frame = encodeDockerStreamFrame(1, 'ok');
      assert.equal(frame.readUInt8(0), 1);
      assert.equal(frame.readUInt32BE(4), 2);
    });
  });
});
