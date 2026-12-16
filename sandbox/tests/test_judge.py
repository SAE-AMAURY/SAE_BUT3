import json
import os
import subprocess
import sys
import unittest

SANDBOX_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
JUDGE_MAIN = os.path.join(SANDBOX_DIR, 'judge', 'main.py')

if SANDBOX_DIR not in sys.path:
    sys.path.insert(0, SANDBOX_DIR)


class TestSandboxJudge(unittest.TestCase):
    def _base_payload(self, code1, code2, grid_options=None, max_rounds=20):
        return {
            'matchId': 'match_test_1',
            'maxRounds': max_rounds,
            'gridOptions': grid_options or {'width': 10, 'height': 6, 'obstacles': []},
            'bot1': {
                'id': 'bot1',
                'name': 'Alpha',
                'class': 'Guerrier',
                'maxHp': 100,
                'hp': 100,
                'range': 1,
                'damage': 25,
                'maxAp': 3,
            },
            'bot2': {
                'id': 'bot2',
                'name': 'Omega',
                'class': 'Guerrier',
                'maxHp': 100,
                'hp': 100,
                'range': 1,
                'damage': 25,
                'maxAp': 3,
            },
            'code1': code1,
            'code2': code2,
        }

    def test_full_match_and_logger_schema_parity(self):
        from judge import run_match

        code1 = """
def on_tick(game):
    enemy = game.nearest_enemy()
    if not enemy:
        game.wait()
        return
    if game.distance_to(enemy) <= game.self.range and game.has_line_of_sight(enemy):
        game.attack(enemy)
    else:
        game.move_towards(enemy)
"""
        code2 = """
def on_tick(game):
    game.wait()
"""
        payload = self._base_payload(code1, code2, max_rounds=30)
        result = run_match(payload)

        self.assertIn('log', result)
        self.assertIn('winner', result)
        self.assertIn('finishReason', result)
        self.assertEqual(result['finishReason'], 'ELIMINATION')
        self.assertIsNotNone(result['winner'])
        self.assertEqual(result['winner']['id'], 'bot1')

        log = result['log']
        self.assertEqual(log['metadata']['matchId'], 'match_test_1')
        self.assertEqual(log['metadata']['maxRounds'], 30)
        self.assertEqual(log['metadata']['grid']['width'], 10)
        self.assertEqual(log['metadata']['grid']['height'], 6)
        self.assertEqual(len(log['metadata']['bots']), 2)
        self.assertGreater(len(log['rounds']), 0)

        first_turn = log['rounds'][0]['turns'][0]
        self.assertIn('step', first_turn)
        self.assertIn('botId', first_turn)
        self.assertIn('action', first_turn)
        self.assertIn('result', first_turn)
        self.assertIn('events', first_turn)
        self.assertIn('snapshot', first_turn)

        self.assertEqual(log['result']['winnerId'], 'bot1')
        self.assertEqual(log['result']['reason'], 'ELIMINATION')
        self.assertEqual(len(log['result']['finalBots']), 2)

    def test_explicit_return_and_dict_key_access_supported(self):
        from judge import run_match

        code1 = """
def on_tick(game):
    enemy = game.nearest_enemy()
    scan_data = game.scan()
    if scan_data['roundNumber'] >= 1 and enemy['x'] > game.me['x']:
        if game.distance_to(enemy) <= game.me.range:
            return {'type': 'ATTACK'}
        return {'type': 'MOVE', 'direction': 'RIGHT'}
    return game.wait()
"""
        code2 = "def on_tick(game):\n    return {'type': 'PASS'}\n"
        payload = self._base_payload(code1, code2, max_rounds=25)
        result = run_match(payload)

        self.assertEqual(result['finishReason'], 'ELIMINATION')
        self.assertEqual(result['winner']['id'], 'bot1')

    def test_line_of_sight_blocks_sniper_shot_behind_obstacle(self):
        from judge import run_match

        code1 = """
def on_tick(game):
    return {'type': 'ATTACK'}
"""
        code2 = """
def on_tick(game):
    game.wait()
"""
        payload = self._base_payload(
            code1,
            code2,
            grid_options={
                'width': 6,
                'height': 3,
                'obstacles': [{'x': 2, 'y': 1}],
            },
            max_rounds=2,
        )
        payload['bot1']['class'] = 'Sniper'
        payload['bot1']['range'] = 5
        payload['bot1']['damage'] = 35

        result = run_match(payload)

        self.assertEqual(result['finishReason'], 'MAX_ROUNDS_REACHED')
        self.assertIsNone(result['winner'])
        first_turn = result['log']['rounds'][0]['turns'][0]
        self.assertFalse(first_turn['result']['success'])
        self.assertEqual(first_turn['result']['reason'], 'LINE_OF_SIGHT_BLOCKED')

    def test_line_of_sight_diagonal_corner_parity(self):
        from judge.engine import has_line_of_sight

        obstacles = {(2, 1), (1, 2)}
        self.assertFalse(
            has_line_of_sight(
                {'x': 1, 'y': 1},
                {'x': 2, 'y': 2},
                width=5,
                height=5,
                is_obstacle=lambda x, y: (x, y) in obstacles,
            )
        )

        single_corner = {(2, 1)}
        self.assertTrue(
            has_line_of_sight(
                {'x': 1, 'y': 1},
                {'x': 2, 'y': 2},
                width=5,
                height=5,
                is_obstacle=lambda x, y: (x, y) in single_corner,
            )
        )

    def test_player_error_and_restricted_builtins_do_not_crash_judge(self):
        from judge import run_match

        bad_code = """
def on_tick(game):
    f = open('/etc/passwd', 'r')
    return {'type': 'PASS'}
"""
        import_code = """
def on_tick(game):
    os = __import__('os')
    return {'type': 'PASS'}
"""
        payload = self._base_payload(bad_code, import_code, max_rounds=2)
        result = run_match(payload)

        self.assertEqual(result['finishReason'], 'MAX_ROUNDS_REACHED')
        self.assertIsNone(result['winner'])
        turn_bot1 = result['log']['rounds'][0]['turns'][0]
        self.assertEqual(turn_bot1['action']['type'], 'PASS')

    def test_cli_entrypoint_isolates_player_print_from_json_stdout(self):
        code1 = """
def on_tick(game):
    print("debug noise from bot1")
    game.wait()
"""
        code2 = """
def on_tick(game):
    print("debug noise from bot2")
    game.wait()
"""
        payload = self._base_payload(code1, code2, max_rounds=2)
        proc = subprocess.run(
            [sys.executable, '-I', '-u', JUDGE_MAIN],
            input=json.dumps(payload),
            text=True,
            capture_output=True,
            timeout=5,
        )

        self.assertEqual(proc.returncode, 0, msg=proc.stderr)
        parsed = json.loads(proc.stdout)
        self.assertEqual(parsed['finishReason'], 'MAX_ROUNDS_REACHED')
        self.assertIn('rounds', parsed['log'])

    def test_sudden_death_clears_obstacles_shrinks_zone_and_deals_damage(self):
        from judge import run_match

        code1 = """
def on_tick(game):
    if game.self.x < 2:
        game.move('RIGHT')
    else:
        game.wait()
"""
        code2 = """
def on_tick(game):
    game.wait()
"""
        payload = self._base_payload(
            code1,
            code2,
            grid_options={'width': 10, 'height': 6, 'obstacles': [{'x': 4, 'y': 3}]},
            max_rounds=10,
        )
        payload['bot1']['maxHp'] = 60
        payload['bot1']['hp'] = 60
        payload['bot2']['maxHp'] = 30
        payload['bot2']['hp'] = 30
        payload['suddenDeath'] = {
            'startRound': 3,
            'shrinkInterval': 1,
            'damagePerRound': 15,
            'clearObstaclesOnStart': True,
        }

        result = run_match(payload)
        self.assertEqual(result['finishReason'], 'ELIMINATION')
        self.assertEqual(result['winner']['id'], 'bot1')
        rounds = {r['roundNumber']: r for r in result['log']['rounds']}
        self.assertFalse(rounds[3]['obstaclesActive'])
        self.assertTrue(
            any(e['type'] == 'OBSTACLES_CLEARED' for e in rounds[3]['environmentEvents'])
        )
        self.assertTrue(
            any(
                e['type'] == 'BOT_ELIMINATED' and e.get('reason') == 'SUDDEN_DEATH'
                for e in rounds[5]['environmentEvents']
            )
        )

    def test_sudden_death_double_ko_when_both_bots_outside_zone(self):
        from judge import run_match

        code = "def on_tick(game):\n    game.wait()\n"
        payload = self._base_payload(code, code, max_rounds=10)
        payload['bot1']['maxHp'] = 15
        payload['bot1']['hp'] = 15
        payload['bot2']['maxHp'] = 15
        payload['bot2']['hp'] = 15
        payload['suddenDeath'] = {
            'startRound': 1,
            'shrinkInterval': 1,
            'damagePerRound': 15,
        }

        result = run_match(payload)
        self.assertEqual(result['finishReason'], 'DOUBLE_KO')
        self.assertIsNone(result['winner'])

    def test_class_skills_charge_and_shield_with_damage_reduction(self):
        from judge import run_match

        code1 = """
def on_tick(game):
    enemy = game.nearest_enemy()
    dist = game.distance_to(enemy)
    if dist <= 3 and game.self.ap >= 3:
        game.charge('RIGHT')
    elif dist <= game.self.range and game.self.ap >= 2:
        game.attack(enemy)
    elif dist > 1:
        game.move('RIGHT')
    else:
        game.wait()
"""
        code2 = """
def on_tick(game):
    if not game.self.shieldActive and game.self.ap >= 2:
        game.shield()
    else:
        game.wait()
"""
        payload = self._base_payload(code1, code2, max_rounds=6)
        payload['suddenDeath'] = False
        payload['bot2'] = {
            'id': 'bot2',
            'name': 'Tanky',
            'class': 'Tank',
            'maxHp': 160,
            'hp': 160,
            'range': 1,
            'damage': 15,
            'maxAp': 2,
        }
        result = run_match(payload)
        events = [
            evt
            for rnd in result['log']['rounds']
            for turn in rnd['turns']
            for evt in turn['events']
        ]
        self.assertTrue(any(e.get('type') == 'SKILL_USED' and e.get('skill') == 'shield' for e in events))
        self.assertTrue(any(e.get('type') == 'SKILL_USED' and e.get('skill') == 'charge' for e in events))

    def test_class_skill_snipe_and_class_restriction(self):
        from judge import run_match

        code_sniper = """
def on_tick(game):
    enemy = game.nearest_enemy()
    if game.distance_to(enemy) <= game.self.range + 2 and game.self.ap >= 3:
        game.snipe(enemy)
    else:
        game.move('RIGHT')
"""
        code_warrior_illegal = """
def on_tick(game):
    game.shield()
"""
        payload = self._base_payload(code_sniper, code_warrior_illegal, max_rounds=4)
        payload['suddenDeath'] = False
        payload['bot1'] = {
            'id': 'bot1',
            'name': 'Hawk',
            'class': 'Sniper',
            'maxHp': 70,
            'hp': 70,
            'range': 4,
            'damage': 35,
            'maxAp': 3,
        }
        result = run_match(payload)
        self.assertEqual(result['finishReason'], 'ELIMINATION')
        self.assertEqual(result['winner']['id'], 'bot1')
        bot2_turns = [
            t
            for rnd in result['log']['rounds']
            for t in rnd['turns']
            if t['botId'] == 'bot2'
        ]
        self.assertGreater(len(bot2_turns), 0)
        self.assertFalse(bot2_turns[0]['result']['success'])
        self.assertEqual(bot2_turns[0]['result']['reason'], 'SKILL_NOT_ALLOWED_FOR_CLASS')


if __name__ == '__main__':
    unittest.main()
