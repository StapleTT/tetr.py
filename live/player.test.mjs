import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Classes } from "@haelp/teto";
import { privateRoom, playRound, snapshot, tap } from "./player.mjs";

function board() {
  return Classes.Game.createEngine({
    boardwidth: 10, boardheight: 20, seed: 42, bagtype: "7-bag", kickset: "SRS+",
    g: 0, gincrease: 0, gmargin: 3600, lockresets: 15, locktime: 30,
    allow_harddrop: true, display_hold: true, combotable: "multiplier",
    garbagemultiplier: 1, garbageincrease: 0, garbagecap: 8,
    handling: {sdf: 41, may20g: false, arr: 0, das: 5, dcd: 0, irs: "tap", ihs: "tap"}
  }, 1, [{gameid: 1}]);
}

test("require explicit private custom room with the bound ID", () => {
  const room = {id: "ABCD", type: "custom", public: false};
  assert.equal(privateRoom(room, "ABCD"), true);
  for (const invalid of [null, {...room, public: true}, {...room, public: undefined},
    {...room, type: "system"}, {...room, id: "OTHER"}]) {
    assert.equal(privateRoom(invalid, "ABCD"), false);
  }
});

test("translate board, preview and soft-drop inputs using the client engine", () => {
  const engine = board();
  engine.board.state[0][6] = {mino: "gb", connections: 0};
  const observed = snapshot(engine, 3);
  assert.equal(observed.board[0], 64);
  assert.equal(observed.queue.length, 3);
  const y = engine.falling.y;
  engine.tick(tap("down", engine.frame));
  assert.equal(engine.falling.y, y - 1);
  engine.tick(tap("sonic", engine.frame));
  assert.ok(engine.falling.y < 5);
});

test("execute Python decisions in the client engine and suppress input on lost privacy", async () => {
  const engine = board();
  let tick, allowed = true, failure;
  const stop = playRound(cb => { tick = cb; }, engine, 5, () => allowed, msg => {failure = msg;});
  try {
    for (let i = 0; i < 1500 && engine.stats.pieces < 4; i++) {
      assert.ifError(failure);
      engine.tick(tick({frame: engine.frame}).keys || []);
      await delay(2);
    }
    assert.equal(engine.stats.pieces, 4);
    tick({frame: engine.frame});
    allowed = false;
    await delay(200);
    for (let i = 0; i < 100; i++) {
      assert.deepEqual(tick({frame: engine.frame}), {});
      engine.tick([]);
    }
    assert.equal(engine.stats.pieces, 4);
  } finally { stop(); }
});
