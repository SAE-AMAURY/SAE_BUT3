# Contrats techniques v1.0 — CodeArena (Issue #96)

Document de référence normatif pour les Phases 1 à 4 (`#42`–`#68`, `#97`–`#105`).  
Toute évolution des noms d'événements, payloads, schémas SQL ou formats `MatchLogger` doit être reportée ici avant implémentation.

---

## 1. Contrat Socket.io (`#46`, `#42`, `#43`, `#47`, `#48`, `#49`, `#50`, `#100`, `#101`)

### 1.1 Handshake, authentification et rooms
- **URL / Transport :** même origine que l'API Express (`/socket.io/` proxifié en `wss://` par Nginx en production).
- **Authentification au handshake :** le client transmet son JWT via `auth: { token }` (ou header `Authorization: Bearer <token>`).
- **Rejet à la connexion :** en cas d'absence ou d'invalidité du JWT, le middleware Socket.io rejette le handshake via `next(new Error(code))` avec `AUTH_MISSING` ou `AUTH_INVALID`.
- **Registre & reconnexion :**
  - Table en mémoire `playerId ↔ socketId` (un joueur authentifié ne conserve qu'un socket actif ; une nouvelle connexion remplace l'ancien et rejoint automatiquement ses rooms).
  - Rooms utilisées : `player:<playerId>` (notifications personnelles / file d'attente) et `match:<matchId>` (diffusion temps réel du duel).

### 1.2 Événements Client → Serveur

| Événement | Payload attendu | Règles métier |
|---|---|---|
| `queue:join` | `{ "class_id": number }` | Vérifie que `class_id` existe et est débloquée pour le joueur, qu'il n'est ni déjà en file ni dans un match actif (`CODING` / `SIMULATING` / `INTERMISSION`). |
| `queue:leave` | `{}` | Retire le joueur de la file d'attente (également déclenché automatiquement sur `disconnect`). |
| `match:ready` | `{ "matchId": number }` | Confirme que le client a ouvert la vue match et rejoint la room `match:<matchId>`. |
| `round:submit_code` | `{ "matchId": number, "roundNumber": number, "code_content": string }` | Valide `code_content` (non vide, `<= 50000` caractères), enregistre la soumission, verrouille le joueur pour le round (`round:locked`) et déclenche la simulation dès que les 2 joueurs sont verrouillés. |
| `match:reconnect` | `{ "matchId": number }` | Réattache le socket à `match:<matchId>`, annule le délai de grâce de déconnexion et renvoie un snapshot `match:state`. |

### 1.3 Événements Serveur → Client

| Événement | Destinataire | Payload JSON |
|---|---|---|
| `queue:status` | `player:<id>` | `{ "inQueue": boolean, "position": number\|null, "classId": number\|null, "joinedAt": string\|null }` |
| `match:found` | `player:<id>` | `{ "matchId": number, "opponent": { "player_id": number, "username": string, "elo_rank": number, "class": { "class_id": number, "name": string } }, "yourClass": { "class_id": number, "name": string }, "map": { "width": number, "height": number, "obstacles": Array<{ "x": number, "y": number }> }, "bo3": { "maxRounds": 3, "winsRequired": 2 } }` |
| `match:state` | `player:<id>` | `{ "matchId": number, "status": "CODING"\|"SIMULATING"\|"INTERMISSION"\|"FINISHED"\|"CANCELLED", "currentRound": number, "scores": { "p1": number, "p2": number }, "phaseEndsAt": string\|null, "locked": boolean, "opponentLocked": boolean, "lastCode": string\|null }` |
| `timer:tick` | `match:<id>` | `{ "matchId": number, "roundNumber": number, "phase": "CODING"\|"ADAPTATION"\|"INTERMISSION", "remainingSeconds": number, "totalSeconds": number, "serverTime": string }` |
| `round:locked` | `match:<id>` | `{ "matchId": number, "roundNumber": number, "playerId": number, "allLocked": boolean }` |
| `round:simulating` | `match:<id>` | `{ "matchId": number, "roundNumber": number }` |
| `round:result` | `match:<id>` | `{ "matchId": number, "roundNumber": number, "winnerId": number\|null, "finishReason": string, "scores": { "p1": number, "p2": number }, "replayLog": Object }` |
| `round:intermission` | `match:<id>` | `{ "matchId": number, "nextRoundNumber": number, "scores": { "p1": number, "p2": number }, "remainingSeconds": number }` |
| `match:opponent_disconnected` | `match:<id>` | `{ "matchId": number, "playerId": number, "graceSeconds": number }` |
| `match:opponent_reconnected` | `match:<id>` | `{ "matchId": number, "playerId": number }` |
| `match:end` | `match:<id>` | `{ "matchId": number, "winnerId": number\|null, "reason": "BO3_VICTORY"\|"MAX_ROUNDS_DRAW"\|"FORFEIT", "scores": { "p1": number, "p2": number }, "elo": { "p1": { "before": number, "after": number, "delta": number }, "p2": { "before": number, "after": number, "delta": number } }, "missionsUpdated": Array<Object>, "unlockedClasses": Array<Object> }` |
| `socket:error` | `socket` | `{ "code": string, "message": string }` |

### 1.4 Codes d'erreur normalisés (`socket:error` / handshake)
- `AUTH_MISSING`, `AUTH_INVALID`
- `ALREADY_IN_QUEUE`, `ALREADY_IN_MATCH`
- `INVALID_CLASS`, `CLASS_LOCKED`
- `MATCH_NOT_FOUND`, `NOT_IN_MATCH`
- `ROUND_LOCKED`, `INVALID_CODE`

---

## 2. Règle BO3, Machine à états et Timers (`#48`, `#52`, `#100`)

### 2.1 Règle BO3
- Chaque match officiel se joue au **meilleur des 3 manches (BO3)** : `winsRequired = 2`, `maxRounds = 3`.
- Une manche remportée accorde `+1` point au score du vainqueur (`score_p1` ou `score_p2`) ; une égalité de manche (`DOUBLE_KO` ou `MAX_ROUNDS_REACHED` à PV égaux) n'accorde de point à aucun joueur.
- Le match se termine immédiatement dès qu'un joueur atteint `2` manches gagnées (`reason: "BO3_VICTORY"`), ou après 3 manches jouées : le joueur au score supérieur gagne, sinon match nul (`winner_id = null`, `reason: "MAX_ROUNDS_DRAW"`).

### 2.2 Machine à états d'un match (`match.status`)

```mermaid
stateDiagram-v2
    [*] --> CODING : match:found (Manche 1)
    CODING --> SIMULATING : allLocked || timer == 0
    SIMULATING --> INTERMISSION : Manche terminée et score < 2 et round < 3
    INTERMISSION --> CODING : Fin intermède (Manche 2 ou 3)
    SIMULATING --> FINISHED : Victoire BO3 (2 pts) ou fin Manche 3
    CODING --> FINISHED : Déconnexion > graceSeconds (FORFEIT)
    INTERMISSION --> FINISHED : Déconnexion > graceSeconds (FORFEIT)
    CODING --> CANCELLED : Erreur critique d'initialisation
    FINISHED --> [*]
    CANCELLED --> [*]
```

### 2.3 Durées configurables (`.env` / `.env.dist`)
- `MATCH_ROUND_1_DURATION_SEC=300` (5 min de codage initial)
- `MATCH_ADAPTATION_DURATION_SEC=120` (2 min d'adaptation entre manches)
- `MATCH_INTERMISSION_DURATION_SEC=15` (15 s d'affichage du vainqueur/replay du round)
- `MATCH_DISCONNECT_GRACE_SEC=30` (30 s avant victoire par forfait `FORFEIT`)

### 2.4 Règles de soumission et timeout à `0s`
- Dès qu'un joueur émet `round:submit_code`, son code est figé pour la manche et toute nouvelle soumission pour ce `roundNumber` renvoie `ROUND_LOCKED`.
- À `remainingSeconds === 0`, le serveur soumet automatiquement pour tout joueur non verrouillé :
  1. son dernier code soumis lors de la manche précédente (en Manche 2/3), sinon
  2. son dernier script brouillon enregistré en base (`script`), sinon
  3. un script passif de repli (`def on_tick(game):\n    game.wait()\n`).

---

## 3. Contrat Base de Données & ELO (`#51`, `#55`, `#56`, `#60`)

### 3.1 Évolutions de la table `match` (`#51`)
Colonnes ajoutées de manière idempotente sur `match` :
- `status VARCHAR(20) NOT NULL DEFAULT 'FINISHED'` (`CODING | SIMULATING | INTERMISSION | FINISHED | CANCELLED`)
- `current_round INT NOT NULL DEFAULT 1`
- `winner_id INT REFERENCES "user"(player_id) ON DELETE SET NULL`
- `p1_class_id INT REFERENCES class(class_id) ON DELETE SET NULL`
- `p2_class_id INT REFERENCES class(class_id) ON DELETE SET NULL`
- `p1_elo_before INT`, `p2_elo_before INT`
- `p1_elo_delta INT NOT NULL DEFAULT 0`, `p2_elo_delta INT NOT NULL DEFAULT 0`
- `map_config JSONB NOT NULL DEFAULT '{}'::jsonb`
- `finished_at TIMESTAMP`

### 3.2 Nouvelle table `match_round` (`#51`)
- `round_id SERIAL PRIMARY KEY`
- `match_id INT NOT NULL REFERENCES match(match_id) ON DELETE CASCADE`
- `round_number INT NOT NULL CHECK (round_number BETWEEN 1 AND 3)`
- `winner_id INT REFERENCES "user"(player_id) ON DELETE SET NULL`
- `finish_reason VARCHAR(50) NOT NULL` (`ELIMINATION | DOUBLE_KO | MAX_ROUNDS_REACHED | FORFEIT`)
- `p1_code TEXT NOT NULL`
- `p2_code TEXT NOT NULL`
- `obstacles JSONB NOT NULL DEFAULT '[]'::jsonb`
- `replay_log JSONB NOT NULL`
- `created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP`
- `CONSTRAINT uq_match_round UNIQUE (match_id, round_number)`

### 3.3 Tables de progression missions (`#60`)
- Contrainte `UNIQUE (description)` sur `mission_progression` et seed idempotent (`ON CONFLICT (description) DO NOTHING`).
- Nouvelle table `player_mission_progress` :
  - `player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE`
  - `mission_id INT NOT NULL REFERENCES mission_progression(mission_id) ON DELETE CASCADE`
  - `current_wins INT NOT NULL DEFAULT 0`
  - `completed BOOLEAN NOT NULL DEFAULT FALSE`
  - `completed_at TIMESTAMP`
  - `PRIMARY KEY (player_id, mission_id)`
- Au moins 1 à 2 classes verrouillées via `class.required_mission_id` (ex. `Tank` ou `Sniper` ou nouvelle classe débloquable) et déblocage automatique dans `player_unlock` à la complétion (`#62`).

### 3.4 Formule ELO (`#55`)
- Facteur $K = 32$, plancher minimum `MIN_ELO = 100`.
- Score attendu du joueur A : $E_A = \frac{1}{1 + 10^{(R_B - R_A)/400}}$.
- Score réel : $S_A = 1$ (victoire), $0.5$ (égalité), $0$ (défaite).
- Nouvel ELO : $R'_A = \max(100, \text{round}(R_A + 32 \times (S_A - E_A)))$, delta = $R'_A - R_A$.

---

## 4. Contrat Moteur JS / Juge Python & `MatchLogger` (`#58`, `#59`, `#98`, `#99`)

> **Contrainte de rétrocompatibilité (`matchReplay.js`) :** le parseur front vérifie que chaque élément de `round.turns[]` possède un `botId` appartenant à `metadata.bots`. Tous les événements globaux d'arène (mort subite) sont donc consignés au niveau du round dans `round.environmentEvents[]`.

### 4.1 Cartes et obstacles symétriques (`#99`)
- Grille standard par défaut : `10 x 6` (ou configurée via `map_config`).
- **Symétrie centrale obligatoire :** tout obstacle `(x, y)` implique la présence de `(width - 1 - x, height - 1 - y)`.
- **Spawns dégagés :** les cases de départ (ex. `(0, 0)` et `(width - 1, height - 1)`) et au moins une case adjacente à chacune sont toujours libres.
- **Connectivité garantie :** un parcours en largeur (BFS) vérifie qu'un chemin libre existe entre les deux positions initiales.

### 4.2 Mécanique de Mort Subite (`#58`, `#59`)
- **Configuration dans `metadata.suddenDeath` :**
  ```json
  {
    "startRound": 15,
    "shrinkInterval": 3,
    "damagePerRound": 15,
    "clearObstaclesOnStart": true
  }
  ```
- **Résolution déterministe en début de round `r >= startRound` (avant le tour du bot 1) :**
  1. Si `r === startRound` et `clearObstaclesOnStart === true` : tous les obstacles de la grille sont retirés (`obstaclesActive = false`), émission de `SUDDEN_DEATH_ACTIVATED` et `OBSTACLES_CLEARED`.
  2. Calcul de l'anneau de rétrécissement : `shrinkSteps = Math.floor((r - startRound) / shrinkInterval) + 1`, borné pour conserver au minimum une zone centrale de `2 x 2` (`minX <= maxX - 1`, `minY <= maxY - 1`).
  3. À chaque palier franchi (`(r - startRound) % shrinkInterval === 0`), émission de `ZONE_SHRUNK` avec `{ safeZone: { minX, maxX, minY, maxY } }`.
  4. Chaque bot vivant situé hors de `safeZone` subit `damagePerRound` PV (`ZONE_DAMAGE`, ignore le bouclier). Si un ou deux bots tombent à `0` PV, émission de `BOT_ELIMINATED` (`reason: "SUDDEN_DEATH"`) et clôture immédiate (`ELIMINATION` ou `DOUBLE_KO`).
- **Extension du format `round` dans `MatchLogger` :**
  ```json
  {
    "roundNumber": 15,
    "obstaclesActive": false,
    "safeZone": { "minX": 1, "maxX": 8, "minY": 1, "maxY": 4 },
    "environmentEvents": [
      { "type": "SUDDEN_DEATH_ACTIVATED", "round": 15 },
      { "type": "OBSTACLES_CLEARED", "removedCount": 6 },
      { "type": "ZONE_SHRUNK", "safeZone": { "minX": 1, "maxX": 8, "minY": 1, "maxY": 4 } },
      { "type": "ZONE_DAMAGE", "botId": "bot_1", "damage": 15, "remainingHp": 40 }
    ],
    "turns": []
  }
  ```

### 4.3 Compétences spéciales de classe (`#98`)
Alignement strict entre `backend/db/init.sql` (`available_functions`), le moteur JS (`CombatLoop`) et le Juge Python (`GameContext`) :

| Classe | Action moteur | Méthode Python | Coût PA | Règle d'exécution |
|---|---|---|---|---|
| **Guerrier** | `CHARGE` (`direction`) | `game.charge(direction)` | **3 PA** | Avance jusqu'à `2` cases libres dans `direction` (s'arrête avant obstacle/bord/ennemi). Si l'ennemi devient adjacent (`dist === 1`) avec LoS, inflige `Math.round(damage * 1.4)` = **35** dégâts. |
| **Tank** | `SHIELD` () | `game.shield()` | **2 PA** | Active `shieldActive = true` sur le lanceur jusqu'au début de son prochain tour ; réduit de **50 %** (`Math.floor(dmg * 0.5)`) les dégâts de la prochaine `ATTACK`, `CHARGE` ou `SNIPE` reçue (puis consomme le bouclier). |
| **Sniper** | `SNIPE` (`target`) | `game.snipe(target)` | **3 PA** | Tir longue portée (`range + 2` = **6**), ligne de vue (`hasLineOfSight`) requise, inflige `Math.round(damage * 1.5)` = **52** dégâts. |

- **Restrictions & erreurs :**
  - Si un bot tente une compétence d'une autre classe → `{ success: false, reason: "SKILL_NOT_ALLOWED_FOR_CLASS" }`.
  - Autres raisons d'échec réutilisées : `INSUFFICIENT_AP`, `OUT_OF_RANGE`, `LINE_OF_SIGHT_BLOCKED`, `INVALID_DIRECTION`, `ILLEGAL_MOVE`.
- **Traçabilité `MatchLogger` :**
  - Événement dans `turn.events[]` : `{ "type": "SKILL_USED", "skill": "charge"|"shield"|"snipe", "botId": string, "targetId": string|null, "damage": number|null, "shieldAbsorbed": number|null }`.
  - État dans `turn.snapshot[]` : ajout du booléen `shieldActive: boolean` sur chaque bot.

---

## 5. Endpoints REST v1 additionnels (`#57`, `#103`)

| Route | Auth | Rôle |
|---|---|---|
| `GET /api/leaderboard?page=1&limit=20` | Optionnelle / JWT pour `myRank` | Classement paginé par `elo_rank DESC`, avec `wins`, `matches_played`, `win_rate` et position du joueur connecté. |
| `GET /api/profile` | JWT | Profil complet du joueur connecté : identité, `elo_rank`, statistiques V/D/N, `selected_class_id`, `unlocked_classes`. |
| `GET /api/matches/history` | JWT | Historique des matchs terminés du joueur connecté (adversaire, classes, score BO3, delta ELO, date). |
| `GET /api/matches/:id/rounds` | JWT | Manches (`match_round`) et `replay_log` d'un match auquel le joueur a participé. |
| `GET /api/missions/me` | JWT | Liste des missions avec progression (`current_wins`, `required_wins`, `completed`, `conditional_class`). |
