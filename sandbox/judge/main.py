"""Point d'entrée CLI du Juge dans le conteneur Sandbox."""

import json
import os
import sys

# Garantit la résolution du package `judge` même avec `python3 -I`
JUDGE_PARENT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
if JUDGE_PARENT_DIR not in sys.path:
    sys.path.insert(0, JUDGE_PARENT_DIR)

from judge.runner import run_match


def main():
    real_stdout = sys.stdout
    try:
        raw_input = sys.stdin.read()
        if not raw_input or not raw_input.strip():
            raise ValueError('Entrée JSON vide sur stdin')
        payload = json.loads(raw_input)
        result = run_match(payload)
        real_stdout.write(json.dumps(result) + '\n')
        real_stdout.flush()
    except Exception as exc:
        sys.stderr.write('Erreur Juge Sandbox: {0}\n'.format(exc))
        sys.stderr.flush()
        sys.exit(1)


if __name__ == '__main__':
    main()
