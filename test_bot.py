import unittest
from dataclasses import replace
from random import Random

from engine import (
    BASE,
    EMPTY,
    FULL,
    HEIGHT,
    SPAWN,
    WIDTH,
    Rules,
    State,
    cells,
    fits,
    landing,
    lock,
    move,
    placements,
    spin,
    swap,
)
from match import PROFILES, Match
from motor import execute_plan, expand
from openings import DOUBLE
from strategy import Mind, decide

RULES = Rules()


def board_from(points):
    return tuple(
        sum(1 << x for x in range(WIDTH) if (x, y) in points) for y in range(HEIGHT)
    )


def run_route(state, route):
    pose = SPAWN
    for key in expand(route):
        if key == "hold":
            state = swap(state)
            pose = SPAWN
        elif key == "drop":
            return state, landing(state.board, state.piece, pose)
        else:
            pose = move(state.board, state.piece, pose, key, RULES)
            assert pose is not None, key


class Mechanics(unittest.TestCase):
    def test_bag_and_hold(self):
        m = Match(2)
        self.assertEqual(set(m.state.piece + m.state.queue[:6]), set(BASE))
        original = m.state
        m.input("hold")
        self.assertEqual(
            (m.state.hold, m.state.piece), (original.piece, original.queue[0])
        )
        self.assertIsNone(swap(m.state))
        m.input("drop")
        nxt = m.state.queue
        m.input("hold")
        self.assertEqual(m.state.piece, original.piece)
        self.assertEqual(m.state.queue, nxt)

    def test_reachable_routes_and_wall_kick(self):
        b = board_from({(0, 0), (1, 0), (1, 1), (5, 0), (5, 1), (5, 2)})
        for k in BASE:
            s = State(b, k, "TZJ")
            for end, path in placements(s, RULES):
                self.assertEqual(run_route(s, path)[1], end)
                self.assertFalse(fits(b, k, (end[0], end[1] - 1, end[2], 0)))
        self.assertIsNone(move(EMPTY, "T", (0, 2, 1, 0), "left", RULES))
        self.assertEqual(move(EMPTY, "T", (0, 2, 1, 0), "ccw", RULES)[:3], (1, 2, 0))
        self.assertIsNone(move(EMPTY, "I", SPAWN, "180", RULES))
        self.assertEqual(move(EMPTY, "I", SPAWN, "180", Rules(half_turn=True))[2], 2)

    def test_reference_reachability(self):
        b = board_from(
            {(i, 0) for i in range(10) if i != 3} | {(2, 1), (2, 2), (4, 2), (8, 3)}
        )
        for k in BASE:

            def ident(p):
                return tuple(sorted(cells(k, p))), spin(b, k, p)

            expected = set()
            seen = {SPAWN}
            todo = [SPAWN]
            while todo:
                p = todo.pop()
                expected.add(ident(landing(b, k, p)))
                for key in ("down", "left", "right", "cw", "ccw"):
                    q = move(b, k, p, key, RULES)
                    if q and q not in seen:
                        seen.add(q)
                        todo.append(q)
            self.assertEqual(
                expected, {ident(end) for end, _ in placements(State(b, k), RULES)}
            )

    def test_spin_and_attack(self):
        slot = board_from(set().union(*(s for k, s in DOUBLE.items() if k != "T")))
        s = State(slot, "T", "JSLIO")
        choice, _, _ = decide(s, RULES, PROFILES["expert"], Mind(), 8, Random(1))
        actual, pose = run_route(s, choice.path)
        result = lock(actual, pose, RULES)
        self.assertEqual((result.spin, result.lines, result.attack), ("full", 2, 4))
        self.assertEqual(spin(slot, "T", (*pose[:3], 0)), "")
        corners = board_from({(3, 1), (5, 1), (3, 3)})
        self.assertEqual(spin(corners, "T", (4, 2, 0, 1)), "mini")
        self.assertEqual(spin(corners, "T", (4, 2, 0, 5)), "full")
        for n in (1, 2, 3):
            points = {(x, y) for y in (0, 1, 2) for x in range(10)}
            points -= set(cells("T", (4, 1, 1, 1)))
            # For facing right, both front corners occupied. Leave other lines incomplete.
            for y in range(n, 3):
                points.discard((0, y))
            r = lock(
                State(board_from(points | {(9, 3)}), "T", "J"), (4, 1, 1, 1), RULES
            )
            self.assertEqual((r.spin, r.lines, r.attack), ("full", n, 2 * n))

    def test_quad_b2b_combo_garbage(self):
        b = (FULL ^ 1,) * 4 + (2,) + (0,) * (HEIGHT - 5)
        s = State(b, "I", "T", b2b=1, combo=1, garbage=((0, 4),) * 8)
        r = lock(s, (-1, 2, 1, 0), RULES)
        self.assertEqual(
            (r.lines, r.attack, r.canceled, r.state.b2b, r.state.combo), (4, 6, 6, 2, 2)
        )
        r = lock(replace(r.state, queue="J"), landing(r.state.board, "T", SPAWN), RULES)
        self.assertEqual(r.state.board[:2], (FULL ^ 16,) * 2)
        self.assertEqual((r.state.b2b, r.state.combo, len(r.state.garbage)), (2, -1, 0))


class Behavior(unittest.TestCase):
    def test_modes_hysteresis(self):
        mind = Mind()
        s = State()
        self.assertEqual(
            mind.attend(replace(s, garbage=((2, 4),) * 5)), "Counterattack"
        )
        self.assertEqual(mind.attend(s), "Counterattack")
        self.assertEqual(mind.attend(s), "Controlled offense")
        self.assertEqual(
            mind.attend(replace(s, board=(1,) * 18 + (0,) * 6)), "Emergency survival"
        )
        mind.recovery_left = 2
        self.assertEqual(mind.attend(s), "Recovery")
        mind.recovery_left = 0
        for _ in range(2):
            mind.attend(replace(s, b2b=2))
        self.assertEqual(mind.mode, "Maximum pressure")

    def test_timing_and_error_correction(self):
        m = Match(3)
        c, _, _ = decide(m.state, RULES, m.p, m.mind, 0, Random(3))
        quiet = dict(m.p, error=0)
        a, b = [
            execute_plan(m.state, c, k, RULES, quiet, Mind(), 0, Random(0))
            for k in (0, 4)
        ]
        self.assertGreater(b.latency, a.latency)
        self.assertGreater(min(a.delays), 0)
        found = set()
        for seed in range(35):
            p = execute_plan(
                m.state,
                c,
                2,
                RULES,
                dict(m.p, error=1, accuracy=0),
                Mind(),
                0,
                Random(seed),
            )
            actual, end = run_route(m.state, p.keys)
            self.assertTrue(fits(actual.board, actual.piece, end))
            if p.correction == "restored route":
                self.assertEqual(
                    set(cells(actual.piece, end)), set(cells(c.kind, c.pose))
                )
            found.add(p.correction)
        self.assertIn("restored route", found)
        self.assertIn("reevaluated position", found)

    def test_opening_and_recovery(self):
        m = Match(2, opening="T-Spin Double", limit=7)
        while not m.done:
            m.turn()
        self.assertEqual((m.history[-1]["spin"], m.history[-1]["lines"]), ("full", 2))
        m = Match(3, opening="T-Spin Double", limit=7)
        while not m.done:
            m.turn()
        self.assertEqual(m.mind.opener, "Flexible")
        m = Match(13, settings=dict(accuracy=0, error=1, major_rate=1, moderate_rate=1))
        for _ in range(30):
            event = m.turn()
            if event["severity"] in ("moderate", "major"):
                break
        self.assertIn(event["severity"], ("moderate", "major"))
        m.p["error"] = 0
        self.assertEqual(m.turn()["mode"], "Recovery")
        for _ in range(6):
            m.turn()
        self.assertNotEqual(m.mind.mode, "Recovery")

    def test_public_observations_and_packet_timing(self):
        m = Match()
        m.observe_opponent(17, 3)
        for _ in range(2):
            m.mind.attend(m.state)
        self.assertEqual(m.mind.mode, "Maximum pressure")
        m.receive_garbage(3, 2, 2)
        m.turn("drop")
        self.assertEqual(len(m.state.garbage), 3)
        m.turn("drop")
        self.assertFalse(m.state.garbage)
        self.assertEqual(m.state.board[0], FULL ^ 4)
        with self.assertRaises(ValueError):
            m.receive_garbage(1, 10)

    def test_seeded_matches_and_manual(self):
        for profile in PROFILES:
            a, b = (Match(21, profile, limit=7) for _ in range(2))
            while not a.done:
                a.turn()
                b.turn()
            self.assertEqual(a.replay(), b.replay())
        m = Match()
        m.turn("left", 55)
        m.turn("drop", 90)
        m.turn("drop", 80)
        self.assertEqual([e["start"]["pieces"] for e in m.history], [0, 1])
        self.assertEqual(m.history[0]["frames"][0]["key"], "left")
        self.assertEqual(m.elapsed, 225)


if __name__ == "__main__":
    unittest.main()
