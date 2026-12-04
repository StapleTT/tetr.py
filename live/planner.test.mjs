import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import vm from "node:vm";

// Loads the userscript's planner without a browser. Random is pinned so no "human"
// mistakes are taken.
function planner() {
  class HTMLCanvasElement {}
  const page = {HTMLCanvasElement, performance, addEventListener() {}, console,
    document: {createElement: () => ({style: {}}), documentElement: {append() {}}, body: {}, addEventListener() {}}};
  page.window = page;
  vm.createContext(page);
  vm.runInContext("Math.random = () => 0.99;", page);
  vm.runInContext(readFileSync(new URL("screen.user.js", import.meta.url), "utf8"), page);
  return page.tetrScreenBot;
}
const row = text => [...text].reduce((bits, c, x) => c === "#" ? bits | 1 << x : bits, 0);
const board = rows => [...Array(20 - rows.length).fill(0), ...rows.map(row)];
// Normalized position of a piece at the SRS spawn (box at column 3, row -2).
const spawn = kind => ({kind, rot: 0, x: kind === "O" ? 4 : 3, y: kind === "I" ? -1 : -2});

test("an I goes down the open right column for a Tetris", () => {
  const bot = planner();
  const s = {board: board(Array(4).fill("#########.")), active: spawn("I"), hold: "", queue: ""};
  const o = bot.decide(s);
  assert.equal(o.kind, "I");
  assert.equal(o.landed.lines, 4);
});

test("a T is kicked into a ready slot for a T-spin double", () => {
  const bot = planner();
  const s = {board: board([
    "####......",
    "###...####",
    "####.#####",
    "#########.",
  ]), active: spawn("T"), hold: "", queue: ""};
  const o = bot.decide(s);
  assert.equal(o.landed.spin, "full");
  assert.equal(o.landed.lines, 2);
});

test("a T-spin slot is kept open only while a T is coming", () => {
  const bot = planner();
  bot.state.gravity = 2;
  bot.state.held = true;  // this piece only
  const s = {board: board([".###..##..", "####..###.", "####...##.", ...Array(6).fill("#####.####")]),
    active: spawn("L"), hold: ""};
  // The next piece is the same either way; only the T behind it differs. With it the L goes
  // right and leaves the slot in columns 5-7; without it the L fills the slot.
  assert.equal(bot.decide({...s, queue: "OTO"}).p.x, 8);
  assert.equal(bot.decide({...s, queue: "OOO"}).p.x, 4);
});

test("a tower does not pay for itself by switching on danger rewards", () => {
  const bot = planner();
  bot.state.gravity = 1.8;
  bot.state.held = true;  // this piece only
  // From a game: an O on top of the middle made the stack tall enough for danger mode,
  // where the I's triple next scored more. It belongs flat on the left.
  const s = {board: board(["....###...", ".#..####..", ...Array(5).fill("#########."), "..#######."]),
    active: spawn("O"), hold: "S", queue: "ITLJZ", incoming: 1, ready: 0};
  assert.equal(bot.decide(s).p.x, 1);
});

test("small clears are avoided while the stack is low", () => {
  const bot = planner();
  const s = {board: board(["#########."]), active: spawn("I"), hold: "", queue: ""};
  assert.equal(bot.decide(s).landed.lines, 0);
});

test("a single only holds due garbage back, so it is not taken just to block it", () => {
  const bot = planner();
  const s = {board: board(["#########."]), active: spawn("I"), hold: "", queue: ""};
  assert.equal(bot.decide({...s, incoming: 0, ready: 0}).landed.lines, 0);
  assert.equal(bot.decide({...s, incoming: 6, ready: 6}).landed.lines, 0);
});

test("the stack is kept lower once gravity is high", () => {
  const bot = planner();
  const s = {board: board(["###.......", "####......", "#####.....", "######....", "#######...",
    "########..", "#########.", "#########.", "#########."]), active: spawn("T"), hold: "", queue: ""};
  bot.state.gravity = 2;
  assert.equal(bot.decide(s).landed.lines, 0);
  bot.state.gravity = 12;
  assert.ok(bot.decide(s).landed.lines > 0);
});

test("routes follow how far the piece falls per key", () => {
  const bot = planner();
  // A double waits behind a ten-high wall in column 2.
  const s = {board: board([...Array(8).fill("..#......."), "..########", "..########"]),
    active: spawn("O"), hold: "", queue: ""};
  // At 12 rows/s the O is still above the wall when it gets there.
  bot.state.gravity = 12;
  assert.equal(bot.decide(s).landed.lines, 2);
  // At 20G it lands at once and cannot cross the wall.
  bot.state.gravity = 1000;
  assert.equal(bot.decide(s).landed.lines, 0);
});

test("attack counts back-to-back and combo like TETR.IO", () => {
  const {attack} = planner();
  assert.equal(attack({lines: 4}, 0, -1), 4);
  assert.equal(attack({lines: 4}, 1, -1), 5);                 // back-to-back quad
  assert.equal(attack({lines: 2, spin: "full"}, 2, 0), 6);    // B2B TSD, second clear: (4+1)*1.25
  assert.equal(attack({lines: 1}, 0, 0), 0);                  // single, second clear
  assert.equal(attack({lines: 1}, 0, 2), 1);                  // single, fourth clear
  assert.equal(attack({lines: 2}, 0, 3), 2);                  // double, fifth clear
  assert.equal(attack({lines: 0}, 3, 5), 0);
});

test("movement speeds up with measured gravity", () => {
  // Reads every frame (17ms) of pieces falling at a given rate, each watched for a while.
  const watch = (bot, rate, pieces, ms, start = 0) => {
    for (let p = 0; p < pieces; p++) {
      const t0 = start + p * 1000, phase = (p * 7 % pieces) / pieces;  // where in its row it starts
      bot.state.measuring = true;
      for (let t = 0; t <= ms; t += 17)
        bot.fall({board: board([]), active: {...spawn(p % 2 ? "S" : "T"), y: Math.floor(phase + rate * t / 1000)}}, t0 + t);
      bot.state.measuring = false;  // the drop
    }
  };
  const bot = planner();
  assert.equal(bot.pace(), 1);
  // First floor: a row every 350ms keeps full human delays.
  watch(bot, 1000 / 350, 6, 600);
  assert.ok(Math.abs(bot.state.gravity - 2.86) < .4, String(bot.state.gravity));
  assert.equal(bot.pace(), 1);
  // Two rows a frame later on: delays shrink to the floor of 10%.
  watch(bot, 117, 6, 600, 10000);
  assert.ok(bot.state.gravity > 60, String(bot.state.gravity));
  assert.equal(bot.pace(), .1);
  // A slow floor where each piece is watched for under a row still reads true.
  const slow = planner();
  watch(slow, 1, 20, 300);
  assert.ok(Math.abs(slow.state.gravity - 1) < .25, String(slow.state.gravity));
  // A kick that drops a rotated piece two rows at once is not gravity.
  const kick = planner();
  kick.state.gravity = 3;
  kick.state.measuring = true;
  kick.fall({board: board([]), active: {...spawn("T"), y: 2}}, 9000);
  kick.fall({board: board([]), active: {...spawn("T"), rot: 1, y: 4}}, 9017);
  assert.equal(kick.state.gravity, 3);
});
