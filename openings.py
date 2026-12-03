"""A one-bag T-Spin Double build. Each mask must match an actual reachable lock."""

from engine import cells

DOUBLE = {
    "I": {(0, 0), (1, 0), (2, 0), (3, 0)},
    "J": {(5, 0), (6, 0), (6, 1), (6, 2)},
    "L": {(7, 0), (8, 0), (9, 0), (9, 1)},
    "Z": {(0, 1), (0, 2), (1, 2), (1, 3)},
    "S": {(1, 1), (2, 1), (2, 2), (3, 2)},
    "O": {(7, 1), (7, 2), (8, 1), (8, 2)},
    "T": {(3, 1), (4, 1), (5, 1), (4, 0)},
}


def matches(choice):
    return set(cells(choice.kind, choice.pose)) == DOUBLE[choice.kind] and (
        choice.kind != "T" or choice.result.spin == "full" and choice.result.lines == 2
    )
