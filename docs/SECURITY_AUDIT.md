# Audit de sécurité & validation — CodeArena (`#67`)

Ce document synthétise les contrôles de sécurité, les durcissements appliqués sur l'API REST et la sandbox Docker, ainsi que le plan de validation finale (`v0.2` / `v1.0`).

---

## 1. Isolation de la Sandbox Docker (`#37`, `#38`, `#39`, `#67`)

### Matrice des protections actives

| Couche | Mécanisme | Configuration vérifiée |
| :--- | :--- | :--- |
| Image dédiée | `sandbox/Dockerfile` | `python:3.11-alpine`, utilisateur non privilégié `player` (`1000:1000`), code du Juge en lecture seule (`555` / `444`), exécution `python3 -I -u` |
| Réseau | `backend/services/sandboxService.js` | `NetworkDisabled: true`, `NetworkMode: 'none'` |
| Système de fichiers | `sandboxService.js` | `ReadonlyRootfs: true`, aucun volume hôte monté |
| Privilèges Linux | `sandboxService.js` | `User: '1000:1000'`, `CapDrop: ['ALL']`, `SecurityOpt: ['no-new-privileges:true']`, `nofile: 64` |
| Quotas ressources | `sandboxConfig.js` / `sandboxService.js` | `Memory: 128m`, `MemorySwap: 128m` (swap désactivé), `NanoCpus: 0.5 CPU`, `PidsLimit: 64`, `timeoutMs: 5000`, `maxOutputBytes: 1 MiB` |
| Juge Python | `sandbox/judge/runner.py` | `SAFE_BUILTINS` restreint (`__import__` absent), `sys.stdout` capturé pendant l'exécution joueur |

### Scénarios couverts dans `backend/tests/integration/sandbox.integration.test.js`
- Exécution nominale d'un match en conteneur éphémère puis suppression forcée.
- Blocage réseau (`socket.create_connection`) et écriture disque refusée (`/app`, `/tmp`).
- Boucle infinie (`while True: pass`) tuée à `5s` (`SANDBOX_TIMEOUT`, HTTP `504`).
- Consommation mémoire > `128m` détectée via `OOMKilled` (`SANDBOX_MEMORY_LIMIT_EXCEEDED`, HTTP `422`).
- Fork / thread bomb contenue par `PidsLimit: 64`.
- Output flood contenu par `SANDBOX_MAX_OUTPUT_BYTES` (`SANDBOX_OUTPUT_LIMIT_EXCEEDED`, HTTP `422`).
- Tentatives d'évasion Python (`__subclasses__()`, lecture `/etc/shadow`, écriture `/tmp`).
- Absence de conteneur orphelin après exécution.

---

## 2. Audit des entrées REST & durcissement Backend

### Correctifs implémentés
- **Rate-limiting** ([`backend/middleware/rateLimit.js`](../backend/middleware/rateLimit.js)) :
  - `/auth/login` et `/auth/register` : `15` req / `60s` / IP (`RATE_LIMIT_AUTH_MAX`, `RATE_LIMIT_WINDOW_MS`).
  - `/simulate` et `/api/simulate` : `10` req / `60s` / IP (`RATE_LIMIT_SIMULATE_MAX`).
  - `/classes`, `/scripts`, `/api/scripts`, `/api` : `120` req / `60s` / IP (`RATE_LIMIT_API_MAX`).
  - Purge bornée (`maxEntries: 10000`) et en-têtes `X-RateLimit-*` + `Retry-After` en `429`.
- **Proxy & en-têtes HTTP** ([`backend/index.js`](../backend/index.js)) :
  - `app.set('trust proxy', 1)` pour lire l'IP réelle derrière Nginx (`X-Forwarded-For`).
  - `app.disable('x-powered-by')` + `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`.
  - `express.json({ limit: '256kb' })` + gestion propre `400` (`entity.parse.failed`) et `413` (`entity.too.large`).
  - `/api-docs` et `/api-docs/swagger.json` désactivés par défaut lorsque `NODE_ENV=production` (`404`, réactivables uniquement via `ENABLE_SWAGGER=true`).
  - `/health` masque `error.message` lorsque `NODE_ENV=production`.
- **JWT en production** ([`backend/middleware/auth.js`](../backend/middleware/auth.js)) :
  - `resolveJwtSecret()` refuse le démarrage en `NODE_ENV=production` si `JWT_SECRET` est absent, inférieur à `32` caractères ou égal aux valeurs d'exemple `.env.dist` / dev.
- **Validation des entrées** :
  - [`backend/routes/auth.js`](../backend/routes/auth.js) : protection `req.body ?? {}`, borne max de `128` caractères sur les mots de passe (évite la troncature silencieuse bcrypt à 72 octets et les abus CPU) et `255` sur l'identifiant.
  - [`backend/services/simulationService.js`](../backend/services/simulationService.js) : bornes sur `matchId` (`<= 100` car.) et `className` (`<= 50` car.), en plus des bornes existantes (`MAX_CODE_LENGTH`, grille, rounds, obstacles).
  - Requêtes PostgreSQL 100 % paramétrées (`$1`, `$2`, ...) dans l'ensemble des routes et `backend/db/migrate.js`.

---

## 3. Audit Socket.io (`#165` — durcissement appliqué)

- [x] Authentifier la connexion Socket.io au `handshake` via `jwt.verify(token, resolveJwtSecret())` avec limite de taille du token (`4096` car.) et rejet immédiat si absent/invalide (`backend/services/socketServer.js`).
- [x] Dériver systématiquement `player_id` et `username` du token vérifié côté serveur et geler `socket.data.user` (`Object.freeze`) pour empêcher toute usurpation depuis un payload client.
- [x] Valider type, structure et taille de chaque payload d'événement (`roomId`, `loadout`, code bot, actions) via `validateSocketPacket` et `isPlainObject` (`backend/middleware/socketSecurity.js`, `matchSocketHandler.js`, `matchSubmissionHandler.js`, `matchmakingQueue.js`).
- [x] Appliquer un throttling par socket / utilisateur et par événement (`createSocketRateLimiter`, `SOCKET_RATE_LIMIT_*`) avec déconnexion forcée après `disconnectThreshold` dépassements consécutifs.
- [x] Vérifier l'appartenance à la salle (`matchId` et cohérence `roomId`) avant toute lecture/écriture d'état de match (`resolveAndAuthorizeSession`, `NOT_IN_MATCH`).

Couverture dédiée : [`backend/tests/socket-security.test.js`](../backend/tests/socket-security.test.js).

---

## 4. Commandes de validation (à exécuter sur hôte avec Docker)

```bash
# 1. Tests unitaires & audit REST
task code 2>&1 | tee ./tmp/exec_logs.log
task test:unit 2>&1 | tee ./tmp/exec_logs.log

# 2. Validation réelle d'étanchéité de la sandbox Docker
task sandbox:build 2>&1 | tee ./tmp/exec_logs.log
task test:sandbox:integration 2>&1 | tee ./tmp/exec_logs.log

# 3. Scans vulnérabilités & secrets
task scan 2>&1 | tee ./tmp/exec_logs.log
task scan:secrets 2>&1 | tee ./tmp/exec_logs.log

# 4. Audit dépendances npm
npm --prefix backend audit --audit-level=high 2>&1 | tee ./tmp/exec_logs.log
npm --prefix frontend audit --audit-level=high 2>&1 | tee ./tmp/exec_logs.log
```
