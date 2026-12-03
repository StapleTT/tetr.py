"""Local custom-room mechanics. Coordinates increase rightward and upward."""

from collections import deque
from dataclasses import dataclass, replace
from random import Random

WIDTH, HEIGHT, FULL = 10, 24, 1023
EMPTY = (0,) * HEIGHT
BASE = {
    "T": ((-1, 0), (0, 0), (1, 0), (0, 1)),
    "J": ((-1, 1), (-1, 0), (0, 0), (1, 0)),
    "L": ((1, 1), (-1, 0), (0, 0), (1, 0)),
    "S": ((0, 1), (1, 1), (-1, 0), (0, 0)),
    "Z": ((-1, 1), (0, 1), (0, 0), (1, 0)),
    "I": ((-1, 0), (0, 0), (1, 0), (2, 0)),
    "O": ((0, 0), (1, 0), (0, 1), (1, 1)),
}
SHAPES = {}
for kind, cells in BASE.items():
    for rot in range(4):
        SHAPES[kind, rot] = cells
        if kind == "I":
            cells = tuple((y + 1, -x) for x, y in cells)
        elif kind != "O":
            cells = tuple((y, -x) for x, y in cells)

# SRS tests for transitions into R/L; reverse transitions negate each offset.
JLSTZ = {
    (0, 1): [(-1, 0), (-1, 1), (0, -2), (-1, -2)],
    (2, 1): [(-1, 0), (-1, 1), (0, -2), (-1, -2)],
    (0, 3): [(1, 0), (1, 1), (0, -2), (1, -2)],
    (2, 3): [(1, 0), (1, 1), (0, -2), (1, -2)],
}
I_KICKS = {
    (0, 1): [(-2, 0), (1, 0), (-2, -1), (1, 2)],
    (1, 2): [(-1, 0), (2, 0), (-1, 2), (2, -1)],
    (2, 3): [(2, 0), (-1, 0), (2, 1), (-1, -2)],
    (3, 0): [(1, 0), (-2, 0), (1, -2), (-2, 1)],
}
for table in (JLSTZ, I_KICKS):
    table.update(
        {(b, a): [(-x, -y) for x, y in offsets] for (a, b), offsets in table.items()}
    )


@dataclass(frozen=True)
class Rules:
    half_turn: bool = False  # Optional local 180 uses the basic rotation only.
    b2b_bonus: int = 1
    combo: tuple = (0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4, 5)
    perfect_clear: int = 10
    garbage_cap: int = 8
    das_ms: int = 90
    arr_ms: int = 20


@dataclass(frozen=True)
class State:
    board: tuple = EMPTY
    piece: str = "T"
    queue: str = ""
    hold: str = ""
    held: bool = False
    b2b: int = 0
    combo: int = -1
    # (locks until ready, hole column), oldest first
    garbage: tuple = ()


SPAWN = (4, 20, 0, 0)  # pivot x, y, orientation, last rotation test (0 for translation)


def bag(rng: Random):
    pieces = list(BASE)
    rng.shuffle(pieces)
    return "".join(pieces)


def cells(kind, pose):
    x, y, r, _ = pose
    return [(x + dx, y + dy) for dx, dy in SHAPES[kind, r]]


def fits(board, kind, pose):
    x, y, r, _ = pose
    for dx, dy in SHAPES[kind, r]:
        a, b = x + dx, y + dy
        if a < 0 or a >= WIDTH or b < 0 or b >= HEIGHT or board[b] & (1 << a):
            return False
    return True


def landing(board, kind, pose):
    x, y, r, k = pose
    while fits(board, kind, (x, y - 1, r, 0)):
        y -= 1
    return (x, y, r, k if y == pose[1] else 0)


def move(board, kind, pose, key, rules):
    x, y, r, _ = pose
    if key == "sonic":
        target = landing(board, kind, pose)
        return target if target != pose else None
    if key in ("left", "right", "down"):
        target = (x + (key == "right") - (key == "left"), y - (key == "down"), r, 0)
        return target if fits(board, kind, target) else None
    if (
        key not in ("cw", "ccw", "180")
        or (key == "180" and not rules.half_turn)
        or kind == "O"
    ):
        return None
    new = (r + {"cw": 1, "ccw": -1, "180": 2}[key]) % 4
    table = I_KICKS if kind == "I" else JLSTZ
    for i, (dx, dy) in enumerate([(0, 0)] + table.get((r, new), []), 1):
        target = (x + dx, y + dy, new, (5 if i == 5 else 1) if kind == "T" else 0)
        if fits(board, kind, target):
            return target
    return None


def swap(state):
    if state.held or not (state.hold or state.queue):
        return None
    return replace(
        state,
        piece=state.hold or state.queue[0],
        hold=state.piece,
        held=True,
        queue=state.queue if state.hold else state.queue[1:],
    )


def spin(board, kind, pose):
    x, y, r, k = pose
    if kind != "T" or not k:
        return ""

    def filled(a, b):
        return a < 0 or a >= WIDTH or b < 0 or b >= HEIGHT or bool(board[b] & (1 << a))

    corners = [
        filled(x - 1, y + 1),
        filled(x + 1, y + 1),
        filled(x + 1, y - 1),
        filled(x - 1, y - 1),
    ]
    if sum(corners) < 3:
        return ""
    return "full" if (corners[r] and corners[(r + 1) % 4]) or k == 5 else "mini"


@dataclass
class Result:
    state: State
    lines: int
    spin: str
    attack: int
    canceled: int
    dead: bool


def lock(state, pose, rules):
    board = list(state.board)
    for x, y in cells(state.piece, pose):
        board[y] |= 1 << x
    cleared = board.count(FULL)
    board = [row for row in board if row != FULL] + [0] * cleared
    twist = spin(state.board, state.piece, pose)
    combo = state.combo + 1 if cleared else -1
    difficult = cleared and (twist or cleared == 4)
    chain = state.b2b + 1 if difficult else (0 if cleared else state.b2b)
    attack = ([0, 2, 4, 6] if twist == "full" else [0, 0, 1, 2, 4])[cleared]
    if cleared:
        attack += rules.combo[min(combo, len(rules.combo) - 1)]
        attack += rules.b2b_bonus if difficult and state.b2b else 0
        if not any(board):
            attack += rules.perfect_clear
    canceled = min(attack, len(state.garbage))
    pending = [(max(0, d - 1), h) for d, h in state.garbage[canceled:]]
    dead = False
    if not cleared:
        for _ in range(min(len(pending), rules.garbage_cap)):
            if pending[0][0]:
                break
            _, hole = pending.pop(0)
            dead |= bool(board.pop())
            board.insert(0, FULL ^ (1 << hole))
    next_state = State(
        tuple(board),
        state.queue[:1],
        state.queue[1:],
        state.hold,
        False,
        chain,
        combo,
        tuple(pending),
    )
    dead |= bool(next_state.piece and not fits(board, next_state.piece, SPAWN))
    return Result(next_state, cleared, twist, attack, canceled, dead)


def placements(state, rules, start=SPAWN, exhaustive=True):
    """Shortest legal routes. In empty air all lateral/rotation inputs commute with descent."""
    board, kind = state.board, state.piece
    if not fits(board, kind, start):
        return
    ceiling = max((i for i, row in enumerate(board) if row), default=-1) + 4
    parents = {start: None}
    todo = deque([start])
    seen = set()
    while todo:
        pose = todo.popleft()
        end = landing(board, kind, pose)
        identity = (tuple(sorted(cells(kind, end))), spin(board, kind, end))
        if identity not in seen:
            seen.add(identity)
            path = ["drop"]
            prev = pose
            while parents[prev]:
                prev, key = parents[prev]
                path.append(key)
            yield end, tuple(reversed(path))
        keys = ["left", "right"]
        if kind != "O":
            keys.extend(("cw", "ccw"))
            if rules.half_turn:
                keys.append("180")
        if exhaustive and pose[1] > 0:
            if pose[1] <= ceiling:
                keys.append("down")
            else:
                # Jump across empty air using explicit down inputs during playback.
                steps = pose[1] - max(ceiling, 0)
                entry = (pose[0], pose[1] - steps, pose[2], 0)
                if entry not in parents:
                    parents[entry] = (pose, "down*" + str(steps))
                    todo.append(entry)
            keys.append("sonic")
        for key in keys:
            target = move(board, kind, pose, key, rules)
            if target is not None and target not in parents:
                parents[target] = (pose, key)
                todo.append(target)
