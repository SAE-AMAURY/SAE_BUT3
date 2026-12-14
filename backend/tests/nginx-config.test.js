import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const nginxConfPath = path.resolve(
  __dirname,
  '../../deploy/nginx/codearena.conf'
);

function stripNginxComments(raw) {
  return raw
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
}

function extractLocationBlock(configText, locationExpr) {
  const escaped = locationExpr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = configText.match(
    new RegExp(`location\\s+${escaped}\\s*\\{([\\s\\S]*?)\\}`)
  );
  return match ? match[1] : null;
}

describe('Lot 3 - Issue #66 : Configuration Nginx Reverse-Proxy & WebSockets', () => {
  it('déclare map $http_upgrade $connection_upgrade au niveau http avant server', () => {
    const activeConfig = stripNginxComments(
      fs.readFileSync(nginxConfPath, 'utf8')
    );

    const mapMatch = activeConfig.match(
      /map\s+\$http_upgrade\s+\$connection_upgrade\s*\{([\s\S]*?)\}/
    );
    assert.ok(
      mapMatch,
      'Le bloc map $http_upgrade $connection_upgrade est requis'
    );

    const serverIndex = activeConfig.indexOf('server {');
    assert.ok(serverIndex !== -1, 'Le bloc server { est introuvable');
    assert.ok(
      mapMatch.index < serverIndex,
      'Le bloc map doit être déclaré avant le bloc server'
    );

    assert.match(mapMatch[1], /default\s+upgrade;/);
    assert.match(mapMatch[1], /''\s+close;/);
  });

  it('active location /socket.io/ avec toutes les directives WebSocket wss:// requises', () => {
    const activeConfig = stripNginxComments(
      fs.readFileSync(nginxConfPath, 'utf8')
    );
    const socketBlock = extractLocationBlock(activeConfig, '/socket.io/');

    assert.ok(
      socketBlock,
      'Le bloc actif location /socket.io/ doit être décommenté et présent'
    );

    const requiredDirectives = [
      'proxy_pass http://127.0.0.1:3000;',
      'proxy_http_version 1.1;',
      'proxy_set_header Upgrade $http_upgrade;',
      'proxy_set_header Connection $connection_upgrade;',
      'proxy_set_header Host $host;',
      'proxy_set_header X-Real-IP $remote_addr;',
      'proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
      'proxy_set_header X-Forwarded-Proto $scheme;',
      'proxy_buffering off;',
      'proxy_read_timeout 86400s;',
      'proxy_send_timeout 86400s;',
    ];

    for (const directive of requiredDirectives) {
      assert.ok(
        socketBlock.includes(directive),
        `Directive manquante dans location /socket.io/ : ${directive}`
      );
    }
  });

  it('conserve les routes API, en-têtes de sécurité, fallback SPA et accolades équilibrées', () => {
    const activeConfig = stripNginxComments(
      fs.readFileSync(nginxConfPath, 'utf8')
    );

    const expectedLocations = [
      '/auth',
      '/api',
      '/classes',
      '/scripts',
      '/simulate',
      '= /health',
      '/',
    ];
    for (const loc of expectedLocations) {
      assert.ok(
        extractLocationBlock(activeConfig, loc) !== null,
        `Bloc location manquant : ${loc}`
      );
    }

    assert.ok(activeConfig.includes('try_files $uri $uri/ /index.html;'));
    assert.ok(activeConfig.includes('X-Content-Type-Options "nosniff"'));
    assert.ok(activeConfig.includes('X-Frame-Options "SAMEORIGIN"'));
    assert.ok(
      activeConfig.includes('Referrer-Policy "strict-origin-when-cross-origin"')
    );
    assert.equal(
      activeConfig.includes('/api-docs'),
      false,
      '/api-docs ne doit pas être exposé publiquement via Nginx'
    );

    const openBraces = (activeConfig.match(/\{/g) || []).length;
    const closeBraces = (activeConfig.match(/\}/g) || []).length;
    assert.equal(openBraces, closeBraces, 'Accolades Nginx déséquilibrées');
  });
});
