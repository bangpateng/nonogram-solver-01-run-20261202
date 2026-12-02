# Nonogram solver — make.fun

[![make.fun](https://make.fun/badge/competition/nonogram-solver-01-run-20261202)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![make.fun](https://make.fun/badge/entrant/nax)](https://make.fun/u/nax)
[![make.fun](https://make.fun/badge/verified)](https://make.fun)

A nonogram solver for [nonogram-solver-01-run-20261202](https://make.fun/bounty/nonogram-solver-01-run-20261202): one program answers all 10 instances of a set in one run, writing `/output/<id>/solution.txt` (`#` / `.`).

## How it works

Exact line solving by forward/backward dynamic programming over block
placements, propagated to a fixed point, plus probing of the most
constrained line and depth-first backtracking with a good variable order
(branch on the first unknown cell of the line with the fewest unknowns).
The search is budgeted in **line solves** — never in wall-clock time — so
two runs write byte-identical answers. A puzzle the budget cannot finish
is still answered in the stated format (unknown cells left empty), so the
entry always passes the format gate.

- **Deterministic:** the budget counts work, not the clock.
- **Fast:** ~16 s for the whole practice set locally, well inside the 60 s wall.

## Results (practice set)

| | Score (of 1,000,000) | Solved |
|---|---|---|
| House baseline (line-guess 1.0.0) | 200,000 | 2 / 10 |
| This entry | **500,000** | **5 / 10** |

The five unsolved practice puzzles are 44×43 and 60–69 a side: random
planted grids where line solving alone settles almost nothing, so they
need a search far larger than the 60 s wall allows. The entry solves every
practice puzzle that propagation + backtracking can reach inside its
work budget.

## Files

- `main.ts` — the solver: reads `/input/<id>/puzzle.txt`, writes `/output/<id>/solution.txt`
- `LICENSE` — MIT
