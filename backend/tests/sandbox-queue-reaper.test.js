import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import {
  DEFAULT_SANDBOX_MAX_CONCURRENCY,
  DEFAULT_SANDBOX_MAX_QUEUE_SIZE,
  SANDBOX_CONTAINER_LABEL,
  SANDBOX_V2_PROFILE,
  loadSandboxConfig,
} from '../services/sandboxConfig.js';
import {
  SandboxError,
  buildContainerOptions,
  createSandboxService,
} from '../services/sandboxService.js';

const SAMPLE_PAYLOAD = {
  matchId: 'q_test',
  bot1: { id: 'bot1', name: 'A', class: 'Guerrier' },
  bot2: { id: 'bot2', name: 'B', class: 'Tank' },
  code1: 'def on_tick(g): g.wait()',
  code2: 'def on_tick(g): g.wait()',
};

const SAMPLE_OUT = JSON.stringify({
  log: { metadata: {}, rounds: [], result: { reason: 'MAX_ROUNDS_REACHED' } },
  winner: null,
  finishReason: 'MAX_ROUNDS_REACHED',
});

function createControlledDocker(delayMs = 30) {
  let current = 0;
  let maxObserved = 0;
  const createdOpts = [];
  const removedOrphans = [];

  const docker = {
    modem: {
      demuxStream(stream, stdoutTarget) {
        stream.on('__out', (buf) => stdoutTarget.write(buf));
      },
    },
    async listContainers(opts) {
      assert.deepEqual(opts.filters.label, [`${SANDBOX_CONTAINER_LABEL}=true`]);
      return [{ Id: 'orphan-1' }, { Id: 'orphan-2' }];
    },
    getContainer(id) {
      return {
        async remove(opts) {
          removedOrphans.push({ id, opts });
        },
      };
    },
    async createContainer(options) {
      createdOpts.push(options);
      const stream = new PassThrough();
      let resolveWait;
      const waitPromise = new Promise((r) => {
        resolveWait = r;
      });
      return {
        async attach() {
          return stream;
        },
        async start() {
          current += 1;
          if (current > maxObserved) maxObserved = current;
          setTimeout(() => {
            current -= 1;
            stream.emit('__out', Buffer.from(SAMPLE_OUT));
            stream.push(null);
            resolveWait({ StatusCode: 0 });
          }, delayMs);
        },
        async wait() {
          return waitPromise;
        },
        async kill() {},
        async inspect() {
          return { State: { OOMKilled: false } };
        },
        async remove() {},
      };
    },
  };

  return {
    docker,
    createdOpts,
    removedOrphans,
    getMaxObserved: () => maxObserved,
  };
}

describe('Lot 3 - Issue #166 : File bornée, concurrence & reaper Sandbox', () => {
  it('valide SANDBOX_MAX_CONCURRENCY, SANDBOX_MAX_QUEUE_SIZE et le label', () => {
    assert.equal(DEFAULT_SANDBOX_MAX_CONCURRENCY, 4);
    assert.equal(DEFAULT_SANDBOX_MAX_QUEUE_SIZE, 32);
    assert.equal(SANDBOX_V2_PROFILE.timeoutMs, 8000);

    const cfg = loadSandboxConfig({
      SANDBOX_MAX_CONCURRENCY: '2',
      SANDBOX_MAX_QUEUE_SIZE: '5',
    });
    assert.equal(cfg.maxConcurrency, 2);
    assert.equal(cfg.maxQueueSize, 5);
    assert.throws(() => loadSandboxConfig({ SANDBOX_MAX_CONCURRENCY: '0' }));
    assert.throws(() => loadSandboxConfig({ SANDBOX_MAX_QUEUE_SIZE: '-1' }));

    const opts = buildContainerOptions(cfg);
    assert.equal(opts.Labels[SANDBOX_CONTAINER_LABEL], 'true');
  });

  it('borne la concurrence et rejette SANDBOX_QUEUE_FULL quand la file sature', async () => {
    const fake = createControlledDocker(40);
    const cfg = loadSandboxConfig({
      SANDBOX_MAX_CONCURRENCY: '1',
      SANDBOX_MAX_QUEUE_SIZE: '1',
    });
    const service = createSandboxService({ docker: fake.docker, config: cfg });

    const p1 = service.runMatchInSandbox(SAMPLE_PAYLOAD);
    const p2 = service.runMatchInSandbox(SAMPLE_PAYLOAD);
    assert.equal(service.getQueueStats().active, 1);
    assert.equal(service.getQueueStats().queued, 1);

    await assert.rejects(
      () => service.runMatchInSandbox(SAMPLE_PAYLOAD),
      (err) =>
        err instanceof SandboxError &&
        err.code === 'SANDBOX_QUEUE_FULL' &&
        err.statusCode === 503
    );

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.finishReason, 'MAX_ROUNDS_REACHED');
    assert.equal(r2.finishReason, 'MAX_ROUNDS_REACHED');
    assert.equal(fake.getMaxObserved(), 1);
    assert.equal(service.getQueueStats().active, 0);
    assert.equal(service.getQueueStats().queued, 0);
  });

  it('recalibre les quotas v2 et purge les conteneurs orphelins', async () => {
    const fake = createControlledDocker(5);
    const service = createSandboxService({
      docker: fake.docker,
      config: loadSandboxConfig({}),
    });

    const v2Res = await service.runMatchInSandbox({
      ...SAMPLE_PAYLOAD,
      engineVersion: '2.0.0',
    });
    assert.equal(v2Res.finishReason, 'MAX_ROUNDS_REACHED');

    const reap = await service.reapOrphanContainers();
    assert.deepEqual(reap, { scanned: 2, removed: 2, failed: 0 });
    assert.equal(fake.removedOrphans.length, 2);
    assert.deepEqual(fake.removedOrphans[0].opts, { force: true });
  });
});
