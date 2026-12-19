# Contrats techniques v2.0 — CodeArena (Issue #144)

Document de référence normatif pour le **Lot 1** et les chantiers moteur/replay du **Lot 2** (`#144`–`#153`, `#158`, `#160`, `#162`, `#163`).  
Ce document prolonge et versionne [Contrats techniques v1.0 (`v1-contracts.md`)](./v1-contracts.md) en s'appuyant sur la vision produit de [ADR Design & Gameplay Futur](./ADR_DESIGN_GAMEPLAY_FUTUR.md).  
Toute évolution des noms d'événements, payloads, définitions de sorts, schémas SQL ou formats `MatchLogger` doit être reportée ici avant implémentation.

---

## 1. Versioning moteur & rétrocompatibilité (`#145`)

### 1.1 Format SemVer et valeurs normatives
- Chaque match et chaque `replay_log` porte une version moteur explicite au format **SemVer** (`MAJOR.MINOR.PATCH`) :
  - `"1.0.0"` : moteur v1 (grilles `10x6`, pool unique `3 PA`, 3 classes × 1 compétence). Valeur par défaut de tout match historique créé avant la bascule v2.
  - `"2.0.0"` : moteur v2 (séparation `PA/PM`, grilles `14x10`–`16x12`, 4 classes × 5 sorts avec loadout, éléments dynamiques équitables, `game.log()`).
- **Convention de rupture :** tout changement d'équilibrage numérique ou de règle de simulation incrémente `MINOR` ou `PATCH` afin de ne jamais invalider la lecture ni la vérification d'un ancien match.

### 1.2 Persistance SQL et métadonnées `replay_log`
- **Table `match` :** ajout idempotent de la colonne :
  ```sql
  ALTER TABLE match
  ADD COLUMN IF NOT EXISTS engine_version VARCHAR(16) NOT NULL DEFAULT '1.0.0';
  ```
- **Objet `replay_log` :** ajout du champ obligatoire `metadata.engineVersion` (absent ⇒ interprété comme `"1.0.0"`).

### 1.3 Règles de rétrocompatibilité Backend & Frontend
- **Backend (`GET /api/matches/history`, `GET /api/matches/:id/rounds`) :**
  - Chaque entrée retourne `engine_version` (défaut `"1.0.0"` si la ligne précède la migration).
  - Les replays `"1.0.0"` ne sont jamais transformés à la volée ni réécrits ; ils sont servis tels qu'enregistrés.
- **Frontend (`matchReplay.js`) :**
  - Détection par `replayLog.metadata?.engineVersion ?? '1.0.0'`.
  - Un replay v1 (`engineVersion` commençant par `1.` ou absent) continue d'utiliser le rendu v1 (jauge `PA` unique, grille `10x6`, absence de `mp` / `statuses` / `cooldowns` / `upcomingDrops`).
  - **Contrainte héritée inchangée :** chaque élément de `round.turns[]` doit posséder un `botId` appartenant à `metadata.bots`. Tous les événements globaux d'arène (mort subite, drops, portails, cases tactiques, expiration d'entités) sont consignés dans `round.environmentEvents[]`.
- **Recalcul / reconstruction par seed (`#186` ultérieur) :** tout recalcul d'un match à partir de `(map_seed, p1_code, p2_code, p1_loadout, p2_loadout)` vérifie d'abord la compatibilité de `engine_version`.

---

## 2. Grilles `14x10`–`16x12`, gabarits symétriques & PRNG déterministe (`#146`)

### 2.1 Dimensions autorisées
- Plages normatives v2.0 :
  - `width ∈ [14, 16]` (entier, défaut **`14`**).
  - `height ∈ [10, 12]` (entier, défaut **`10`**).
- Toute grille `10x6` reste acceptée uniquement en contexte `engineVersion: "1.0.0"`.

### 2.2 PRNG déterministe partagé (parité stricte JS ↔ Python)
Toute génération procédurale v2 (obstacles, portails, cases tactiques, drops télégraphés) utilise exclusivement une graine entière non signée 32 bits dérivée de `map_seed` et le générateur **Mulberry32**.

#### Normalisation de `map_seed` (FNV-1a 32 bits si chaîne)
Si `map_seed` est déjà un entier, il est ramené sur 32 bits non signés (`seed >>> 0` en JS, `int(seed) & 0xFFFFFFFF` en Python).  
Si `map_seed` est une chaîne UTF-8, elle est hachée en FNV-1a 32 bits (offset `0x811C9DC5`, premier `0x01000193`) :

```js
// JavaScript (backend/services/engine/prng.js)
export function hashSeed(seed) {
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return seed >>> 0;
  }
  const text = String(seed ?? '0');
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function createSeededRng(seed) {
  let state = hashSeed(seed);
  return function nextFloat() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state) >>> 0;
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) >>> 0;
    t = (t ^ (t >>> 14)) >>> 0;
    return t / 4294967296;
  };
}
```

```python
# Python (sandbox/judge/prng.py)
def hash_seed(seed):
    if isinstance(seed, (int, float)) and not isinstance(seed, bool):
        return int(seed) & 0xFFFFFFFF
    text = str(seed if seed is not None else '0')
    h = 0x811C9DC5
    for ch in text:
        h ^= ord(ch)
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h & 0xFFFFFFFF


def create_seeded_rng(seed):
    state = hash_seed(seed)

    def next_float():
        nonlocal state
        state = (state + 0x6D2B79F5) & 0xFFFFFFFF
        t = ((state ^ (state >> 15)) * (1 | state)) & 0xFFFFFFFF
        t = (t + ((t ^ (t >> 7)) * (61 | t))) & 0xFFFFFFFF
        t = (t ^ (t >> 14)) & 0xFFFFFFFF
        return t / 4294967296.0

    return next_float
```

> **Note de parité :** l'arithmétique entière non signée 32 bits produit exactement la même séquence de flottants `[0, 1[` dans Node.js et Python 3 pour tout `seed` donné. Pour les tirages entiers dans `[min, max]`, utiliser `min + Math.floor(rng() * (max - min + 1))` (JS) / `min + int(rng() * (max - min + 1))` (Python).

### 2.3 Gabarits symétriques (`template`)
Quatre gabarits symétriques officiels sont supportés :

| `template` | Description tactique | Ratio d'obstacles indicatif |
|---|---|---|
| `open_arena` | Grande arène dégagée avec quelques couverts épars favorables au kiting | `0.08 – 0.12` |
| `corridors` | Couloirs orthogonaux et alcôves favorisant le contrôle de ligne et les collisions | `0.16 – 0.22` |
| `central_pillars` | Piliers symétriques autour du centre pour le jeu de ligne de vue (LoS) | `0.12 – 0.18` |
| `diagonals` | Barrières diagonales forçant le contournement ou l'usage de sauts/téléportations | `0.14 – 0.18` |

#### Invariants obligatoires de toute carte v2
1. **Symétrie centrale stricte (`symmetry: "central"`) :** tout obstacle `(x, y)` implique `(width - 1 - x, height - 1 - y)`.
2. **Spawns dégagés :** par défaut `p1 = { x: 0, y: 0 }` et `p2 = { x: width - 1, y: height - 1 }`. Les cases de spawn **et** toutes leurs cases orthogonales adjacentes (distance Manhattan `<= 1`) sont garanties libres.
3. **Connectivité BFS garantie :** un parcours en largeur vérifie qu'un chemin libre existe entre les deux spawns.

### 2.4 Schéma JSONB `map_config` v2
Stocké dans `match.map_config` et transmis dans `match:found` / `payload.gridOptions` :

```json
{
  "width": 14,
  "height": 10,
  "template": "central_pillars",
  "symmetry": "central",
  "mapSeed": 1847291032,
  "obstacles": [
    { "x": 3, "y": 2 },
    { "x": 10, "y": 7 }
  ],
  "spawns": {
    "p1": { "x": 0, "y": 0 },
    "p2": { "x": 13, "y": 9 }
  },
  "portals": [
    { "id": "portal_a1", "pairId": "portal_a", "x": 2, "y": 7, "linkedPortalId": "portal_a2", "cooldownTurns": 2 },
    { "id": "portal_a2", "pairId": "portal_a", "x": 11, "y": 2, "linkedPortalId": "portal_a1", "cooldownTurns": 2 }
  ],
  "tacticalTiles": [
    { "x": 6, "y": 4, "type": "HIGH_GROUND" },
    { "x": 7, "y": 5, "type": "HIGH_GROUND" },
    { "x": 4, "y": 5, "type": "HAZARD" },
    { "x": 9, "y": 4, "type": "HAZARD" }
  ]
}
```

### 2.5 Mort Subite v2 recalibrée
Sur grandes cartes (`14x10` à `16x12`), la Mort Subite démarre plus tard pour laisser place au jeu de placement et de drops :

```json
{
  "enabled": true,
  "startRound": 20,
  "shrinkInterval": 3,
  "damagePerRound": 15,
  "clearObstaclesOnStart": true,
  "minSafeZoneSize": 2
}
```

Les règles d'anneau de rétrécissement, `OBSTACLES_CLEARED`, `ZONE_SHRUNK` et `ZONE_DAMAGE` (ignore `SHIELD`) restent identiques à `v1-contracts.md §4.2`, avec borne minimale `2x2` (`minX <= maxX - 1`, `minY <= maxY - 1`).

---

## 3. Séparation PA / PM & boucle de tour (`#146`)

### 3.1 Ressources distinctes
- **PM (`mp` / `maxMp`) — Points de Mouvement :** dédiés exclusivement aux déplacements (`MOVE` : **`1 PM`**, `0 PA`, 1 case orthogonale libre).
- **PA (`ap` / `maxAp`) — Points d'Action :** dédiés exclusivement aux actions offensives, défensives et utilitaires (`ATTACK` : **`2 PA`**, `CAST` : `spell.apCost` PA, éventuellement `spell.mpCost` PM si applicable).

### 3.2 Ordre déterministe de début de tour
À chaque début de tour d'un bot vivant (après résolution éventuelle de l'environnement de round avant le tour du bot 1) :
1. **Résolution des effets de début de tour** : application des dégâts sur la durée (`POISON`, ex. `Surcharge`). Si le bot tombe à `<= 0 PV`, émission de `BOT_ELIMINATED` (`reason: "DOT"`) et clôture immédiate du match.
2. **Décrémentation des compteurs** :
   - Décrémentation de `1` de tous les cooldowns actifs (`cooldowns[spellId] > 0`, suppression si atteint `0`).
   - Décrémentation de `remainingTurns` des statuts expirant en début de tour du porteur (`SHIELD`, `THORNS`, `ANCHORED`, `RAGE`, `MP_DEBUFF`, `DAMAGE_BOOST`).
3. **Régénération des ressources** :
   - `ap = max(0, maxAp + apBonusNextTurn)` (consomme `apBonusNextTurn`).
   - `mp = max(0, maxMp + mpBonusNextTurn + rageMpBonus - mpDebuffPenalty)` (consomme `mpBonusNextTurn`).

### 3.3 Résolution des cases de fin de tour
À la fin du tour du bot actif (si toujours vivant) :
- Si le bot se tient sur une case tactique `HAZARD`, il subit **`10` dégâts** (ignore `SHIELD`), événement `TILE_EFFECT_TRIGGERED`. Si ses PV tombent à `<= 0`, émission de `BOT_ELIMINATED` (`reason: "HAZARD"`).

### 3.4 Enchaînement multi-actions et garde-fous anti-boucle
- Un même bot peut enchaîner plusieurs appels `on_tick(game)` au sein de son tour tant qu'il dispose de `PA > 0` ou `PM > 0`.
- **`MAX_ACTIONS_PER_TURN = 12`** : garde-fou strict évitant toute boucle infinie d'actions gratuites ou de pièges.
- **Conditions d'arrêt immédiat du tour :**
  1. Action `PASS` explicite.
  2. `ap === 0 && mp === 0`.
  3. Nombre d'actions du tour `>= MAX_ACTIONS_PER_TURN`.
  4. Exception Python / erreur de compilation.
  5. **Action invalide** (`result.success === false`, hors `PASS`) : comme en v1, met fin immédiatement au tour du bot actif (`ap = 0`, `mp = 0`, `nextTurn()`) tout en journalisant le `result.reason` exact (`#158`).

---

## 4. Socle de sorts avancés, ciblage, collisions & statuts (`#147`)

### 4.1 Schéma déclaratif unifié `SpellDefinition`
Chaque sort est défini une seule fois par contrat (aligné entre BDD `class.spells`, moteur JS et Juge Python) :

```json
{
  "id": "lob_shot",
  "name": "Tir en Cloche",
  "className": "Sniper",
  "role": "distance",
  "icon": "spell_lob_shot",
  "apCost": 3,
  "mpCost": 0,
  "minRange": 3,
  "maxRange": 6,
  "cooldownTurns": 2,
  "targeting": "enemy_or_cell",
  "lineOnly": false,
  "requiresLoS": false,
  "aoe": { "shape": "none", "radius": 0 },
  "effects": [
    { "type": "DAMAGE", "amount": 26 }
  ]
}
```

Valeurs autorisées :
- `role` : `"damage" | "distance" | "mobility" | "defense" | "control" | "utility"`.
- `targeting` : `"self" | "direction" | "cell" | "enemy" | "enemy_or_cell"`.
- `aoe.shape` : `"none" | "circle" | "cross" | "line"`.

### 4.2 Règles de portée, ligne et ligne de vue (LoS)
- **Distance :** distance de Manhattan `d = |x1 - x2| + |y1 - y2|`.
- **Bonus de case `HIGH_GROUND` :** si le lanceur occupe une case `HIGH_GROUND` et que `maxRange > 1` (et `targeting !== 'self'`), sa portée maximale effective augmente de `+1` (`effectiveMaxRange = maxRange + 1`).
- **Vérifications dans cet ordre :**
  1. Sort appartenant à la classe et présent dans le loadout actif ⇒ sinon `SPELL_NOT_IN_LOADOUT` (ou `SKILL_NOT_ALLOWED_FOR_CLASS` si appartient à une autre classe).
  2. Cooldown nul (`cooldowns[spell.id] === 0`) ⇒ sinon `SPELL_ON_COOLDOWN`.
  3. Ressources suffisantes (`ap >= spell.apCost` et `mp >= spell.mpCost`) ⇒ sinon `INSUFFICIENT_AP` / `INSUFFICIENT_MP`.
  4. Cible valide / direction valide ⇒ sinon `INVALID_TARGET` / `INVALID_DIRECTION`.
  5. Distance `>= minRange` ⇒ sinon `BELOW_MIN_RANGE`.
  6. Distance `<= effectiveMaxRange` ⇒ sinon `OUT_OF_RANGE`.
  7. Si `lineOnly === true` : `x1 === x2 || y1 === y2` ⇒ sinon `NOT_IN_LINE`.
  8. Si `requiresLoS === true` : `hasLineOfSight(casterPos, targetPos)` (incluant les obstacles actifs **et** les entités `DECOY` vivantes) ⇒ sinon `LINE_OF_SIGHT_BLOCKED`.
- **Tirs en cloche (`requiresLoS: false`) :** ignorent obstacles et leurres entre lanceur et cible, mais restent soumis à `minRange` / `effectiveMaxRange`.
- **Zones d'effet (`aoe`) :**
  - `circle` (`radius = r`) : toutes les cases à distance Manhattan `<= r` du point d'impact (exclut ou inclut le lanceur selon `effects[].includeSelf`, défaut `false`).
  - `cross` (`radius = r`) : cases sur les mêmes lignes/colonnes à distance `<= r`.
  - `line` (`radius = r`) : cases dans `direction` sur `1..r`.

### 4.3 Poussée (`PUSH`), attraction (`PULL`) et dégâts de collision
- Constante normative : **`COLLISION_DAMAGE_PER_CELL = 10`**.
- **Immunité :** si la cible possède le statut `ANCHORED`, aucun déplacement forcé ni dégât de collision n'est appliqué (événement `FORCED_MOVE_BLOCKED`, motif `ANCHORED`).
- **Algorithme case par case** pour un déplacement forcé de `N` cases dans le vecteur unitaire `(dx, dy)` :
  - Pour `step = 1..N` :
    - `nx = target.x + dx`, `ny = target.y + dy`.
    - Si `(nx, ny)` est hors grille, occupée par un obstacle actif, un autre bot vivant ou un `DECOY` vivant :
      - `remainingCells = N - (step - 1)`.
      - `collisionDamage = remainingCells * COLLISION_DAMAGE_PER_CELL`.
      - Application des dégâts de collision à la cible (et si la case bloquante contient un autre bot vivant ou un `DECOY`, `Math.floor(collisionDamage * 0.5)` dégâts sont aussi infligés à l'obstacle vivant).
      - Émission de `COLLISION_DAMAGED` avec `{ targetId, remainingCells, damage, collidedWith: "WALL"|"OBSTACLE"|"BOT"|"DECOY" }`.
      - Arrêt immédiat de la boucle.
    - Sinon : déplacement de la cible en `(nx, ny)` (vérification immédiate d'un piège `TRAP` ou d'un portail actif sur `(nx, ny)`).

### 4.4 Registre normatif des statuts
| `status.type` | Effet | Cumul / remplacement | Expiration |
|---|---|---|---|
| `SHIELD` | Réduit les dégâts directs reçus (`ratio`, défaut `0.5`, soit `-50 %`) ; consommé à l'impact ou à expiration | Remplace si durée/ratio `>=` | Début du prochain tour du porteur (ou consommation) |
| `THORNS` | Renvoie `reflectRatio` (ex. `0.4`, soit `40 %`) des dégâts d'attaque/sort reçus à distance `<= 1` (avant réduction bouclier) | Remplace | Début du tour suivant après `remainingTurns` |
| `ANCHORED` | Immunité totale à `PUSH` / `PULL` / `SWAP` | Remplace | Début du tour suivant après `remainingTurns` |
| `RAGE` | `+damageBonus` % (ex. `+25 %`) dégâts infligés et `+mpBonus` (ex. `+1 PM`) sur le tour actif | Remplace | Début du prochain tour du porteur |
| `MP_DEBUFF` | Retire `amount` PM (ex. `2`) à la régénération du prochain tour | Cumule la valeur max (`max(old, new)`) | Début du tour suivant après `remainingTurns` |
| `POISON` | Inflige `amount` dégâts directs en début de tour du porteur (ignore `SHIELD`) | Empilable jusqu'à 2 stacks (ou rafraîchit) | Après `remainingTurns` ticks |
| `DAMAGE_BOOST` | `+ratio` (ex. `+25 %`) dégâts sur la **prochaine** attaque ou sort offensif, puis consommé | Remplace si ratio supérieur | Consommation ou fin du match |

#### Ordre déterministe de calcul des dégâts directs
1. `dmg = baseDamage` (attaque ou sort).
2. Application des bonus de l'attaquant : `RAGE` (`× (1 + damageBonus)`), puis `DAMAGE_BOOST` (`× (1 + ratio)`, puis consommé), arrondi via `Math.round`.
3. Application de `THORNS` si le défenseur possède ce statut et `distance(attacker, defender) <= 1` : l'attaquant subit `Math.floor(dmg * reflectRatio)` (ne déclenche pas de `THORNS` récursif).
4. Application de `SHIELD` du défenseur : `absorbed = dmg - Math.floor(dmg * (1 - ratio))`, `finalDmg = dmg - absorbed`, puis consommation du `SHIELD`.
   *(Rappel : `ZONE_DAMAGE`, `POISON` et `HAZARD` ignorent `SHIELD` et `THORNS`.)*

### 4.5 Entités temporaires sur la grille (`boardEntities`)
| `entity.type` | Limite par joueur | Durée (`ttlRounds`) | Propriétés de grille | Comportement |
|---|---|---|---|---|
| `TRAP` (`slow_trap`) | Max **`2`** (le plus ancien expire si dépassement) | **`4`** rounds | Ne bloque ni déplacement ni LoS | Déclenché dès qu'un bot ennemi entre sur la case : applique `MP_DEBUFF(2)` pour 1 tour, émission `TRAP_TRIGGERED`, puis destruction du piège |
| `DECOY` (`holo_decoy`) | Max **`1`** (remplace l'ancien) | **`2`** rounds | `hp: 1`, `blocksLoS: true`, `blocksMovement: true` | Intercepte les tirs / LoS et bloque le passage ; détruit dès qu'il subit `>= 1` dégât ou à la fin du TTL (`ENTITY_EXPIRED`) |

---

## 5. Les 4 archétypes × 5 sorts, schéma BDD & phase de Loadout (`#148`, `#149`)

> **Note d'équilibrage :** les valeurs numériques ci-dessous constituent la **baseline v2.0** initiale. Elles seront mesurées et ajustées par le simulateur automatisé Bot vs Bot (`#153`, 500 matchs) avant le gel final pour le contenu solo (`Lot 4`).

### 5.1 Stats de base des 4 archétypes (v2.0)
| Classe | Rôle | `icon` | PV | PA | PM | `base_range` | `base_damage` | Attaque de base (`ATTACK`) |
|---|---|---|---:|---:|---:|---:|---:|---|
| **Guerrier** | Bruiser corps-à-corps | `class_warrior` | `130` | `6` | `4` | `1` | `18` | `2 PA`, portée `1`, LoS requise, `18` dmg |
| **Tank** | Bastion contrôle / survie | `class_tank` | `170` | `6` | `3` | `1` | `14` | `2 PA`, portée `1`, LoS requise, `14` dmg |
| **Sniper** | Tireur distance / LoS | `class_sniper` | `100` | `6` | `3` | `4` | `18` | `2 PA`, portée `1..4`, LoS requise, `18` dmg |
| **Technomancien** | Mobilité / contrôle / combo | `class_techno` | `110` | `7` | `4` | `3` | `14` | `2 PA`, portée `1..3`, LoS requise, `14` dmg |

### 5.2 Catalogue normatif des 20 sorts

#### Guerrier
| `id` | Nom | Coût | Portée (`min–max`) | CD | Contraintes | Effet exact |
|---|---|---|---|---:|---|---|
| `brutal_strike` | Frappe Brutale | `3 PA` | `1–1` | `0` | `enemy`, LoS | `32` dégâts au corps-à-corps |
| `charge` | Charge | `3 PA` | `direction` (`1–3`) | `1` | `lineOnly`, `direction` | Avance jusqu'à `3` cases libres ; si ennemi adjacent à l'arrivée avec LoS, inflige `28` dégâts |
| `tactical_leap` | Bond Tactique | `2 PA` | `1–3` | `2` | `cell` libre, `requiresLoS: false` | Saute par-dessus les obstacles vers une case libre |
| `whirlwind` | Tourbillon | `4 PA` | `self` (`AoE circle r=1`) | `2` | `self` | `26` dégâts à tous les ennemis/leurres adjacents |
| `rage` | Rage | `2 PA` | `self` | `3` | `self` | Applique `RAGE` (`+25 %` dégâts, `+1 PM` immédiat) jusqu'au début du prochain tour |

#### Tank
| `id` | Nom | Coût | Portée (`min–max`) | CD | Contraintes | Effet exact |
|---|---|---|---|---:|---|---|
| `shield` | Bouclier | `2 PA` | `self` | `2` | `self` | Applique `SHIELD` (`-50 %` sur la prochaine attaque/sort direct) |
| `shield_bash` | Heurt de Pavois | `3 PA` | `1–1` | `1` | `enemy`, LoS | `20` dégâts + `PUSH(1)` (collision `10` dmg) |
| `grapple` | Grappin | `3 PA` | `2–5` | `2` | `enemy`, `lineOnly`, LoS | `12` dégâts + `PULL(2)` vers le lanceur (collision `10` dmg/case) |
| `reactive_armor` | Armure Réactive | `3 PA` | `self` | `3` | `self` | Applique `THORNS` (`40 %` des dégâts directs reçus au CaC renvoyés) pour 1 tour |
| `anchor` | Ancrage | `2 PA` | `self` | `2` | `self` | Applique `ANCHORED` (immunité déplacement forcé) pour 2 tours + soin `+15 PV` |

#### Sniper
| `id` | Nom | Coût | Portée (`min–max`) | CD | Contraintes | Effet exact |
|---|---|---|---|---:|---|---|
| `precise_shot` | Tir Précis | `3 PA` | `2–5` | `0` | `enemy`, LoS | `26` dégâts |
| `piercing_snipe` | Snipe Perforant | `4 PA` | `3–7` | `2` | `enemy`, `lineOnly`, LoS | `42` dégâts (ignore `50 %` de la réduction `SHIELD`) |
| `disengage` | Recul | `2 PA` | `direction` (`1–2`) | `2` | `cell` libre / `direction` | Bondit jusqu'à `2` cases libres dans `direction` (idéal pour fuir le CaC) |
| `slow_trap` | Piège à Ralentissement | `2 PA` | `1–4` | `2` | `cell` libre, LoS | Pose une entité `TRAP` (`MP_DEBUFF(2)`, TTL 4 rounds) |
| `lob_shot` | Tir en Cloche | `3 PA` | `3–6` | `2` | `enemy_or_cell`, `requiresLoS: false` | `26` dégâts en ignorant obstacles et leurres |

#### Technomancien
| `id` | Nom | Coût | Portée (`min–max`) | CD | Contraintes | Effet exact |
|---|---|---|---|---:|---|---|
| `arc_discharge` | Décharge | `2 PA` | `1–3` | `0` | `enemy`, LoS | `16` dégâts (spammable pour combos) |
| `short_blink` | Téléportation Courte | `3 PA` | `1–3` | `2` | `cell` libre, `requiresLoS: false` | Téléporte instantanément le lanceur sur une case libre |
| `hamstring` | Entrave | `2 PA` | `1–4` | `2` | `enemy`, LoS | `10` dégâts + `MP_DEBUFF(2)` pour le prochain tour |
| `overload` | Surcharge | `4 PA` | `1–4` | `3` | `enemy`, LoS | Applique `POISON` (`18` dégâts en début de tour pendant `2` tours) |
| `holo_decoy` | Leurre / Clone | `3 PA` | `1–3` | `3` | `cell` libre, LoS | Invoque un `DECOY` (1 PV, bloque LoS et déplacement, TTL 2 rounds) |

### 5.3 Évolutions BDD (`#145`, `#148`, `#149`)
Colonnes ajoutées de façon idempotente dans une nouvelle migration SQL :

```sql
-- Table class : stats PA/PM, identité visuelle et sorts v2
ALTER TABLE class
  ADD COLUMN IF NOT EXISTS base_movement_points INT NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS role VARCHAR(50) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS icon VARCHAR(80) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS spells JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Table match : versioning moteur et loadouts figés par joueur
ALTER TABLE match
  ADD COLUMN IF NOT EXISTS engine_version VARCHAR(16) NOT NULL DEFAULT '1.0.0',
  ADD COLUMN IF NOT EXISTS p1_loadout JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS p2_loadout JSONB NOT NULL DEFAULT '[]'::jsonb;
```

### 5.4 Contrat REST `GET /api/classes` & `GET /api/classes/:id`
Les champs v1 (`available_functions`, `base_action_points`, etc.) sont **conservés** pour ne pas casser les clients existants ; les champs v2 sont ajoutés :

```json
{
  "class_id": 1,
  "name": "Guerrier",
  "role": "Bruiser corps-à-corps",
  "icon": "class_warrior",
  "description": "Combattant polyvalent spécialisé dans le corps à corps et les assauts rapides.",
  "base_health": 130,
  "base_range": 1,
  "base_damage": 18,
  "base_action_points": 6,
  "base_movement_points": 4,
  "stats": {
    "health": 130,
    "range": 1,
    "damage": 18,
    "action_points": 6,
    "movement_points": 4
  },
  "spells": [ "...5 SpellDefinition..." ],
  "available_functions": [ "...compatibilité v1..." ],
  "required_mission_id": null
}
```

### 5.5 Phase pré-match `LOADOUT` (`#149`)
- **Règle :** avant la Manche 1 d'un match v2, chaque joueur sélectionne **`2` à `3` sorts distincts** parmi les `5` sorts de sa classe. L'attaque de base (`ATTACK`) et le déplacement (`MOVE`) sont toujours disponibles.
- **Durée configurable :** `MATCH_LOADOUT_DURATION_SEC=30` (défaut `30 s`).
- **Expiration du timer :** tout joueur n'ayant pas verrouillé son loadout reçoit automatiquement les **`3` premiers sorts** de sa classe.
- **Machine à états `match.status` v2 :**

```mermaid
stateDiagram-v2
    [*] --> LOADOUT : match:found (match v2)
    LOADOUT --> CODING : bothLoadoutLocked || loadoutTimer == 0
    CODING --> SIMULATING : allLocked || timer == 0
    SIMULATING --> INTERMISSION : Manche terminée et score < 2 et round < 3
    INTERMISSION --> CODING : Fin intermède (Manche 2 ou 3)
    SIMULATING --> FINISHED : Victoire BO3 (2 pts) ou fin Manche 3
    LOADOUT --> FINISHED : Déconnexion > graceSeconds (FORFEIT)
    CODING --> FINISHED : Déconnexion > graceSeconds (FORFEIT)
    INTERMISSION --> FINISHED : Déconnexion > graceSeconds (FORFEIT)
    LOADOUT --> CANCELLED : Erreur critique d initialisation
    FINISHED --> [*]
    CANCELLED --> [*]
```

#### Événements Socket.io ajoutés en v2
| Direction | Événement | Payload JSON |
|---|---|---|
| Client → Serveur | `match:select_loadout` | `{ "matchId": number, "spells": string[] }` (2 à 3 IDs uniques de la classe du joueur) |
| Serveur → `match:<id>` | `match:loadout_locked` | `{ "matchId": number, "playerId": number, "allLocked": boolean }` |
| Serveur → `player:<id>` | `match:loadout_complete` | `{ "matchId": number, "yourLoadout": string[], "phaseEndsAt": string }` *(le loadout adverse reste masqué en Ranked tant que non joué)* |
| Serveur → `socket` | `socket:error` | Codes ajoutés : `INVALID_LOADOUT`, `LOADOUT_LOCKED` |

*(En `match:state`, ajout optionnel v2 : `loadoutLocked`, `opponentLoadoutLocked`, `yourLoadout`, `engineVersion`.)*

---

## 6. Éléments dynamiques équitables de carte (`#151`, `#152`)

Toute apparition ou placement est calculé exclusivement à partir du PRNG seedé (`map_seed`) pour garantir le déterminisme et la symétrie.

### 6.1 Drops symétriques et télégraphés
- **Constantes normatives :**
  - `DROP_FIRST_ROUND = 3` (premier télégraphage annoncé au round 3).
  - `DROP_SPAWN_INTERVAL = 4` (nouvelle annonce tous les 4 rounds : 3, 7, 11, 15).
  - `DROP_TELEGRAPH_ROUNDS = 2` (un drop annoncé au round `r` devient actif au début du round `r + 2`).
  - Arrêt de génération des nouveaux drops dès l'activation de la Mort Subite (`round >= suddenDeath.startRound`).
- **Équité spatiale obligatoire :**
  - Soit **1 paire en miroir central** `(x, y)` et `(width - 1 - x, height - 1 - y)` (cases libres hors spawn),
  - Soit **1 drop unique sur l'axe médian** équidistant (si les spawns sont à distance de Manhattan égale).
- **4 types de drops (`drop.type`) :**

| `drop.type` | Effet immédiat au ramassage (passage du bot sur la case) |
|---|---|
| `HEAL_ORB` | Restaure `+25 PV` (plafonné à `maxHp`) |
| `ENERGY_BOOST` | `+2 PA` ou `+1 PM` au prochain tour (`bonus: { ap: 2, mp: 0 }` ou `{ ap: 0, mp: 1 }`) |
| `POWER_CELL` | Applique `DAMAGE_BOOST` (`+25 %` dégâts sur la prochaine attaque/sort offensif) |
| `SHIELD_ORB` | Applique `SHIELD` (`-50 %` dégâts reçus pendant 1 tour) |

### 6.2 Portails reliés symétriques
- Générés par paires miroirs (0 ou 1 paire selon `template`, défaut 1 paire sur `corridors` et `diagonals`, 0–1 sur `central_pillars`).
- **`cooldownTurns = 2`** : lorsqu'un bot entre sur un portail prêt et que la case du portail lié est libre, il est immédiatement téléporté sur le portail lié **pour `0 PM` supplémentaire**, et la paire entre en cooldown pour `2` rounds.
- Si la case de sortie est occupée, la téléportation n'a pas lieu (événement `PORTAL_BLOCKED`).

### 6.3 Cases tactiques symétriques (`tacticalTiles`)
| `tile.type` | Effet |
|---|---|
| `HIGH_GROUND` | `+1` à la portée maximale effective (`effectiveMaxRange`) de toute attaque/sort à portée `> 1` lancé depuis cette case |
| `HAZARD` | Inflige **`10` dégâts** en fin de tour à tout bot stationné sur cette case (ignore `SHIELD`) |

---

## 7. Contrat de parité API Bot Python (`GameContext`) ↔ Moteur JS (`#146`, `#147`, `#148`, `#151`, `#158`)

### 7.1 Propriétés et méthodes exposées à `def on_tick(game):`

#### État & inspection
| Membre Python | Type de retour | Description |
|---|---|---|
| `game.me` / `game.self` | `BotView` | État complet du bot (`id`, `name`, `class`, `hp`, `maxHp`, `ap`, `maxAp`, `mp`, `maxMp`, `range`, `damage`, `x`, `y`, `position`, `direction`, `isAlive`, `shieldActive`, `statuses`, `cooldowns`, `loadout`) |
| `game.enemy` / `game.nearest_enemy()` | `BotView \| None` | Bot adverse vivant ou `None` |
| `game.round_number` | `int` | Numéro du round courant |
| `game.safe_zone` | `dict \| None` | `{ minX, maxX, minY, maxY }` |
| `game.sudden_death_active` | `bool` | Indique si la Mort Subite est active |
| `game.distance_to(target)` | `int` | Distance de Manhattan (retourne `999999` si cible invalide) |
| `game.has_line_of_sight(target)` | `bool` | Vérifie la LoS (obstacles actifs + leurres `DECOY`) |
| `game.scan()` | `dict` | Snapshot complet (`roundNumber`, `self`, `enemies`, `grid`, `safeZone`, `suddenDeathActive`, `activeDrops`, `upcomingDrops`, `portals`, `tacticalTiles`, `boardEntities`) |
| `game.get_pickups()` | `list[dict]` | Drops actifs ramassables (`id`, `type`, `x`, `y`, `spawnedRound`) |
| `game.get_upcoming_drops()` | `list[dict]` | Drops télégraphés (`id`, `type`, `x`, `y`, `activatesAtRound`) |
| `game.get_portals()` | `list[dict]` | Portails et leur cooldown courant (`id`, `pairId`, `x`, `y`, `linkedPortalId`, `remainingCooldown`) |
| `game.get_tactical_tiles()` | `list[dict]` | Liste des cases `HIGH_GROUND` / `HAZARD` |
| `game.get_entities()` | `list[dict]` | Pièges (`TRAP`) et leurres (`DECOY`) actifs |
| `game.get_map_events()` | `dict` | Agrégat pratique `{ activeDrops, upcomingDrops, portals, tacticalTiles, boardEntities }` |
| `game.get_cooldowns()` | `dict[str, int]` | Copie des cooldowns restants du bot actif |
| `game.get_statuses(target=None)` | `list[dict]` | Statuts actifs du bot courant (ou de `target`) |
| `game.log(*args)` | `None` | Ajoute un message de debug au tick courant (**max `5` messages/action**, **`160` caractères** par message, excédent tronqué avec `logTruncated: true`) |

#### Actions
| Méthode Python | Action moteur émise | Coût |
|---|---|---|
| `game.move(direction)` | `{ "type": "MOVE", "direction": "UP"\|"DOWN"\|"LEFT"\|"RIGHT" }` | `1 PM` |
| `game.move_towards(target)` | `MOVE` vers la case libre rapprochant de `target` (ou `PASS`) | `1 PM` |
| `game.attack(target=None)` | `{ "type": "ATTACK", "targetId"?: string }` | `2 PA` |
| `game.cast(spell_id, target=None)` | `{ "type": "CAST", "spellId": str, "target"?: {x,y}\|BotView, "targetId"?: str, "direction"?: str }` | `spell.apCost` (+ `mpCost`) |
| `game.charge(direction)` | Alias v1 → `cast("charge", direction)` | `3 PA` |
| `game.shield()` | Alias v1 → `cast("shield")` | `2 PA` |
| `game.snipe(target=None)` | Alias v1 → `cast("piercing_snipe", target)` (ou `snipe` en v1) | `4 PA` (v2) / `3 PA` (v1) |
| `game.wait()` / `game.pass_turn()` | `{ "type": "PASS" }` | `0` |

### 7.2 Codes d'échec structurés (`result.reason`, `#158`)
Tout échec d'action retourne `{ "success": false, "reason": "<CODE>" }` :

| Code `result.reason` | Signification |
|---|---|
| `INSUFFICIENT_AP` | Pas assez de PA pour l'attaque ou le sort |
| `INSUFFICIENT_MP` | Pas assez de PM pour se déplacer ou lancer le sort |
| `SPELL_ON_COOLDOWN` | Sort encore en récupération (`cooldownTurns`) |
| `SPELL_NOT_IN_LOADOUT` | Sort de la classe non sélectionné dans le loadout du match |
| `SKILL_NOT_ALLOWED_FOR_CLASS` | Sort ou compétence appartenant à une autre classe |
| `UNKNOWN_SPELL` | Identifiant de sort inconnu |
| `BELOW_MIN_RANGE` | Cible trop proche (`distance < minRange`) |
| `OUT_OF_RANGE` | Cible hors portée (`distance > effectiveMaxRange`) |
| `NOT_IN_LINE` | Sort `lineOnly` lancé hors axe orthogonal |
| `LINE_OF_SIGHT_BLOCKED` | Obstacle actif ou leurre `DECOY` sur la ligne de vue |
| `INVALID_DIRECTION` | Direction absente ou invalide |
| `INVALID_TARGET` | Cible absente, morte ou hors grille |
| `CELL_OCCUPIED` | Case cible occupée (bond/téléportation/leurre/piège) |
| `ILLEGAL_MOVE` | Déplacement hors grille ou sur case bloquée |
| `MAX_ACTIONS_REACHED` | Plafond `MAX_ACTIONS_PER_TURN = 12` atteint |
| `BOT_RUNTIME_ERROR` | Erreur de compilation ou exception Python capturée dans `result.botError` |

### 7.3 Payload JSON transmis au Juge Python (`sandbox/judge/runner.py`)
```json
{
  "engineVersion": "2.0.0",
  "matchId": "match_1234",
  "maxRounds": 50,
  "mapSeed": 1847291032,
  "gridOptions": {
    "width": 14,
    "height": 10,
    "template": "central_pillars",
    "symmetry": "central",
    "obstacles": [],
    "spawns": { "p1": { "x": 0, "y": 0 }, "p2": { "x": 13, "y": 9 } },
    "portals": [],
    "tacticalTiles": []
  },
  "bot1": { "id": "bot1", "name": "Alpha", "class": "Guerrier", "loadout": ["brutal_strike", "charge", "tactical_leap"] },
  "bot2": { "id": "bot2", "name": "Beta", "class": "Sniper", "loadout": ["precise_shot", "lob_shot", "slow_trap"] },
  "code1": "def on_tick(game):\n    ...",
  "code2": "def on_tick(game):\n    ...",
  "suddenDeath": { "enabled": true, "startRound": 20, "shrinkInterval": 3, "damagePerRound": 15, "clearObstaclesOnStart": true },
  "modifiers": {}
}
```

---

## 8. Format `replay_log` v2 (`MatchLogger`) (`#144`, `#150`, `#152`, `#158`)

### 8.1 Exemple JSON normatif complet
```json
{
  "metadata": {
    "engineVersion": "2.0.0",
    "matchId": "match_1234",
    "date": "2026-12-19T15:00:00.000Z",
    "maxRounds": 50,
    "mapSeed": 1847291032,
    "modifiers": {},
    "suddenDeath": {
      "startRound": 20,
      "shrinkInterval": 3,
      "damagePerRound": 15,
      "clearObstaclesOnStart": true,
      "minSafeZoneSize": 2
    },
    "grid": {
      "width": 14,
      "height": 10,
      "template": "central_pillars",
      "symmetry": "central",
      "obstacles": [{ "x": 3, "y": 2 }, { "x": 10, "y": 7 }],
      "portals": [{ "id": "portal_a1", "pairId": "portal_a", "x": 2, "y": 7, "linkedPortalId": "portal_a2", "cooldownTurns": 2 }],
      "tacticalTiles": [{ "x": 6, "y": 4, "type": "HIGH_GROUND" }]
    },
    "bots": [
      {
        "id": "bot1",
        "name": "Alpha",
        "class": "Guerrier",
        "maxHp": 130,
        "range": 1,
        "damage": 18,
        "maxAp": 6,
        "maxMp": 4,
        "loadout": ["brutal_strike", "charge", "tactical_leap"],
        "initialPosition": { "x": 0, "y": 0 },
        "initialDirection": "EAST"
      }
    ]
  },
  "rounds": [
    {
      "roundNumber": 3,
      "obstaclesActive": true,
      "safeZone": { "minX": 0, "maxX": 13, "minY": 0, "maxY": 9 },
      "upcomingDrops": [
        { "id": "drop_3_1", "type": "HEAL_ORB", "x": 6, "y": 4, "activatesAtRound": 5 }
      ],
      "activeDrops": [],
      "portalStates": [
        { "id": "portal_a1", "remainingCooldown": 0 }
      ],
      "boardEntities": [
        { "id": "trap_1", "type": "TRAP", "ownerId": "bot2", "x": 5, "y": 4, "ttlRounds": 3 }
      ],
      "environmentEvents": [
        { "type": "DROP_TELEGRAPHED", "drop": { "id": "drop_3_1", "type": "HEAL_ORB", "x": 6, "y": 4, "activatesAtRound": 5 } }
      ],
      "turns": [
        {
          "step": 1,
          "botId": "bot1",
          "action": { "type": "CAST", "spellId": "tactical_leap", "target": { "x": 2, "y": 1 } },
          "result": { "success": true, "apSpent": 2, "mpSpent": 0 },
          "logs": ["saut vers le centre"],
          "events": [
            { "type": "SPELL_CAST", "spellId": "tactical_leap", "botId": "bot1", "targetId": null, "targetPos": { "x": 2, "y": 1 }, "damage": 0, "shieldAbsorbed": 0 }
          ],
          "snapshot": [
            {
              "id": "bot1",
              "hp": 130,
              "ap": 4,
              "maxAp": 6,
              "mp": 4,
              "maxMp": 4,
              "position": { "x": 2, "y": 1 },
              "direction": "EAST",
              "isAlive": true,
              "shieldActive": false,
              "statuses": [],
              "cooldowns": { "tactical_leap": 2 }
            }
          ]
        }
      ]
    }
  ],
  "result": {
    "winnerId": "bot1",
    "reason": "ELIMINATION",
    "totalRounds": 12,
    "finalBots": [
      { "id": "bot1", "hp": 48, "isAlive": true, "position": { "x": 9, "y": 6 } }
    ]
  }
}
```

### 8.2 Inventaire normatif des événements

#### `round.environmentEvents[]`
- **Mort Subite (hérités v1) :** `SUDDEN_DEATH_ACTIVATED`, `OBSTACLES_CLEARED`, `ZONE_SHRUNK`, `ZONE_DAMAGE`, `BOT_ELIMINATED`.
- **Drops v2 :** `DROP_TELEGRAPHED`, `DROP_SPAWNED`, `DROP_EXPIRED`.
- **Portails & entités v2 :** `PORTAL_COOLDOWN_TICK`, `ENTITY_EXPIRED`.

#### `turn.events[]`
- **Déplacement & combat :** `BOT_MOVED`, `BOT_TELEPORTED`, `PORTAL_USED`, `PORTAL_BLOCKED`, `ATTACK_RESOLVED`, `ATTACK_BLOCKED`, `TURN_PASSED`, `BOT_ELIMINATED`.
- **Sorts & statuts :** `SPELL_CAST`, `SPELL_FAILED`, `SKILL_USED` *(conservé pour rétrocompatibilité visuelle v1/v2)*, `STATUS_APPLIED`, `STATUS_EXPIRED`, `DOT_DAMAGE`, `THORNS_REFLECTED`, `HEAL_APPLIED`.
- **Physique & grille :** `FORCED_MOVE`, `FORCED_MOVE_BLOCKED`, `COLLISION_DAMAGED`, `DROP_PICKED`, `TRAP_PLACED`, `TRAP_TRIGGERED`, `DECOY_SPAWNED`, `DECOY_DESTROYED`, `TILE_EFFECT_TRIGGERED`.

---

## 9. Matrice de traçabilité (Lot 1 & Lot 2)

| Issue | Périmètre | Section du contrat |
|---|---|---|
| **#145** | BDD/Back : `engine_version` & rétrocompatibilité | §1 |
| **#146** | Moteur : PA/PM & grilles `14x10`–`16x12` symétriques / PRNG seedé | §2, §3, §7 |
| **#147** | Moteur : sorts avancés, `minRange`, cooldown, cloche, push+collision, statuts, entités | §4, §7 |
| **#148** | Moteur/BDD : 4 archétypes × 5 sorts & `/api/classes` | §5.1 – §5.4 |
| **#149** | Back/Front : phase de Loadout pré-match (2–3 sorts parmi 5) | §5.5 |
| **#150** | Front : Canvas & HUD v2 (jauges PV/PA/PM, icônes, statuts/cooldowns) | §5.1, §8 |
| **#151** | Moteur : drops télégraphés, portails liés, cases tactiques | §6, §7 |
| **#152** | Front : rendu Canvas des drops, portails et cases tactiques | §6, §8 |
| **#153** | QA/Moteur : simulateur d'équilibrage (500 matchs Bot vs Bot) | §5.1, §5.2 |
| **#158** | Moteur : `game.log()` & raisons d'échec structurées | §3.4, §7.1, §7.2, §8 |
| **#160** | Back : Game Review automatisé depuis `replay_log` | §7.2, §8 |
| **#162** | Moteur : validateur AST Python (hors scope direct replay, appliqué avant `compile_bot_script`) | §7.3 |
| **#163** | Moteur/Back : modificateurs de partie (`metadata.modifiers`) | §7.3, §8.1 |
