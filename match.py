"""Seeded local match and input API used by Firefox and headless simulations."""

import json
from dataclasses import asdict, replace
from pathlib import Path
from random import Random
from statistics import mean

from engine import (
    SPAWN,
    WIDTH,
    Rules,
    State,
    bag,
    cells,
    fits,
    landing,
    lock,
    move,
    swap,
)
from motor import execute_plan, severity
from strategy import Mind, analyze, decide

PROFILES = json.loads(
    Path(__file__).with_name("profiles.json").read_text(encoding="utf-8-sig")
)


class Match:
    def __init__(
        self,
        seed=1,
        profile="expert",
        settings=None,
        rules=None,
        limit=100,
        opening="Auto",
        pressure=True,
    ):
        self.seed, self.profile, self.limit, self.pressure = (
            seed,
            profile,
            limit,
            pressure,
        )
        self.p = dict(PROFILES[profile], **(settings or {}))
        self.rules = rules or Rules()
        self.bags, self.weather, self.player = [Random(seed * 7 + i) for i in range(3)]
        self.mind = Mind(well=self.player.choice([0, 9, 9, 9]))
        self.mind.opener = (
            self.player.choices(
                ["T-Spin Double", "Quad well", "Flexible"],
                weights=[self.p["spin"], self.p["quad"] * 0.55, 0.15],
            )[0]
            if opening == "Auto"
            else opening
        )
        self.opening = self.mind.opener
        queue = bag(self.bags) + bag(self.bags)
        self.state = State(piece=queue[0], queue=queue[1:])
        self.pose = SPAWN
        self.history = []
        self.elapsed = self.sent = self.generated = self.lines = 0
        self.dead = False
        self.pending_manual = []
        self.next_wave = self.weather.randint(9, 16)

    def observe_opponent(self, height=None, recent_attack=0):
        """Supply only public observations from a consenting local opponent."""
        if height is not None and (type(height) != int or not 0 <= height <= 24):
            raise ValueError("Invalid visible opponent height")
        if type(recent_attack) != int or recent_attack < 0:
            raise ValueError("Invalid observed attack")
        self.mind.opponent_height, self.mind.opponent_attack = height, recent_attack

    def receive_garbage(self, lines, hole, locks=2):
        if (
            type(lines) != int
            or lines < 0
            or type(hole) != int
            or not 0 <= hole < WIDTH
            or type(locks) != int
            or locks < 0
        ):
            raise ValueError("Invalid garbage packet")
        self.state = replace(
            self.state, garbage=self.state.garbage + ((locks, hole),) * lines
        )

    @property
    def done(self):
        return self.dead or len(self.history) >= self.limit

    def snapshot(self):
        s = self.state
        return dict(
            board=s.board,
            active=cells(s.piece, self.pose),
            piece=s.piece,
            hold=s.hold,
            queue=s.queue[:5],
            garbage=len(s.garbage),
            due=s.garbage[0][0] if s.garbage else 0,
            mode=self.mind.mode,
            b2b=s.b2b,
            combo=max(0, s.combo),
            pieces=len(self.history),
            lines=self.lines,
            pps=round(1000 * len(self.history) / max(1, self.elapsed), 2),
            apm=round(60000 * self.sent / max(1, self.elapsed), 1),
            done=self.done,
            dead=self.dead,
            opening=self.mind.opener,
            limit=self.limit,
            opponent_height=self.mind.opponent_height,
        )

    def input(self, key):
        """Apply one input. A drop commits exactly once, then deals the next piece."""
        if self.done:
            raise ValueError("Match has finished")
        if key == "hold":
            state = swap(self.state)
            if state:
                self.state, self.pose = state, SPAWN
                self.dead = not fits(state.board, state.piece, SPAWN)
        elif key == "drop":
            self.pose = landing(self.state.board, self.state.piece, self.pose)
            result = lock(self.state, self.pose, self.rules)
            self.state, self.pose = result.state, SPAWN
            self.dead = result.dead
            self.sent += result.attack - result.canceled
            self.generated += result.attack
            self.lines += result.lines
            if len(self.state.queue) < 6:
                self.state = replace(
                    self.state, queue=self.state.queue + bag(self.bags)
                )
            count = len(self.history) + 1
            if self.pressure and count == self.next_wave:
                hole = self.weather.randrange(WIDTH)
                self.receive_garbage(self.weather.randint(2, 5), hole)
                self.next_wave += self.weather.randint(8, 16)
            return result
        else:
            target = move(
                self.state.board, self.state.piece, self.pose, key, self.rules
            )
            if target:
                self.pose = target

    def turn(self, manual=None, delay=0):
        start = self.snapshot()
        before = self.state
        if manual is None:
            if self.pending_manual:
                raise ValueError("Finish the manual piece before resuming autoplay")
            visible = replace(before, queue=before.queue[:5])
            choice, alternatives, complexity = decide(
                visible, self.rules, self.p, self.mind, len(self.history), self.player
            )
            motor = execute_plan(
                visible,
                choice,
                complexity,
                self.rules,
                self.p,
                self.mind,
                len(self.history),
                self.player,
            )
            planned = choice.summary()
            keys, delays = motor.keys, motor.delays
            latency, error, correction = motor.latency, motor.error, motor.correction
        else:
            keys, delays = [manual], [delay]
            latency, complexity, error, correction = 0, 0, "", ""
            planned, alternatives = None, []
        self.elapsed += latency
        frames = []
        result = None
        mode = self.mind.mode
        for key, ms in zip(keys, delays):
            self.elapsed += ms
            result = self.input(key)
            frames.append(
                dict(
                    key=key,
                    ms=ms,
                    piece=self.state.piece,
                    active=cells(self.state.piece, self.pose),
                    hold=self.state.hold,
                    queue=self.state.queue[:5],
                )
            )
            if self.dead:
                break
        if manual:
            self.pending_manual += frames
        event = dict(
            start=start,
            planned=planned,
            alternatives=alternatives,
            planned_inputs=planned["path"] if planned else [],
            frames=frames,
            latency=latency,
            mode=mode,
            complexity=round(complexity, 3),
            error=error,
            correction=correction,
            severity="",
            attack=0,
            canceled=0,
            spin="",
            lines=0,
        )
        if result or self.dead:
            self.mind.recovery_left = max(0, self.mind.recovery_left - 1)
            if result:
                event.update(
                    attack=result.attack,
                    canceled=result.canceled,
                    spin=result.spin,
                    lines=result.lines,
                )
            event["mistake_type"] = "motor" if error else ""
            if planned and result and not error and not result.attack:
                safer = any(
                    a["holes"] + 2 <= planned["holes"] for a in alternatives[1:]
                )
                if safer and planned["holes"] > analyze(before.board)[1]:
                    event.update(
                        mistake_type="strategic",
                        error="buried cells pursuing a setup",
                        severity="moderate",
                        correction="reassess stack on next piece",
                    )
                    self.mind.recovery_left = max(2, round(6 - 4 * self.p["recovery"]))
            if error:
                mismatch = (
                    not result
                    or result.state.board != choice.result.state.board
                    or result.spin != choice.result.spin
                )
                event["severity"] = (
                    severity(result, choice.result) if result else "critical"
                )
                if mismatch:
                    self.mind.recovery_left = max(2, round(6 - 4 * self.p["recovery"]))
                self.mind.confidence = max(0.25, self.mind.confidence - 0.18)
            elif not event["error"]:
                self.mind.confidence = min(1, self.mind.confidence + 0.035)
            recorded = dict(event)
            if manual:
                recorded.update(
                    frames=self.pending_manual,
                    start=getattr(self, "manual_start", None) or start,
                )
                self.pending_manual = []
                self.manual_start = None
            self.history.append(recorded)
            recorded["end"] = self.snapshot()
        elif manual and len(self.pending_manual) == 1:
            self.manual_start = start
        event["end"] = self.snapshot()
        return event

    def report(self):
        h = self.history
        n = max(1, len(h))
        times = [e["latency"] + sum(f["ms"] for f in e["frames"]) for e in h]
        errors = [e for e in h if e["error"]]
        pressure = [e for e in h if e["start"]["garbage"]]
        recoveries = [
            i for i, e in enumerate(h) if e["severity"] in ("major", "moderate")
        ]
        return dict(
            self.snapshot(),
            attack=self.generated,
            efficiency=self.generated / max(1, self.lines),
            spins=sum(bool(e["spin"] and e["lines"]) for e in h),
            quads=sum(e["lines"] == 4 for e in h),
            b2b_chains=[
                e["end"]["b2b"]
                for i, e in enumerate(h)
                if e["end"]["b2b"] and (i == len(h) - 1 or not h[i + 1]["end"]["b2b"])
            ],
            spin_frequency=sum(bool(e["spin"] and e["lines"]) for e in h) / n,
            quad_frequency=sum(e["lines"] == 4 for e in h) / n,
            misdrop_rate=sum(
                e.get("mistake_type") == "motor" and e["severity"] != "minor" for e in h
            )
            / n,
            errors=len(errors),
            top_out=int(self.dead),
            placement_ms=times,
            mean_complexity=mean(e["complexity"] for e in h) if h else 0,
            pressure_pieces=len(pressure),
            pressure_attack=sum(e["attack"] for e in pressure),
            recovery_rate=sum(
                any(
                    k["mode"] == "Controlled offense" or k["mode"] == "Maximum pressure"
                    for k in h[i + 1 : i + 9]
                )
                for i in recoveries
            )
            / max(1, len(recoveries)),
        )

    def replay(self):
        return dict(
            version=1,
            seed=self.seed,
            profile=self.profile,
            settings=self.p,
            rules=asdict(self.rules),
            opening=self.opening,
            pressure=self.pressure,
            limit=self.limit,
            stats=self.report(),
            turns=self.history,
        )
