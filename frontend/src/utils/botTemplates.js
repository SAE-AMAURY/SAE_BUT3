/**
 * Scripts Python et aide de l'API Bot (issue #97).
 *
 * L'API documentée ici est celle de GameContext dans le Juge Python
 * (sandbox/judge/runner.py) : les tests vérifient que les deux restent alignés.
 */

/** Script proposé à un joueur qui n'a encore rien sauvegardé. */
export const STARTER_SCRIPT = `# Script de départ : fonce sur l'ennemi et l'attaque dès qu'il est à portée.
# on_tick(game) est appelé à chaque fois que votre bot doit agir :
# une seule action par appel (déplacement, attaque ou attente).
def on_tick(game):
    enemy = game.nearest_enemy()
    if enemy is None:
        game.wait()
        return

    # Distances en cases (Manhattan) ; la portée dépend de la classe du bot.
    if game.distance_to(enemy) <= game.me.range and game.has_line_of_sight(enemy):
        game.attack(enemy)
    else:
        game.move_towards(enemy)
`;

/** IA d'entraînement : une par stratégie reconnue par le moteur interne. */
export const TRAINING_OPPONENTS = [
  {
    id: 'mannequin',
    name: 'Mannequin',
    class: 'Tank',
    description: "Ne fait rien : idéal pour vérifier qu'on sait l'atteindre.",
    code: `def on_tick(game):
    game.wait()
`,
  },
  {
    id: 'bagarreur',
    name: 'Bagarreur',
    class: 'Guerrier',
    description: 'Fonce au corps à corps et frappe dès que possible.',
    code: `def on_tick(game):
    enemy = game.nearest_enemy()
    if enemy is None:
        game.wait()
        return
    if game.distance_to(enemy) <= game.me.range and game.has_line_of_sight(enemy):
        game.attack(enemy)
    else:
        game.move_towards(enemy)
`,
  },
  {
    id: 'tireur',
    name: 'Tireur prudent',
    class: 'Sniper',
    description: 'Garde ses distances et tire de loin, en ligne de vue.',
    code: `def keep_distance(game, enemy):
    # Recule d'une case en restant dans la grille.
    grid = game.scan()['grid']
    dx = game.me.x - enemy.x
    dy = game.me.y - enemy.y
    if abs(dx) >= abs(dy):
        step = 'RIGHT' if dx >= 0 else 'LEFT'
        target_x = game.me.x + (1 if dx >= 0 else -1)
        if 0 <= target_x < grid['width']:
            game.move(step)
            return
    step = 'DOWN' if dy >= 0 else 'UP'
    target_y = game.me.y + (1 if dy >= 0 else -1)
    if 0 <= target_y < grid['height']:
        game.move(step)
    else:
        game.wait()


def on_tick(game):
    enemy = game.nearest_enemy()
    if enemy is None:
        game.wait()
        return
    distance = game.distance_to(enemy)
    if distance <= game.me.range and game.has_line_of_sight(enemy):
        game.attack(enemy)
    elif distance <= 2:
        keep_distance(game, enemy)
    else:
        game.move_towards(enemy)
`,
  },
];

/** Contenu du panneau « Aide API Bot ». */
export const BOT_API_REFERENCE = [
  {
    title: 'Observer',
    entries: [
      {
        name: 'me',
        signature: 'game.me',
        description:
          'Votre bot : hp, maxHp, ap, maxAp, range, damage, x, y, direction, isAlive, class.',
      },
      {
        name: 'self',
        signature: 'game.self',
        description: 'Alias de game.me.',
      },
      {
        name: 'enemy',
        signature: 'game.enemy',
        description:
          "Bot ennemi (alias de nearest_enemy()), ou None s'il est éliminé.",
      },
      {
        name: 'round_number',
        signature: 'game.round_number',
        description: 'Numéro du round en cours.',
      },
      {
        name: 'nearest_enemy',
        signature: 'game.nearest_enemy()',
        description:
          "Bot ennemi (mêmes champs que game.me), ou None s'il est éliminé.",
      },
      {
        name: 'distance_to',
        signature: 'game.distance_to(cible)',
        description:
          'Distance en cases (Manhattan) jusqu’à un bot ou une position {x, y}.',
      },
      {
        name: 'has_line_of_sight',
        signature: 'game.has_line_of_sight(cible)',
        description: 'True si aucun obstacle ne bloque le tir vers la cible.',
      },
      {
        name: 'scan',
        signature: 'game.scan()',
        description:
          "Vue d'ensemble : roundNumber, self, enemies, grid (width, height, obstacles, bots), safeZone et suddenDeathActive.",
      },
      {
        name: 'sudden_death_active',
        signature: 'game.sudden_death_active',
        description:
          'True une fois la mort subite déclenchée : les obstacles disparaissent et la zone sûre rétrécit.',
      },
      {
        name: 'safe_zone',
        signature: 'game.safe_zone',
        description:
          'Zone sûre {minX, maxX, minY, maxY} pendant la mort subite (None sinon) : hors de cette zone, le bot perd des PV à chaque round.',
      },
      {
        name: 'get_cooldowns',
        signature: 'game.get_cooldowns()',
        description:
          'Dictionnaire des cooldowns restants de vos sorts v2 (en tours).',
      },
      {
        name: 'get_statuses',
        signature: 'game.get_statuses(cible=None)',
        description:
          'Liste des statuts actifs sur votre bot (ou sur la cible fournie).',
      },
      {
        name: 'get_entities',
        signature: 'game.get_entities()',
        description:
          'Liste des pièges (TRAP) et leurres (DECOY) présents sur la grille.',
      },
      {
        name: 'get_pickups',
        signature: 'game.get_pickups()',
        description:
          'Liste des drops actifs ramassables (HEAL_ORB, ENERGY_BOOST, POWER_CELL, SHIELD_ORB).',
      },
      {
        name: 'get_upcoming_drops',
        signature: 'game.get_upcoming_drops()',
        description:
          'Liste des drops télégraphés annoncés pour les prochains rounds.',
      },
      {
        name: 'get_portals',
        signature: 'game.get_portals()',
        description:
          'Liste des portails liés de la carte et de leur cooldown restant.',
      },
      {
        name: 'get_tactical_tiles',
        signature: 'game.get_tactical_tiles()',
        description:
          'Liste des cases tactiques spéciales (HIGH_GROUND, HAZARD).',
      },
      {
        name: 'get_map_events',
        signature: 'game.get_map_events()',
        description:
          'Agrégat complet des drops actifs/annoncés, portails, cases tactiques et entités.',
      },
      {
        name: 'log',
        signature: 'game.log(*args)',
        description:
          'Ajoute un message de debug au tick courant dans le replay (max 5 messages / 160 caractères).',
      },
    ],
  },
  {
    title: 'Agir (une action par appel)',
    entries: [
      {
        name: 'move',
        signature: "game.move('UP' | 'DOWN' | 'LEFT' | 'RIGHT')",
        description: "Avance d'une case. Coût : 1 PA.",
      },
      {
        name: 'move_towards',
        signature: 'game.move_towards(cible)',
        description:
          "Avance d'une case vers la cible en contournant les obstacles proches. Coût : 1 PA.",
      },
      {
        name: 'attack',
        signature: 'game.attack(cible)',
        description:
          'Attaque si la cible est à portée et en ligne de vue. Coût : 2 PA.',
      },
      {
        name: 'wait',
        signature: 'game.wait()',
        description: 'Passe le tour sans agir. Coût : 0 PA.',
      },
      {
        name: 'pass_turn',
        signature: 'game.pass_turn()',
        description: 'Alias de game.wait().',
      },
    ],
  },
  {
    title: 'Compétences de classe',
    entries: [
      {
        name: 'charge',
        signature: "game.charge('UP' | 'DOWN' | 'LEFT' | 'RIGHT')",
        description:
          "Guerrier uniquement. Fonce jusqu'à 2 cases ; si l'ennemi devient adjacent et visible, inflige 140 % des dégâts. Coût : 3 PA.",
      },
      {
        name: 'shield',
        signature: 'game.shield()',
        description:
          "Tank uniquement. Divise par deux les dégâts de la prochaine attaque reçue, jusqu'à votre prochain tour. Coût : 2 PA.",
      },
      {
        name: 'snipe',
        signature: 'game.snipe(cible)',
        description:
          'Sniper uniquement. Tir à portée + 2 cases, en ligne de vue, infligeant 150 % des dégâts. Coût : 3 PA.',
      },
      {
        name: 'cast',
        signature: 'game.cast(spell_id, cible=None)',
        description:
          'Moteur v2 : lance un sort du loadout (direction, bot ou case {x, y}).',
      },
    ],
  },
];
