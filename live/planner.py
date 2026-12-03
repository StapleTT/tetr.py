"""Choose timed inputs for live board snapshots supplied by the room client."""
import json
import sys
from random import Random

from engine import Rules, State
from match import PROFILES
from motor import execute_plan
from strategy import Mind, decide


def serve():
    mind, rng, rules = Mind(), Random(), Rules()
    for line in sys.stdin:
        data = json.loads(line)
        count = data.pop("count")
        data["board"] = tuple(data["board"])
        state = State(**data)
        profile = PROFILES["expert"]
        choice, _, complexity = decide(state, rules, profile, mind, count, rng)
        plan = execute_plan(state, choice, complexity, rules, profile, mind, count, rng)
        print(json.dumps({"keys": plan.keys, "delays": plan.delays, "latency": plan.latency}), flush=True)


if __name__ == "__main__":
    serve()
