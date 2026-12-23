"""PRNG déterministe Mulberry32 partagé Python <-> JS (Issue #146 / v2-contracts.md §2.2)."""


def hash_seed(seed):
    """Normalise une graine numérique ou chaîne en entier non signé 32 bits (FNV-1a)."""
    if isinstance(seed, (int, float)) and not isinstance(seed, bool):
        return int(seed) & 0xFFFFFFFF
    text = str(seed if seed is not None else '0')
    h = 0x811C9DC5
    for ch in text:
        h ^= ord(ch)
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h & 0xFFFFFFFF


def create_seeded_rng(seed):
    """Construit un générateur Mulberry32 retournant des flottants dans [0, 1[."""
    state = hash_seed(seed)

    def next_float():
        nonlocal state
        state = (state + 0x6D2B79F5) & 0xFFFFFFFF
        t = ((state ^ (state >> 15)) * (1 | state)) & 0xFFFFFFFF
        t = (t + ((t ^ (t >> 7)) * (61 | t))) & 0xFFFFFFFF
        t = (t ^ (t >> 14)) & 0xFFFFFFFF
        return t / 4294967296.0

    return next_float


def next_int(rng, min_val, max_val):
    """Tire un entier déterministe dans [min_val, max_val] inclus."""
    return min_val + int(rng() * (max_val - min_val + 1))
