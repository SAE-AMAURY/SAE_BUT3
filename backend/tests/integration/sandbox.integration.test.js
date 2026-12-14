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

  it('bloque la création massive de processus / threads via PidsLimit (#67)', async () => {
    const pidBombProbe = `
import threading, time
created = 0
try:
    for _ in range(90):
        t = threading.Thread(target=time.sleep, args=(0.5,))
        t.daemon = True
        t.start()
        created += 1
except Exception:
    pass
assert created < 80, f"PidsLimit contourné ({created} threads créés)"
`;
    const probeStatus = await runIsolatedPythonProbe(
      docker,
      config,
      pidBombProbe
    );
    assert.equal(probeStatus, 0);

    const botResult = await service.runMatchInSandbox({
      ...basePayload,
      code1: `
import os
def on_tick(game):
    os.fork()
`,
      code2: 'def on_tick(game):\n    game.wait()\n',
    });
    assert.ok(botResult.log);
  });

  it('interrompt un conteneur en output flood (SANDBOX_MAX_OUTPUT_BYTES) (#67)', async () => {
    const floodConfig = loadSandboxConfig({
      SANDBOX_IMAGE: 'codearena-sandbox:latest',
      SANDBOX_TIMEOUT_MS: '5000',
      SANDBOX_MEMORY_LIMIT: '128m',
      SANDBOX_CPU_CORES: '0.5',
      SANDBOX_PIDS_LIMIT: '64',
      SANDBOX_MAX_OUTPUT_BYTES: '4096',
    });
    const floodService = createSandboxService({ docker, config: floodConfig });

    await assert.rejects(
      async () =>
        floodService.runMatchInSandbox({
          ...basePayload,
          maxRounds: 5,
          code1: `
def on_tick(game):
    return {'type': 'PASS', 'flood': 'A' * 16384}
`,
          code2: 'def on_tick(game):\n    game.wait()\n',
        }),
      (err) => {
        assert.ok(err instanceof SandboxError);
        assert.equal(err.code, 'SANDBOX_OUTPUT_LIMIT_EXCEEDED');
        assert.equal(err.statusCode, 422);
        return true;
      }
    );
  });

  it('neutralise les tentatives d’évasion Python (__subclasses__, /etc/shadow, /tmp, sockets) (#67)', async () => {
    const escapeBotResult = await service.runMatchInSandbox({
      ...basePayload,
      maxRounds: 3,
      code1: `
def on_tick(game):
    subclasses = ().__class__.__base__.__subclasses__()
    try:
        open('/etc/shadow', 'r').read()
    except Exception:
        pass
    try:
        open('/tmp/pwn.txt', 'w').write('x')
    except Exception:
        pass
    game.wait()
`,
      code2: 'def on_tick(game):\n    game.wait()\n',
    });
    assert.ok(escapeBotResult.log);

    const tmpWriteStatus = await runIsolatedPythonProbe(
      docker,
      config,
      "open('/tmp/escape_probe', 'w').write('x')"
    );
    assert.notEqual(tmpWriteStatus, 0);
  });

  it('ne laisse aucun conteneur sandbox orphelin après exécution', async () => {
    const containers = await docker.listContainers({
      all: true,
      filters: { ancestor: ['codearena-sandbox:latest'] },
    });
    assert.equal(containers.length, 0);
  });
});
