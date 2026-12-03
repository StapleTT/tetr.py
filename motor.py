"""Human motor timing, legal input errors, and correction from the actual pose."""

from dataclasses import dataclass

from engine import SPAWN, cells, fits, landing, lock, move, placements, spin, swap
from strategy import analyze, options


@dataclass
class MotorPlan:
    keys: list
    delays: list
    latency: int
    error: str
    correction: str


def expand(route):
    keys = []
    for key in route:
        if key.startswith("down*"):
            keys.extend(["down"] * int(key.split("*")[1]))
        else:
            keys.append(key)
    return keys


def severity(result, intended):
    if result.dead:
        return "critical"
    if result.state.board == intended.state.board and result.spin == intended.spin:
        return "minor"
    if analyze(result.state.board)[1] > analyze(intended.state.board)[1]:
        return "major"
    return "moderate"


def trial_lock(state, keys, rules):
    pose = SPAWN
    for key in keys:
        if key == "drop":
            return lock(state, landing(state.board, state.piece, pose), rules)
        if key == "hold":
            state, pose = swap(state), SPAWN
        else:
            pose = move(state.board, state.piece, pose, key, rules) or pose


def execute_plan(state, choice, complexity, rules, p, mind, count, rng):
    keys = expand(choice.path)
    error = correction = ""
    pressure = (
        len(state.garbage) / 6
        + (mind.mode == "Emergency survival")
        + (1 - mind.confidence)
    )
    chance = (
        p["error"]
        * (1 - p["accuracy"])
        * (1 + pressure * p["pressure"] + 0.22 * complexity)
    )
    if rng.random() < chance:
        idx = rng.randrange(len(keys))
        current, pose = state, SPAWN
        for key in keys[:idx]:
            if key == "hold":
                current, pose = swap(current), SPAWN
            else:
                pose = move(current.board, current.piece, pose, key, rules) or pose
        mistake = rng.choice(["left", "right", "cw", "ccw", "hold", "drop"])
        changed = swap(current) if mistake == "hold" else current
        if mistake == "drop":
            keys = keys[:idx] + ["drop"]
            error = "early drop"
        elif changed is not None:
            after = (
                SPAWN
                if mistake == "hold"
                else move(current.board, current.piece, pose, mistake, rules)
            )
            if after is not None and fits(changed.board, changed.piece, after):
                error = "unintended " + mistake
                keys = keys[:idx] + [mistake]
                routes = placements(changed, rules, after)
                route = None
                if changed.piece == choice.kind and rng.random() < p["recovery"]:
                    target = set(cells(choice.kind, choice.pose))
                    for end, candidate in routes:
                        if (
                            set(cells(choice.kind, end)) == target
                            and spin(changed.board, choice.kind, end)
                            == choice.result.spin
                        ):
                            route = expand(candidate)
                            correction = "restored route"
                            break
                if route is None:
                    choices = options(changed, rules, p, mind, count, rng, False, after)
                    safe = max(choices, key=lambda c: c.value, default=None)
                    route = (
                        expand(safe.path)
                        if safe and rng.random() < p["recovery"]
                        else ["drop"]
                    )
                    correction = "reevaluated position"
                keys += route
    if error:
        outcome = trial_lock(state, keys, rules)
        rate = p[severity(outcome, choice.result) + "_rate"]
        if rate < 1 and rng.random() >= rate:
            keys, error, correction = expand(choice.path), "", ""
    mind.tempo = 0.78 * mind.tempo + rng.uniform(-0.45, 0.45)
    fatigue = min(0.12, count / 1500)
    speed = (
        p["burst_pps"]
        if mind.mode == "Maximum pressure" or mind.tempo > 0.34
        else p["pps"]
    )
    duration = 1000 / speed * (1 + fatigue - mind.tempo * p["variation"])
    if mind.mode == "Emergency survival":
        duration *= 0.90
    latency = round(
        p["latency"]
        * (
            0.55
            + 0.42 * complexity
            + 0.3 * bool(error)
            + 0.28 * (mind.mode == "Recovery")
        )
    )
    # DAS charges after the first lateral tap. Following repeats use ARR.
    weights = [
        1.35 if key in ("hold", "drop") else 0.6 if key == "down" else 1 for key in keys
    ]
    unit = max(0, duration - latency) / sum(weights)
    delays = []
    for i, (key, w) in enumerate(zip(keys, weights)):
        delay = max(18, unit * w * (1 + rng.uniform(-0.12, 0.12) * p["variation"]))
        if i and key in ("left", "right") and keys[i - 1] == key:
            delay = rules.arr_ms if i >= 2 and keys[i - 2] == key else rules.das_ms
        delays.append(round(delay))
    return MotorPlan(keys, delays, latency, error, correction)
