"""Générateur de cartes symétriques v2.0 (parité exacte avec mapGenerator.js, Issue #146)."""

from collections import deque

from .prng import create_seeded_rng, hash_seed

V2_MAP_LIMITS = {
    'minWidth': 14,
    'maxWidth': 16,
    'minHeight': 10,
    'maxHeight': 12,
    'defaultWidth': 14,
    'defaultHeight': 10,
}

V2_MAP_TEMPLATES = {
    'open_arena': {'ratioPct': 10},
    'corridors': {'ratioPct': 19},
    'central_pillars': {'ratioPct': 15},
    'diagonals': {'ratioPct': 16},
}

ORTHOGONAL_DIRS = (
    (1, 0),
    (-1, 0),
    (0, 1),
    (0, -1),
)


def _is_within_grid(x, y, width, height):
    return 0 <= x < width and 0 <= y < height


def _sort_obstacles(obstacles):
    return sorted(obstacles, key=lambda o: (o['y'], o['x']))


def get_v2_default_spawns(width=14, height=10):
    """Retourne les positions de spawn par défaut des cartes v2.0 (coins opposés)."""
    if (
        not isinstance(width, int)
        or isinstance(width, bool)
        or not isinstance(height, int)
        or isinstance(height, bool)
        or width < V2_MAP_LIMITS['minWidth']
        or width > V2_MAP_LIMITS['maxWidth']
        or height < V2_MAP_LIMITS['minHeight']
        or height > V2_MAP_LIMITS['maxHeight']
    ):
        raise ValueError(
            'Dimensions de carte v2 invalides (attendu 14-16 x 10-12).'
        )
    return {
        'p1': {'x': 0, 'y': 0},
        'p2': {'x': width - 1, 'y': height - 1},
    }


def _get_central_symmetric_point(point, width, height):
    return {'x': width - 1 - point['x'], 'y': height - 1 - point['y']}


def _has_free_neighbor(point, width, height, obstacle_keys):
    for dx, dy in ORTHOGONAL_DIRS:
        nx = point['x'] + dx
        ny = point['y'] + dy
        if _is_within_grid(nx, ny, width, height) and (nx, ny) not in obstacle_keys:
            return True
    return False


def has_valid_path(width, height, obstacles, start, goal):
    """Vérifie via BFS l'existence d'un chemin orthogonal libre entre start et goal."""
    obstacle_keys = {(o['x'], o['y']) for o in (obstacles or [])}
    start_key = (start['x'], start['y'])
    goal_key = (goal['x'], goal['y'])

    if not _is_within_grid(start['x'], start['y'], width, height):
        return False
    if not _is_within_grid(goal['x'], goal['y'], width, height):
        return False
    if start_key in obstacle_keys or goal_key in obstacle_keys:
        return False
    if start_key == goal_key:
        return True

    visited = {start_key}
    queue = deque([start_key])

    while queue:
        cx, cy = queue.popleft()
        for dx, dy in ORTHOGONAL_DIRS:
            nx = cx + dx
            ny = cy + dy
            if not _is_within_grid(nx, ny, width, height):
                continue
            key = (nx, ny)
            if key in obstacle_keys or key in visited:
                continue
            if key == goal_key:
                return True
            visited.add(key)
            queue.append(key)

    return False


def is_symmetric_map(width, height, obstacles, symmetry='central'):
    """Vérifie la symétrie centrale ou horizontale de la liste d'obstacles."""
    if symmetry not in ('central', 'horizontal'):
        return False
    obstacle_keys = {(o['x'], o['y']) for o in (obstacles or [])}
    for obs in obstacles or []:
        x = obs['x']
        y = obs['y']
        if not _is_within_grid(x, y, width, height):
            return False
        if symmetry == 'horizontal':
            sym = (width - 1 - x, y)
        else:
            sym = (width - 1 - x, height - 1 - y)
        if sym not in obstacle_keys:
            return False
    return True


def _build_v2_protected_keys(spawns, width, height):
    protected = set()
    for spawn in (spawns['p1'], spawns['p2']):
        protected.add((spawn['x'], spawn['y']))
        for dx, dy in ORTHOGONAL_DIRS:
            nx = spawn['x'] + dx
            ny = spawn['y'] + dy
            if _is_within_grid(nx, ny, width, height):
                protected.add((nx, ny))
    return protected


def _is_preferred_v2_cell(point, width, height, template):
    x = point['x']
    y = point['y']
    cx = (width - 1) / 2.0
    cy = (height - 1) / 2.0

    if template == 'open_arena':
        return abs(x - cx) >= 1.5 and abs(y - cy) >= 1.5 and (x + y) % 2 == 0
    if template == 'corridors':
        return y % 2 == 1 and 2 <= x <= width - 3
    if template == 'central_pillars':
        return (
            abs(x - cx) <= 4
            and abs(y - cy) <= 3
            and x % 2 == 1
            and y % 2 == 1
        )
    if template == 'diagonals':
        main_diag = abs(x * height - y * width) <= width
        anti_diag = abs(x * height - (height - 1 - y) * width) <= width
        return main_diag or anti_diag
    return False


def _shuffle_with_rng(items, rng):
    for i in range(len(items) - 1, 0, -1):
        j = int(rng() * (i + 1))
        items[i], items[j] = items[j], items[i]


def generate_v2_map(
    width=14, height=10, template='central_pillars', map_seed=1
):
    """Génère une carte symétrique v2.0 déterministe en parité bit-à-bit avec JS."""
    spawns = get_v2_default_spawns(width, height)
    template_cfg = V2_MAP_TEMPLATES.get(template)
    if template_cfg is None:
        raise ValueError('Gabarit de carte v2 inconnu : {0}'.format(template))

    numeric_seed = hash_seed(map_seed)
    rng = create_seeded_rng(numeric_seed)
    target_count = (width * height * template_cfg['ratioPct']) // 100
    protected_keys = _build_v2_protected_keys(spawns, width, height)

    seen = set()
    preferred_pairs = []
    fallback_pairs = []

    for y in range(height):
        for x in range(width):
            p = {'x': x, 'y': y}
            k1 = (x, y)
            if k1 in seen:
                continue

            sym = _get_central_symmetric_point(p, width, height)
            k2 = (sym['x'], sym['y'])
            seen.add(k1)
            seen.add(k2)

            if k1 in protected_keys or k2 in protected_keys:
                continue

            pair = [p] if k1 == k2 else [p, sym]
            if _is_preferred_v2_cell(p, width, height, template):
                preferred_pairs.append(pair)
            else:
                fallback_pairs.append(pair)

    _shuffle_with_rng(preferred_pairs, rng)
    _shuffle_with_rng(fallback_pairs, rng)

    ordered_pairs = preferred_pairs + fallback_pairs
    obstacles = []
    obstacle_keys = set()

    for pair in ordered_pairs:
        if len(obstacles) >= target_count:
            break

        for pt in pair:
            obstacles.append(pt)
            obstacle_keys.add((pt['x'], pt['y']))

        connected = (
            _has_free_neighbor(spawns['p1'], width, height, obstacle_keys)
            and _has_free_neighbor(spawns['p2'], width, height, obstacle_keys)
            and has_valid_path(
                width, height, obstacles, spawns['p1'], spawns['p2']
            )
        )

        if not connected:
            for _ in pair:
                removed = obstacles.pop()
                obstacle_keys.discard((removed['x'], removed['y']))

    free_pairs = []
    free_seen = set()
    for y in range(height):
        for x in range(width):
            p = {'x': x, 'y': y}
            k1 = (x, y)
            if k1 in free_seen:
                continue
            sym = _get_central_symmetric_point(p, width, height)
            k2 = (sym['x'], sym['y'])
            free_seen.add(k1)
            free_seen.add(k2)
            if (
                k1 in protected_keys
                or k2 in protected_keys
                or k1 in obstacle_keys
                or k2 in obstacle_keys
            ):
                continue
            if k1 != k2:
                free_pairs.append([p, sym])

    _shuffle_with_rng(free_pairs, rng)

    used_dynamic_keys = set()
    portals = []
    if template != 'open_arena':
        for pair in free_pairs:
            p_a, p_b = pair
            dist = abs(p_a['x'] - p_b['x']) + abs(p_a['y'] - p_b['y'])
            if dist >= 4:
                used_dynamic_keys.add((p_a['x'], p_a['y']))
                used_dynamic_keys.add((p_b['x'], p_b['y']))
                portals.extend(
                    [
                        {
                            'id': 'portal_a1',
                            'pairId': 'portal_a',
                            'x': p_a['x'],
                            'y': p_a['y'],
                            'linkedPortalId': 'portal_a2',
                            'cooldownTurns': 2,
                        },
                        {
                            'id': 'portal_a2',
                            'pairId': 'portal_a',
                            'x': p_b['x'],
                            'y': p_b['y'],
                            'linkedPortalId': 'portal_a1',
                            'cooldownTurns': 2,
                        },
                    ]
                )
                break

    tactical_tiles = []
    tile_types = ('HIGH_GROUND', 'HAZARD')
    type_idx = 0
    for pair in free_pairs:
        if type_idx >= len(tile_types):
            break
        p_a, p_b = pair
        k_a = (p_a['x'], p_a['y'])
        k_b = (p_b['x'], p_b['y'])
        if k_a in used_dynamic_keys or k_b in used_dynamic_keys:
            continue
        tile_type = tile_types[type_idx]
        type_idx += 1
        used_dynamic_keys.add(k_a)
        used_dynamic_keys.add(k_b)
        tactical_tiles.extend(
            [
                {'x': p_a['x'], 'y': p_a['y'], 'type': tile_type},
                {'x': p_b['x'], 'y': p_b['y'], 'type': tile_type},
            ]
        )

    return {
        'width': width,
        'height': height,
        'template': template,
        'symmetry': 'central',
        'mapSeed': numeric_seed,
        'obstacles': _sort_obstacles(obstacles),
        'spawns': {
            'p1': dict(spawns['p1']),
            'p2': dict(spawns['p2']),
        },
        'portals': portals,
        'tacticalTiles': _sort_obstacles(tactical_tiles),
    }
