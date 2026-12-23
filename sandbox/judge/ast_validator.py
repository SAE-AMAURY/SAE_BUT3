"""Validateur AST Python pré-exécution pour CodeArena (Issue #162).

Bloque en permanence les imports et primitives dangereuses (exec, eval,
__import__, compile, getattr, open, etc.) et applique les contraintes
optionnelles de défi (no_for, no_while, no_comprehensions, max_statements,
no_globals, max_lines).
"""

import ast

FORBIDDEN_CALL_NAMES = frozenset(
    {
        'exec',
        'eval',
        '__import__',
        'compile',
        'getattr',
        'setattr',
        'delattr',
        'globals',
        'locals',
        'vars',
        'open',
        'input',
        'breakpoint',
    }
)

_COMPREHENSION_NODES = (
    ast.ListComp,
    ast.SetComp,
    ast.DictComp,
    ast.GeneratorExp,
)


def _add_violation(violations, code, message, node=None, line=None, col=None):
    v_line = line if line is not None else getattr(node, 'lineno', 1)
    v_col = col if col is not None else (getattr(node, 'col_offset', 0) + 1)
    violations.append(
        {
            'code': code,
            'message': message,
            'line': int(v_line or 1),
            'col': int(v_col or 1),
        }
    )


def _count_statements(tree):
    count = 0
    for node in ast.walk(tree):
        if isinstance(node, ast.stmt) and not isinstance(node, ast.FunctionDef):
            count += 1
    return count


def validate_bot_ast(code, constraints=None):
    """Analyse l'AST d'un script Python et retourne valid, violations et stats."""
    violations = []
    if not isinstance(code, str) or not code.strip():
        _add_violation(
            violations,
            'EMPTY_CODE',
            'Le script joueur est vide.',
            line=1,
            col=1,
        )
        return {
            'valid': False,
            'violations': violations,
            'stats': {'statements': 0, 'lines': 0},
        }

    non_empty_lines = sum(1 for ln in code.splitlines() if ln.strip())

    try:
        tree = ast.parse(code, filename='<bot_script>')
    except SyntaxError as exc:
        _add_violation(
            violations,
            'SYNTAX_ERROR',
            exc.msg or 'Erreur de syntaxe Python.',
            line=exc.lineno or 1,
            col=exc.offset or 1,
        )
        return {
            'valid': False,
            'violations': violations,
            'stats': {'statements': 0, 'lines': non_empty_lines},
        }

    cfg = constraints if isinstance(constraints, dict) else {}
    stmt_count = _count_statements(tree)

    for node in ast.walk(tree):
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            _add_violation(
                violations,
                'FORBIDDEN_IMPORT',
                'Les instructions import sont interdites.',
                node=node,
            )
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            if node.func.id in FORBIDDEN_CALL_NAMES:
                _add_violation(
                    violations,
                    'FORBIDDEN_CALL',
                    'Appel interdit : {0}().'.format(node.func.id),
                    node=node,
                )
        elif isinstance(node, ast.Attribute):
            attr = node.attr or ''
            if attr.startswith('__') and attr.endswith('__'):
                _add_violation(
                    violations,
                    'FORBIDDEN_DUNDER_ACCESS',
                    'Accès interdit à l’attribut interne {0}.'.format(attr),
                    node=node,
                )
        elif cfg.get('no_for') and isinstance(node, (ast.For, ast.AsyncFor)):
            _add_violation(
                violations,
                'FORBIDDEN_FOR_LOOP',
                'Contrainte active : les boucles for sont interdites.',
                node=node,
            )
        elif cfg.get('no_while') and isinstance(node, ast.While):
            _add_violation(
                violations,
                'FORBIDDEN_WHILE_LOOP',
                'Contrainte active : les boucles while sont interdites.',
                node=node,
            )
        elif cfg.get('no_comprehensions') and isinstance(node, _COMPREHENSION_NODES):
            _add_violation(
                violations,
                'FORBIDDEN_COMPREHENSION',
                'Contrainte active : les compréhensions sont interdites.',
                node=node,
            )
        elif cfg.get('no_globals') and isinstance(node, (ast.Global, ast.Nonlocal)):
            _add_violation(
                violations,
                'FORBIDDEN_GLOBAL',
                'Contrainte active : les variables globales sont interdites.',
                node=node,
            )

    if cfg.get('no_globals'):
        for top_node in tree.body:
            if not isinstance(top_node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Expr)):
                _add_violation(
                    violations,
                    'FORBIDDEN_GLOBAL',
                    'Contrainte active : variable globale au niveau module interdite.',
                    node=top_node,
                )

    max_statements = cfg.get('max_statements')
    if (
        isinstance(max_statements, int)
        and not isinstance(max_statements, bool)
        and max_statements > 0
        and stmt_count > max_statements
    ):
        _add_violation(
            violations,
            'MAX_STATEMENTS_EXCEEDED',
            'Trop d’instructions ({0} > {1}).'.format(stmt_count, max_statements),
            line=1,
            col=1,
        )

    max_lines = cfg.get('max_lines')
    if (
        isinstance(max_lines, int)
        and not isinstance(max_lines, bool)
        and max_lines > 0
        and non_empty_lines > max_lines
    ):
        _add_violation(
            violations,
            'MAX_LINES_EXCEEDED',
            'Trop de lignes non vides ({0} > {1}).'.format(non_empty_lines, max_lines),
            line=1,
            col=1,
        )

    return {
        'valid': len(violations) == 0,
        'violations': violations,
        'stats': {'statements': stmt_count, 'lines': non_empty_lines},
    }
