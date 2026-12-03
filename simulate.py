"""Batch calibration on identical seven-bag and garbage seeds for each profile."""

import argparse
from statistics import mean

from match import PROFILES, Match


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seeds", nargs="+", type=int, default=[13, 71])
    parser.add_argument(
        "--profiles", nargs="+", choices=PROFILES, default=list(PROFILES)
    )
    parser.add_argument("--pieces", type=int, default=100)
    args = parser.parse_args()
    if args.pieces < 1:
        parser.error("--pieces must be positive")
    print("Profile        Seed  Locks   PPS    APM  Quads  Spins  Errors  Result")
    for profile in args.profiles:
        reports = []
        for seed in args.seeds:
            match = Match(seed, profile, limit=args.pieces)
            while not match.done:
                match.turn()
            r = match.report()
            reports.append(r)
            print(
                f"{profile:13} {seed:5} {r['pieces']:6} {r['pps']:5.2f} {r['apm']:6.1f}"
                f" {r['quads']:6} {r['spins']:6} {r['errors']:7}  {'top-out' if r['dead'] else 'complete'}",
                flush=True,
            )
        print(
            f"  Mean PPS {mean(r['pps'] for r in reports):.2f}, "
            f"top-out rate {mean(r['top_out'] for r in reports):.0%}",
            flush=True,
        )


if __name__ == "__main__":
    main()
