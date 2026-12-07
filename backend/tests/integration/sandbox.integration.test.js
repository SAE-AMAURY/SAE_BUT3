import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Docker from 'dockerode';
import { loadSandboxConfig } from '../../services/sandboxConfig.js';
import {
  SandboxError,
  buildContainerOptions,
  createSandboxService,
} from '../../services/sandboxService.js';

const basePayload = {
  matchId: 'integration_match_1',
  maxRounds: 20,
  gridOptions: { width: 10, height: 6, obstacles: [{ x: 4, y: 2 }] },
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
};

async function runIsolatedPythonProbe(docker, config, pythonSnippet) {
  const containerOptions = {
    ...buildContainerOptions(config),
    Entrypoint: ['python3', '-I', '-c', pythonSnippet],
    AttachStdin: false,
    OpenStdin: false,
    StdinOnce: false,
  };

  const container = await docker.createContainer(containerOptions);
  try {
    await container.start();
    const waitResult = await container.wait();
    return waitResult.StatusCode;
  } finally {
    await container.remove({ force: true }).catch(() => {});
  }
}

describe('Intégration Docker Sandbox réelle (Issues #37, #38, #39)', () => {
  const docker = new Docker();
  const config = loadSandboxConfig({
    SANDBOX_IMAGE: 'codearena-sandbox:latest',
    SANDBOX_TIMEOUT_MS: '5000',
    SANDBOX_MEMORY_LIMIT: '128m',
    SANDBOX_CPU_CORES: '0.5',
    SANDBOX_PIDS_LIMIT: '64',
  });
  const service = createSandboxService({ docker, config });

  it('exécute un match complet dans un conteneur éphémère isolé', async () => {
    const result = await service.runMatchInSandbox({
      ...basePayload,
      code1: `
def on_tick(game):
    enemy = game.nearest_enemy()
    if game.distance_to(enemy) <= game.self.range:
        game.attack(enemy)
    else:
        game.move_towards(enemy)
`,
      code2: `
def on_tick(game):
    game.wait()
`,
    });

    assert.equal(result.finishReason, 'ELIMINATION');
    assert.equal(result.winner.id, 'bot1');
    assert.ok(result.log.rounds.length > 0);
  });

  it('bloque le réseau (--network none) et le système de fichiers en lecture seule', async () => {
    const netStatus = await runIsolatedPythonProbe(
      docker,
      config,
      "import socket; socket.create_connection(('1.1.1.1', 53), timeout=1)"
    );
    assert.notEqual(netStatus, 0);

    const fsStatus = await runIsolatedPythonProbe(
      docker,
      config,
      "open('/app/test_write', 'w').write('x')"
    );
    assert.notEqual(fsStatus, 0);
  });

  it('force l’arrêt après 5 secondes sur boucle infinie (#39)', async () => {
    const start = Date.now();
    await assert.rejects(
      async () =>
        service.runMatchInSandbox({
          ...basePayload,
          code1: 'def on_tick(game):\n    while True:\n        pass\n',
          code2: 'def on_tick(game):\n    game.wait()\n',
        }),
      (err) => {
        assert.ok(err instanceof SandboxError);
        assert.equal(err.code, 'SANDBOX_TIMEOUT');
        assert.equal(err.statusCode, 504);
        return true;
      }
    );
    const elapsedMs = Date.now() - start;
    assert.ok(
      elapsedMs >= 4500 && elapsedMs < 8000,
      `Durée timeout inattendue: ${elapsedMs}ms`
    );
  });

  it('applique la limite mémoire 128 Mo et détecte OOMKilled (#39)', async () => {
    await assert.rejects(
      async () =>
        service.runMatchInSandbox({
          ...basePayload,
          code1: `
def on_tick(game):
    hog = 'X' * (220 * 1024 * 1024)
    return {'type': 'PASS', 'len': len(hog)}
`,
          code2: 'def on_tick(game):\n    game.wait()\n',
        }),
      (err) => {
        assert.ok(err instanceof SandboxError);
        assert.equal(err.code, 'SANDBOX_MEMORY_LIMIT_EXCEEDED');
        assert.equal(err.statusCode, 422);
        return true;
      }
    );
  });

  it('ne laisse aucun conteneur sandbox orphelin après exécution', async () => {
    const containers = await docker.listContainers({
      all: true,
      filters: { ancestor: ['codearena-sandbox:latest'] },
    });
    assert.equal(containers.length, 0);
  });
});
