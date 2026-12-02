// Nonogram solver for make.fun nonogram-solver-01-run-20261202.
//
// One program answers all 10 instances of a set in one run: it reads
// /input/<id>/puzzle.txt and writes /output/<id>/solution.txt ('#' / '.').
//
// Method: exact line solving by forward/backward dynamic programming over
// block placements, propagated to a fixed point, plus probing of the most
// constrained line and depth-first backtracking. The search is budgeted in
// line solves — never in wall-clock time — so two runs of the program
// write byte-identical answers. A puzzle the budget cannot finish is still
// answered in the stated format (unknown cells left empty).
//
// Node 22, no dependencies, no network, no clock reads.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Work budget per puzzle, counted in line solves. A line solve here is
// ~10 microseconds, so this caps a hard puzzle at a few seconds and keeps
// the whole set far inside the 60 s wall.
const LINE_SOLVE_BUDGET = 60000;
// Probing only runs on a line with at most this many unknown cells: each
// probed cell costs two trial propagations, so the line must be short on
// unknowns for probing to pay for itself.
const PROBE_MAX_UNKNOWN = 16;

/** A puzzle: { width, height, rows, cols } — rows/cols are clue arrays. */
function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

// ---- exact line solving -------------------------------------------------
// Scratch buffers reused across calls (single-threaded), grown as needed.
let scFwd = new Uint8Array(0);
let scBwd = new Uint8Array(0);
let scCover = new Int32Array(0);
let scCanEmpty = new Uint8Array(0);
let scPrefE = new Int32Array(0);
let scPrefF = new Int32Array(0);

function grow(buf, need) {
  return buf.length >= need ? buf : buf.constructor === Uint8Array ? new Uint8Array(need) : new Int32Array(need);
}

/**
 * Solve one line exactly: `cells` (UNKNOWN/FILLED/EMPTY) against `clue`
 * (block lengths). Writes into `out` the value of every cell that all
 * placements consistent with the clue agree on, and returns false when no
 * placement fits (a contradiction). A cell no placement constrains stays
 * UNKNOWN in `out`.
 */
function solveLine(cells, clue, out) {
  const L = cells.length;
  const k = clue.length;
  const W1 = L + 1;
  const W2 = L + 2;
  scFwd = grow(scFwd, (k + 1) * W1);
  scBwd = grow(scBwd, (k + 1) * W2);
  scCover = grow(scCover, L + 1);
  scCanEmpty = grow(scCanEmpty, L);
  scPrefE = grow(scPrefE, L + 1);
  scPrefF = grow(scPrefF, L + 1);
  const fwd = scFwd;
  const bwd = scBwd;
  const cover = scCover;
  const canEmpty = scCanEmpty;
  const prefE = scPrefE;
  const prefF = scPrefF;

  let pe = 0;
  let pf = 0;
  prefE[0] = 0;
  prefF[0] = 0;
  for (let i = 0; i < L; i++) {
    if (cells[i] === EMPTY) pe++;
    if (cells[i] === FILLED) pf++;
    prefE[i + 1] = pe;
    prefF[i + 1] = pf;
  }

  // fwd[j * W1 + i]: blocks 0..j-1 fit inside [0, i).
  for (let i = 0; i <= L; i++) fwd[i] = prefF[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 0; i <= L; i++) {
      let ok = 0;
      if (i > 0 && fwd[base + i - 1] === 1 && cells[i - 1] !== FILLED) ok = 1;
      else {
        const s = i - len;
        if (s >= 0 && prefE[i] - prefE[s] === 0) {
          if (j === 1) ok = fwd[s];
          else if (s >= 1 && cells[s - 1] !== FILLED && fwd[prev + s - 1] === 1) ok = 1;
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;

  // bwd[j * W2 + i]: blocks j..k-1 fit inside [i, L).
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = prefF[L] - prefF[i] === 0 ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    // Blocks remain but no cells are left: infeasible. (The loop below
    // never writes this slot, so set it explicitly — never leave stale
    // data from a previous, differently sized line.)
    bwd[base + L] = 0;
    for (let i = L - 1; i >= 0; i--) {
      let ok = 0;
      if (cells[i] !== FILLED && bwd[base + i + 1] === 1) ok = 1;
      else {
        const e = i + len;
        if (e <= L && prefE[e] - prefE[i] === 0) {
          if (j === k - 1) ok = bwd[k * W2 + e];
          else if (e < L && cells[e] !== FILLED && bwd[next + e + 1] === 1) ok = 1;
        }
      }
      bwd[base + i] = ok;
    }
  }

  // A cell can be empty when some split of the blocks leaves it out.
  for (let c = 0; c < L; c++) {
    canEmpty[c] = 0;
    if (cells[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  // A cell can be filled when some block covers it in a feasible placement.
  for (let i = 0; i <= L; i++) cover[i] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (prefE[s + len] - prefE[s] !== 0) continue;
      let left = 0;
      if (j === 0) left = fwd[s];
      else if (s >= 1 && cells[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1) left = 1;
      if (!left) continue;
      const e = s + len;
      let right = 0;
      if (j === k - 1) right = bwd[k * W2 + e];
      else if (e < L && cells[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1) right = 1;
      if (!right) continue;
      cover[s]++;
      cover[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += cover[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// ---- propagation ---------------------------------------------------------
// A solver holds the puzzle, the grid, dirty-line flags, line buffers and
// the work count.
function makeSolver(puzzle) {
  return {
    puzzle,
    grid: new Int8Array(puzzle.width * puzzle.height),
    rowDirty: new Uint8Array(puzzle.height).fill(1),
    colDirty: new Uint8Array(puzzle.width).fill(1),
    rowBuf: new Int8Array(puzzle.width),
    rowOut: new Int8Array(puzzle.width),
    colBuf: new Int8Array(puzzle.height),
    colOut: new Int8Array(puzzle.height),
    // Unknown cells left per row / column, kept in step with the grid:
    // a cell is set exactly once, so the counts only ever decrease.
    rowUnknown: new Int32Array(puzzle.height).fill(puzzle.width),
    colUnknown: new Int32Array(puzzle.width).fill(puzzle.height),
    work: 0,
  };
}

// Propagate line solving to a fixed point on solver.grid (changed in place).
// Returns 'solved' | 'stuck' | 'contradiction' | 'budget' (budget spent).
function propagate(s, budget) {
  const { puzzle, grid } = s;
  const W = puzzle.width;
  const H = puzzle.height;
  const rowBuf = s.rowBuf;
  const rowOut = s.rowOut;
  const colBuf = s.colBuf;
  const colOut = s.colOut;
  for (;;) {
    let moved = false;
    for (let y = 0; y < H; y++) {
      if (!s.rowDirty[y]) continue;
      s.rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x];
        if (rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++s.work > budget) return 'budget';
      if (!solveLine(rowBuf, puzzle.rows[y], rowOut)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          if (rowBuf[x] === UNKNOWN) {
            s.rowUnknown[y]--;
            s.colUnknown[x]--;
          }
          grid[y * W + x] = rowOut[x];
          s.colDirty[x] = 1;
          moved = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!s.colDirty[x]) continue;
      s.colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x];
        if (colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++s.work > budget) return 'budget';
      if (!solveLine(colBuf, puzzle.cols[x], colOut)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          if (colBuf[y] === UNKNOWN) {
            s.colUnknown[x]--;
            s.rowUnknown[y]--;
          }
          grid[y * W + x] = colOut[y];
          s.rowDirty[y] = 1;
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verify(puzzle, grid) ? 'solved' : 'contradiction';
}

/** Whether a fully assigned grid satisfies every clue. */
function verify(puzzle, grid) {
  const W = puzzle.width;
  const H = puzzle.height;
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const lineClue = (cells) => {
    const out = [];
    let run = 0;
    for (const c of cells) {
      if (c === FILLED) run++;
      else if (run > 0) {
        out.push(run);
        run = 0;
      }
    }
    if (run > 0) out.push(run);
    return out;
  };
  for (let y = 0; y < H; y++) {
    if (!same(lineClue(grid.subarray(y * W, (y + 1) * W)), puzzle.rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    const col = [];
    for (let y = 0; y < H; y++) col.push(grid[y * W + x]);
    if (!same(lineClue(col), puzzle.cols[x])) return false;
  }
  return true;
}

// ---- branching ------------------------------------------------------------
// The most constrained line: fewest unknown cells (> 0). Returns
// { isRow, index, cells: [cell offsets...] } or null when solved. The
// unknown counts are kept incrementally, so this scans H + W counts and
// materialises only the winning line's cells.
function mostConstrainedLine(s) {
  const { puzzle, grid } = s;
  const W = puzzle.width;
  const H = puzzle.height;
  let bestIsRow = true;
  let bestIndex = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    const n = s.rowUnknown[y];
    if (n > 0 && n < bestCount) {
      bestCount = n;
      bestIsRow = true;
      bestIndex = y;
    }
  }
  for (let x = 0; x < W; x++) {
    const n = s.colUnknown[x];
    if (n > 0 && n < bestCount) {
      bestCount = n;
      bestIsRow = false;
      bestIndex = x;
    }
  }
  if (bestIndex < 0) return null;
  const cells = [];
  if (bestIsRow) {
    for (let x = 0; x < W; x++) if (grid[bestIndex * W + x] === UNKNOWN) cells.push(bestIndex * W + x);
  } else {
    for (let y = 0; y < H; y++) if (grid[y * W + bestIndex] === UNKNOWN) cells.push(y * W + bestIndex);
  }
  return { isRow: bestIsRow, index: bestIndex, cells };
}

// Trial propagation of one cell set to one value, on a copy of the grid.
// Returns the settled trial solver and its propagation status.
function trial(s, cell, value, budget) {
  const t = makeSolver(s.puzzle);
  t.grid.set(s.grid);
  t.rowUnknown.set(s.rowUnknown);
  t.colUnknown.set(s.colUnknown);
  t.grid[cell] = value;
  t.rowUnknown[(cell / s.puzzle.width) | 0]--;
  t.colUnknown[cell % s.puzzle.width]--;
  t.work = s.work;
  const W = s.puzzle.width;
  t.rowDirty.fill(0);
  t.colDirty.fill(0);
  t.rowDirty[(cell / W) | 0] = 1;
  t.colDirty[cell % W] = 1;
  const status = propagate(t, budget);
  return { status, solver: t };
}

// Probe the unknown cells of the most constrained line: a value that
// contradicts in a trial is ruled out; cells both trials agree on are set.
// Returns 'solved' | 'stuck' | 'contradiction' | 'budget', and mutates
// s.grid when probing settles cells. Only called when the line is short on
// unknowns, so the trials stay cheap.
function probeLine(s, line, budget) {
  const W = s.puzzle.width;
  const take = (t) => {
    s.grid.set(t.grid);
    s.rowUnknown.set(t.rowUnknown);
    s.colUnknown.set(t.colUnknown);
  };
  for (const cell of line.cells) {
    if (s.grid[cell] !== UNKNOWN) continue;
    const a = trial(s, cell, FILLED, budget);
    s.work = Math.max(s.work, a.solver.work);
    if (a.status === 'solved') {
      take(a.solver);
      return 'solved';
    }
    const b = trial(s, cell, EMPTY, budget);
    s.work = Math.max(s.work, b.solver.work);
    if (s.work > budget) return 'budget';
    if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
    let changed = false;
    if (a.status === 'contradiction') {
      take(b.solver);
      changed = true;
    } else if (b.status === 'contradiction') {
      take(a.solver);
      changed = true;
    } else {
      // Both trials consistent: keep the cells they agree on.
      for (let i = 0; i < s.grid.length; i++) {
        if (s.grid[i] === UNKNOWN && a.solver.grid[i] !== UNKNOWN && a.solver.grid[i] === b.solver.grid[i]) {
          s.grid[i] = a.solver.grid[i];
          s.rowUnknown[(i / W) | 0]--;
          s.colUnknown[i % W]--;
          changed = true;
        }
      }
    }
    if (changed) {
      s.rowDirty.fill(1);
      s.colDirty.fill(1);
      const st = propagate(s, budget);
      if (st !== 'stuck') return st;
      // The line changed under us; re-pick it and keep probing.
      const fresh = mostConstrainedLine(s);
      if (!fresh || fresh.cells.length > PROBE_MAX_UNKNOWN) return 'stuck';
      return probeLine(s, fresh, budget);
    }
  }
  return 'stuck';
}

// ---- search ----------------------------------------------------------------
// Depth-first search with propagation + probing. Returns the solved grid or
// null when the budget runs out (the caller then writes the partial grid).
function search(s, budget, depth) {
  if (depth > 4000) return null;
  const st = propagate(s, budget);
  if (st === 'solved') return s.grid;
  if (st !== 'stuck') return null;
  const line = mostConstrainedLine(s);
  if (!line) return null;
  if (line.cells.length <= PROBE_MAX_UNKNOWN) {
    const ps = probeLine(s, line, budget);
    if (ps === 'solved') return s.grid;
    if (ps !== 'stuck') return null;
    // Probing settled nothing new but may have narrowed the grid; if the
    // line still has unknowns, fall through to branching below.
    const fresh = mostConstrainedLine(s);
    if (!fresh) return null;
    return branch(s, fresh, budget, depth);
  }
  return branch(s, line, budget, depth);
}

function branch(s, line, budget, depth) {
  const cell = line.cells[0];
  for (const value of [FILLED, EMPTY]) {
    const t = makeSolver(s.puzzle);
    t.grid.set(s.grid);
    t.rowUnknown.set(s.rowUnknown);
    t.colUnknown.set(s.colUnknown);
    t.grid[cell] = value;
    t.rowUnknown[(cell / s.puzzle.width) | 0]--;
    t.colUnknown[cell % s.puzzle.width]--;
    t.work = s.work;
    const found = search(t, budget, depth + 1);
    if (found) return found;
    s.work = Math.max(s.work, t.work);
    if (s.work > budget) return null;
  }
  return null;
}

/** Solve one puzzle; returns the grid (solved, or partial when out of budget). */
function solvePuzzle(puzzle) {
  const s = makeSolver(puzzle);
  const solved = search(s, LINE_SOLVE_BUDGET, 0);
  return { grid: solved ?? s.grid, work: s.work, solved: solved !== null };
}

// ---- driver ----------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const ids = readdirSync(I).sort();
for (const id of ids) {
  const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const { grid, solved } = solvePuzzle(puzzle);
  const rows = [];
  for (let y = 0; y < puzzle.height; y++) {
    let line = '';
    for (let x = 0; x < puzzle.width; x++) {
      line += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    }
    rows.push(line);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), rows.join('\n') + '\n');
  // Progress goes to stderr only; stdout stays clean and deterministic.
  console.error(`${id}: ${puzzle.width}x${puzzle.height} ${solved ? 'solved' : 'UNSOLVED (partial grid written)'}`);
}
