import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import vm from "node:vm";

// Loads the userscript's planner without a browser. Random is pinned high so no "human"
// mistakes are taken.
function planner(random = 0.99) {
  class HTMLCanvasElement {}
  const page = {HTMLCanvasElement, performance, addEventListener() {}, console,
    document: {createElement: () => ({style: {}, append() {}, replaceChildren() {}}), documentElement: {append() {}}, body: {}, addEventListener() {}}};
  page.window = page;
  vm.createContext(page);
  if (random !== null) vm.runInContext(`Math.random = () => ${random};`, page);
  vm.runInContext(readFileSync(new URL("screen.user.js", import.meta.url), "utf8").replace("window.tetrScreenBot={",
    "window.tetrScreenBot={think:()=>wait(human.think,human.burstThink),tap:()=>wait(human.tap,human.burstTap),"), page);
  page.setTimeout = (fn, ms) => fn(ms);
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

test("the runner-up is only taken by mistake while no garbage is coming", () => {
  const s = incoming => ({board: board(["##..######", "###.######"]), active: spawn("O"), hold: "", queue: "IL", incoming, ready: 0});
  const at = (random, incoming) => planner(random).decide(s(incoming)).p.x;
  assert.notEqual(at(0, 0), at(0.99, 0));
  assert.equal(at(0, 2), at(0.99, 2));
});

test("after a spike the stack is not built over the garbage's open column", () => {
  const bot = planner();
  bot.state.gravity = 8;
  bot.state.held = true;  // this piece only
  const s = {board: board(["....##....", "###.###.##", ...Array(7).fill("###.######")]),
    active: spawn("L"), hold: "", queue: "OSZ", incoming: 6, ready: 0};
  assert.ok(bot.decide(s).landed.next.every(row => !(row >> 3 & 1)));
});

test("with the stack at the top a piece may lock partly above the board", () => {
  const bot = planner();
  bot.state.gravity = 8;
  bot.state.held = true;  // this piece only
  // Only lock out (wholly above) ends the game; these used to get no plan at all.
  const top = ["###...####", "####.#####", ...Array(18).fill("####.#####")];
  for (const kind of "OSZ") {
    const o = bot.decide({board: board(top), active: spawn(kind), hold: "", queue: "OSZ"});
    assert.ok(o, kind);
  }
  // Cells above come down with the lines cleared under them.
  const l = bot.land(board([...Array(3).fill("####.#####"), ...Array(17).fill("#####.####")]), "I", {r: 1, x: 2, y: -1});
  assert.deepEqual([l.lines, l.over], [3, 0]);
  assert.equal(l.next[2], 0b10000);
});

test("the well is the hole of the garbage on top, or column 10 over it", () => {
  const {shape} = planner();
  // Two batches from a 1v1 opponent with different holes: the top one is dug first.
  const garbage = [".#########", ".#########", "####.#####", "####.#####", "####.#####"];
  assert.deepEqual([shape(board(garbage)).w, shape(board(garbage)).ready], [0, 2]);
  // Our own Tetris rows above it are cleared first.
  const both = board(["#########.", "#########.", ...garbage]);
  assert.deepEqual([shape(both).w, shape(both).ready], [9, 2]);
});

test("in 1v1 lines that top the opponent out are sent now, chip damage is not", () => {
  const s = {board: board(Array(3).fill("#########.")), active: spawn("I"), hold: "", queue: "OSZ", incoming: 0, ready: 0};
  const at = rival => {
    const bot = planner();
    Object.assign(bot.state, {versus: true, rival, held: true});
    return bot.decide(s).landed.lines;
  };
  assert.equal(at({height: 3, incoming: 0}), 0);
  assert.equal(at({height: 12, incoming: 4}), 0);  // 2 lines leave them at 18
  assert.equal(at({height: 14, incoming: 4}), 3);
});

test("in 1v1 a long back-to-back chain is not broken for a small clear", () => {
  const s = {board: board(["#####..###", "######.###", "#########."]), active: spawn("S"), hold: "", queue: "OSZ", incoming: 0, ready: 0};
  const at = b2b => {
    const bot = planner();
    Object.assign(bot.state, {versus: true, b2b, held: true});
    return bot.decide(s).landed.lines;
  };
  assert.equal(at(0), 2);
  assert.equal(at(8), 0);  // its surge is kept for later
});

test("in 1v1 a few lines coming over a low stack do not switch to danger's small clears", () => {
  const bot = planner();
  Object.assign(bot.state, {versus: true, held: true});
  const s = {board: board(["######....", "#######...", "########.."]), active: spawn("T"), hold: "", queue: "OSZ", incoming: 5, ready: 0};
  assert.equal(bot.decide(s).landed.lines, 0);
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

test("a T is kicked under an overhang into a T-spin triple", () => {
  const bot = planner();
  const s = {board: board([
    "####......",
    "###.......",
    "###.######",
    "###..#####",
    "###.######",
  ]), active: spawn("T"), hold: "", queue: ""};
  const o = bot.decide(s);
  assert.equal(o.landed.spin, "full");
  assert.equal(o.landed.lines, 3);
});

test("a T-spin slot is kept open, even before a T is in sight", () => {
  const bot = planner();
  bot.state.gravity = 2;
  bot.state.held = true;  // this piece only
  const s = {board: board([".###..##..", "####..###.", "####...##.", ...Array(5).fill("#####.####"), "########.."]),
    active: spawn("L"), hold: ""};
  // The L goes right and leaves the slot in columns 5-7 whether or not a T is coming:
  // filled, the next T would have to start a slot over.
  assert.equal(bot.decide({...s, queue: "OTO"}).p.x, 8);
  assert.equal(bot.decide({...s, queue: "OOO"}).p.x, 8);
});

test("in danger a T-spin slot's overhang counts as a hole", () => {
  const bot = planner();
  // The same board with and without an overhang over a T-spin double slot (columns 5-7).
  const slot = board([".....#....", "#####...##", "######.###"]), flat = board(["#####...##", "######.###"]);
  const gap = (danger) => bot.score(slot, danger, 6, true) - bot.score(flat, danger, 6, true);
  assert.ok(gap(false) > 0);   // calm, with a T coming: the slot is worth building
  assert.ok(gap(true) < 0);    // in danger: just a hole
});

test("a tower does not pay for itself by switching on danger rewards", () => {
  const bot = planner();
  bot.state.gravity = 1.8;
  bot.state.held = true;  // this piece only
  // From a game: an O on top of the middle made the stack tall enough for danger mode,
  // where the I's triple next scored more. It belongs flat on the left. Three pieces are
  // shown, as in the game then: seeing all five, the Tetris after the I brings the middle
  // back down and the O may go there.
  const s = {board: board(["....###...", ".#..####..", ...Array(5).fill("#########."), "..#######."]),
    active: spawn("O"), hold: "S", queue: "ITL", incoming: 1, ready: 0};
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

test("attack counts back-to-back, combo and surge like TETR.IO", () => {
  const bot = planner(), {attack} = bot;
  assert.equal(attack({lines: 4}, 0, -1), 4);
  assert.equal(attack({lines: 4}, 1, -1), 5);                 // back-to-back quad
  assert.equal(attack({lines: 2, spin: "full"}, 2, 0), 6);    // B2B TSD, second clear: (4+1)*1.25
  assert.equal(attack({lines: 1}, 0, 0), 0);                  // single, second clear
  assert.equal(attack({lines: 1}, 0, 2), 1);                  // single, fourth clear
  assert.equal(attack({lines: 2}, 0, 3), 2);                  // double, fifth clear
  assert.equal(attack({lines: 0}, 3, 5), 0);
  assert.equal(attack({lines: 1}, 5, -1), 1);                 // breaks B2B x4 in Quick Play: surge 1
  assert.equal(attack({lines: 4}, 5, -1), 5);                 // a quad keeps the chain: no surge
  bot.state.versus = true;
  assert.equal(attack({lines: 2}, 17, 0), 17);                // breaks x16 in 1v1: double 1 + surge 16

});

test("tempo wanders in spells, and never stays slow while garbage is coming", () => {
  const bot = planner(null);
  bot.state.gravity = 12;  // delays at their floor, where speed used to be flat
  const paces = [];
  for (let i = 0; i < 2000; i++) { bot.drift(0); paces.push(bot.pace()); }
  const lo = Math.min(...paces), hi = Math.max(...paces);
  const floor = .1 / 1.5;  // Quick Play's floor
  assert.ok(lo >= floor * Math.exp(-.9) - 1e-12 && hi <= floor * Math.exp(.9) + 1e-12, `${lo} ${hi}`);
  assert.ok(hi / lo > 2.5, `${lo} ${hi}`);
  // Spells: neighbouring pieces are closer in pace than pieces far apart.
  const gap = k => paces.slice(k).reduce((sum, p, i) => sum + Math.abs(p - paces[i]), 0) / (paces.length - k);
  assert.ok(gap(1) < gap(30) / 2, `${gap(1)} ${gap(30)}`);
  bot.drift(3);
  assert.ok(bot.pace() <= .1);
});

test("a tall stack is played faster", async () => {
  const bot = planner();
  bot.state.gravity = 1;
  const at = height => { bot.state.height = height; return bot.pace(); };
  assert.equal(at(4), .5);
  assert.equal(at(9), .375);
  assert.equal(at(13), .25);
  assert.equal(at(14), at(13));
  assert.equal(at(20), .25);
  bot.state.versus = true;
  assert.ok(Math.abs(at(4)-.2) < 1e-9);  // 1v1: cut to 20%
  bot.state.gravity = 30;
  bot.state.tempo = -.9;
  bot.state.burst = 3;
  assert.ok(at(18) > 0);
  // Minimum delays: full on slow floors, shrinking as gravity rises.
  const close = (a, b) => assert.ok(Math.abs(a - b) < .01, a + " is not " + b);
  for (const [gravity, think, tap] of [[1, 130, 35], [3, 130, 35], [6, 43.33, 11.67], [30, 17.33, 4.67]]) {
    bot.state.gravity = gravity;
    close(await bot.think(), think);
    close(await bot.tap(), tap);
  }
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
  assert.equal(bot.pace(), .5);  // Quick Play starts at twice the speed
  // First floor: a row every 350ms keeps those delays.
  watch(bot, 1000 / 350, 6, 600);
  assert.ok(Math.abs(bot.state.gravity - 2.86) < .4, String(bot.state.gravity));
  assert.equal(bot.pace(), .5);
  // Two rows a frame later on: delays shrink to the floor of 10%, and Quick Play's 1.5x.
  watch(bot, 117, 6, 600, 10000);
  assert.ok(bot.state.gravity > 60, String(bot.state.gravity));
  assert.ok(Math.abs(bot.pace()-.1/1.5) < 1e-9, String(bot.pace()));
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

test("in 1v1 the TKI-3 opener is built from the first bag and its T-spin double taken", () => {
  const bot = planner();
  Object.assign(bot.state, {versus: true, gravity: 1});
  const seq = [..."LIZOSJTIJLOSTZ"];
  let b = Array(20).fill(0), hold = "", i = 0, active = seq[i++], spin = null;
  for (let n = 0; n < 7 && !spin; n++) {
    bot.state.held = false;
    const o = bot.decide({board: b, active: spawn(active), hold, queue: seq.slice(i, i + 5).join(""), incoming: 0, ready: 0});
    if (o.hold) { if (hold) [hold, active] = [active, hold]; else { hold = active; active = seq[i++]; } }
    const l = bot.land(b, o.kind, o.p);
    b = l.next;
    bot.state.combo = l.lines ? bot.state.combo + 1 : -1;
    if (l.spin && l.lines === 2) spin = n + 1;
    active = seq[i++];
  }
  // L, I, Z, O and S go to their places and the J on top; the T comes seventh into the slot.
  assert.equal(spin, 7);
});
