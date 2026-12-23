"""Empreinte AST Python normalisée pour la détection de plagiat (Issue #185)."""

import ast
import hashlib


def _build_shingles(tokens, size=3):
    if len(tokens) < size:
        return sorted(set([' '.join(tokens)])) if tokens else []
    return sorted({
        ' '.join(tokens[i:i + size])
        for i in range(len(tokens) - size + 1)
    })


class _AstNormalizer(ast.NodeVisitor):
    """Parcourt l'AST en alpha-renommant variables, paramètres et fonctions auxiliaires."""

    def __init__(self):
        self.tokens = []
        self.node_count = 0
        self._var_map = {}
        self._arg_map = {}
        self._func_map = {}

    def _norm_name(self, name, mapping, prefix):
        if name == 'on_tick':
            return 'on_tick'
        if name not in mapping:
            mapping[name] = f'{prefix}_{len(mapping)}'
        return mapping[name]

    def generic_visit(self, node):
        self.node_count += 1
        self.tokens.append(type(node).__name__)
        super().generic_visit(node)

    def visit_FunctionDef(self, node):
        self.node_count += 1
        norm_fn = self._norm_name(node.name, self._func_map, 'FUNC')
        self.tokens.append(f'DEF:{norm_fn}')
        for arg in node.args.args:
            self.tokens.append(f'ARG:{self._norm_name(arg.arg, self._arg_map, "ARG")}')
        for stmt in node.body:
            self.visit(stmt)

    def visit_Name(self, node):
        self.node_count += 1
        if node.id in self._func_map:
            token = f'REF:{self._func_map[node.id]}'
        elif node.id in self._arg_map:
            token = f'REF:{self._arg_map[node.id]}'
        else:
            token = f'VAR:{self._norm_name(node.id, self._var_map, "VAR")}'
        self.tokens.append(token)

    def visit_Attribute(self, node):
        self.node_count += 1
        self.visit(node.value)
        self.tokens.append(f'ATTR:{node.attr}')

    def visit_Constant(self, node):
        self.node_count += 1
        if isinstance(node.value, bool):
            self.tokens.append(f'BOOL:{node.value}')
        elif isinstance(node.value, (int, float)):
            self.tokens.append('NUM')
        elif isinstance(node.value, str):
            self.tokens.append('STR')
        elif node.value is None:
            self.tokens.append('NONE')
        else:
            self.tokens.append('CONST')


def compute_ast_fingerprint(code):
    """Calcule l'empreinte AST normalisée (SHA-256, tokens, shingles 3-gram) d'un script Python."""
    if not isinstance(code, str) or not code.strip():
        return {
            'ast_hash': hashlib.sha256(b'').hexdigest(),
            'node_count': 0,
            'tokens': [],
            'shingles': [],
        }

    try:
        tree = ast.parse(code)
    except SyntaxError:
        return {
            'ast_hash': hashlib.sha256(b'SYNTAX_ERROR').hexdigest(),
            'node_count': 0,
            'tokens': [],
            'shingles': [],
            'syntax_error': True,
        }

    normalizer = _AstNormalizer()
    normalizer.visit(tree)

    joined = '|'.join(normalizer.tokens)
    ast_hash = hashlib.sha256(joined.encode('utf-8')).hexdigest()
    shingles = _build_shingles(normalizer.tokens, size=3)

    return {
        'ast_hash': ast_hash,
        'node_count': normalizer.node_count,
        'tokens': normalizer.tokens,
        'shingles': shingles,
    }


def compute_ast_similarity(fp_a, fp_b):
    """Calcule la similarité exacte et Jaccard entre deux empreintes AST."""
    if not fp_a or not fp_b:
        return {'exact_match': False, 'jaccard_similarity': 0.0, 'similarity': 0.0}

    hash_a = fp_a.get('ast_hash')
    hash_b = fp_b.get('ast_hash')
    exact_match = bool(hash_a and hash_b and hash_a == hash_b)

    set_a = set(fp_a.get('shingles') or [])
    set_b = set(fp_b.get('shingles') or [])
    if not set_a and not set_b:
        jaccard = 1.0 if exact_match else 0.0
    elif not set_a or not set_b:
        jaccard = 0.0
    else:
        jaccard = round(len(set_a & set_b) / len(set_a | set_b), 4)

    similarity = 1.0 if exact_match else jaccard
    return {
        'exact_match': exact_match,
        'jaccard_similarity': jaccard,
        'similarity': similarity,
    }
