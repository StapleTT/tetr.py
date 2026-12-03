"""Attention, adaptive mode selection and preview-limited beam search."""

from dataclasses import dataclass
from functools import lru_cache
from math import exp

from engine import FULL, HEIGHT, SPAWN, WIDTH, cells, lock, placements, swap
from openings import matches


@lru_cache(maxsize=16384)
def analyze(board):
    heights = [0] * WIDTH
    holes = cover = slots = 0
    above = 0
    for y in range(HEIGHT - 1, -1, -1):
        row = board[y]
        if not (row or above):
            continue
        new = row & ~above
        while new:
            bit = new & -new
            heights[bit.bit_length() - 1] = y + 1
            new ^= bit
        holes += (above & ~row).bit_count()
        cover += (above & ~row & (FULL ^ (board[y - 1] if y else FULL))).bit_count()
        above |= row
        if 0 < y < HEIGHT - 1:
            # Empty three-wide shelf with supported corners and a single overhang.
            empty = FULL ^ row
            shelf = empty & (empty << 1) & (empty >> 1)
            support = (board[y - 1] << 1) & (board[y - 1] >> 1) & ~board[y - 1]
            lip = (board[y + 1] << 1) ^ (board[y + 1] >> 1)
            if row.bit_count() >= 5 and board[y - 1].bit_count() >= 7:
                slots += (shelf & support & lip & ~board[y + 1]).bit_count()
    return heights, holes, cover, slots


@dataclass
class Mind:
    mode: str = "Controlled offense"
    confidence: float = 0.8
    tempo: float = 0
    calm: int = 0
    recovery_left: int = 0
    opponent_height: int | None = None
    opponent_attack: int = 0
    well: int = 9
    opener: str = "Quad well"

    def attend(self, state):
        heights, holes, _, slots = analyze(state.board)
        high = max(heights)
        if high >= 16 or holes >= 12:
            mode = "Emergency survival"
        elif self.recovery_left:
            mode = "Recovery"
        elif len(state.garbage) >= 3 or (state.garbage and self.opponent_attack >= 4):
            mode = "Counterattack"
        elif high < 12 and (
            (self.opponent_height or 0) >= 15
            or slots
            or state.b2b
            or high >= 4
            and state.hold == "I"
        ):
            mode = "Maximum pressure"
        else:
            mode = "Controlled offense"
        if mode == self.mode:
            self.calm = 0
        elif (
            mode in ("Emergency survival", "Recovery", "Counterattack")
            or self.calm >= 1
        ):
            self.mode, self.calm = mode, 0
        else:
            self.calm += 1
        return self.mode


def assess(result, path, p, mind, count):
    state = result.state
    heights, holes, cover, slots = analyze(state.board)
    high = max(heights)
    defensive = mind.mode in ("Recovery", "Emergency survival", "Counterattack")
    offense = p["aggression"] * (
        1.25 if mind.mode == "Maximum pressure" else 0.60 if defensive else 1
    )
    # Score the best accessible well, retaining a mild familiar-side preference.
    well = min(range(WIDTH), key=lambda i: heights[i] + (0.45 if i != mind.well else 0))
    surface = heights[:well] + heights[well + 1 :]
    rough = sum(abs(a - b) for a, b in zip(surface, surface[1:]))
    depth = (
        min(
            heights[well - 1] if well else HEIGHT,
            heights[well + 1] if well < WIDTH - 1 else HEIGHT,
        )
        - heights[well]
    )
    quad_plan = p["quad"] * (1.45 if count < 8 and mind.opener == "Quad well" else 1)
    # An accessible overhang briefly counts as a hole. Credit the attack window
    # when a visible T can actually use it before the garbage deadline.
    t_ready = state.hold == "T" or "T" in state.piece + state.queue[:2]
    spin_setup = (
        min(2, slots) * p["spin"] * (12 if t_ready else 5) * (0.45 if defensive else 1)
    )
    structure = (
        min(4, depth) * quad_plan
        + 0.6 * (well == mind.well)
        + 1.2 * (state.hold == "I")
        + spin_setup
        - rough * 0.65
        - sum(heights) * 0.11
    )
    danger = (
        holes * (7 + 4 * defensive)
        + cover * 1.3
        + max(0, high - 8) * (0.9 + defensive)
        + max(0, high + len(state.garbage) - 14) ** 2 * (1.1 - 0.55 * p["risk"])
    )
    attack = result.attack * (2.4 + 2 * offense) + result.canceled * (1 + 2 * defensive)
    attack += (result.lines == 4) * 4 * quad_plan + bool(
        result.spin
    ) * result.lines * 3 * p["spin"]
    attack += min(state.b2b, 4) * p["b2b"] + max(0, state.combo) * 0.5
    if result.lines and not result.attack and not defensive:
        attack -= 2.4 * offense
    return structure - danger - 10000 * result.dead, attack


@dataclass
class Choice:
    pose: tuple
    path: tuple
    result: object
    score: float
    value: float
    reward: float
    kind: str

    def summary(self):
        return dict(
            piece=self.kind,
            cells=cells(self.kind, self.pose),
            score=round(self.score, 2),
            attack=self.result.attack,
            lines=self.result.lines,
            spin=self.result.spin,
            path=self.path,
            position=round(self.value, 2),
            offense=round(self.reward, 2),
            holes=analyze(self.result.state.board)[1],
        )


def options(state, rules, p, mind, count, rng, full=True, start=SPAWN):
    for source, prefix, pose in ((state, (), start), (swap(state), ("hold",), SPAWN)):
        if source is None or not source.piece:
            continue
        for end, route in placements(
            source,
            rules,
            pose,
            full or source.piece == "T" and analyze(source.board)[3] > 0,
        ):
            path = prefix + route
            result = lock(source, end, rules)
            value, reward = assess(result, path, p, mind, count)
            noise = (1 - p["consistency"]) * rng.uniform(-3, 3)
            score = value + reward + noise - 0.09 * len(path)
            yield Choice(end, path, result, score, value, reward, source.piece)


def decide(state, rules, p, mind, count, rng):
    mind.attend(state)
    roots = sorted(options(state, rules, p, mind, count, rng), key=lambda c: -c.score)
    if mind.opener == "T-Spin Double":
        book = [c for c in roots if matches(c)]
        if count < 7 and book and not state.garbage and mind.mode != "Recovery":
            roots = book
        else:
            mind.opener = "Flexible"
    if not roots:
        raise ValueError("No legal placement")
    width = max(1, round(p["width"] * (0.8 + 0.25 * mind.confidence)))
    beam = [(c, c, c.score) for c in roots[:width]]
    # Keep the best continuation for each attended root at every depth.
    for level in range(1, p["depth"]):
        extended = []
        for root, last, total in beam:
            if last.result.dead or not last.result.state.piece:
                extended.append((root, last, total))
                continue
            child = max(
                options(last.result.state, rules, p, mind, count + level, rng, False),
                key=lambda c: c.score,
                default=None,
            )
            if child:
                new_score = total + 0.72**level * (child.score - last.value)
                extended.append((root, child, new_score))
            else:
                extended.append((root, last, total - 10000))
        beam = extended
    for root, _, score in beam:
        root.score = score
    attended = sorted((b[0] for b in beam), key=lambda c: -c.score)
    best = attended[0]
    gap = best.score - attended[1].score if len(attended) > 1 else 6
    complexity = (
        exp(-gap / 3)
        + 0.1 * len(best.path)
        + bool(best.result.spin)
        + 0.3 * ("hold" in best.path)
    )
    return best, [c.summary() for c in attended[:4]], complexity
