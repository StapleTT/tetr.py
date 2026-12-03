import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export function privateRoom(room, id) {
  return Boolean(id && room?.id === id && room.type === "custom" && room.public === false);
}

export function snapshot(engine, previews) {
  const rows = engine.board.state.map(row => row.reduce((mask, cell, x) =>
    cell === null ? mask : mask | (1 << x), 0));
  if (engine.board.width !== 10 || engine.board.height !== 20 || !engine.misc.allowed.hardDrop || rows.length < 24 ||
      rows.slice(24).some(Boolean) || !Number.isInteger(previews) || previews < 1) {
    throw new Error("The planner requires a standard board and visible previews.");
  }
  return {
    board: rows.slice(0, 24), piece: engine.falling.symbol.toUpperCase(),
    queue: engine.queue.slice(0, Math.min(5, previews)).join("").toUpperCase(),
    hold: (engine.held ?? "").toUpperCase(), held: engine.holdLocked || !engine.misc.allowed.hold,
    b2b: engine.stats.b2b + 1, combo: engine.stats.combo, count: engine.stats.pieces
  };
}

const controls = { left: "moveLeft", right: "moveRight", cw: "rotateCW", ccw: "rotateCCW",
  hold: "hold", down: "softDrop", sonic: "softDrop", drop: "hardDrop" };

export function tap(action, frame) {
  // The configured SDF of 41 moves 400 cells/frame while soft drop is held.
  const release = action === "down" ? 1 / 400 : 0.5;
  return ["keydown", "keyup"].map((type, index) => ({
    type, frame, data: { key: controls[action], subframe: index * release }
  }));
}

export function playRound(register, engine, previews, authorized, fail) {
  const planner = spawn(process.env.TETR_PYTHON || "python", ["-m", "live.planner"], {
    cwd: fileURLToPath(new URL("../", import.meta.url)), windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"]
  });
  const lines = createInterface({input: planner.stdout});
  let stopped = false, plannedPiece = -1, actions = [], due = 0;
  let pending = false;
  const failed = () => { if (!stopped) fail("Python planner stopped. Check the bridge terminal."); };
  planner.on("error", failed);
  planner.on("exit", failed);
  planner.stdin.on("error", failed);
  lines.on("line", line => {
    if (stopped) return;
    pending = false;
    try {
      const plan = JSON.parse(line);
      actions = plan.keys.map((key, i) => ({key, delay: Math.max(1, Math.round(plan.delays[i] * .06))}));
      due = engine.frame + Math.round(plan.latency * .06) + actions[0].delay;
    } catch { failed(); }
  });
  register(({frame}) => {
    if (stopped || !authorized()) return {};
    try {
      if (!pending && plannedPiece !== engine.stats.pieces) {
        plannedPiece = engine.stats.pieces;
        actions = [];
        pending = true;
        planner.stdin.write(JSON.stringify(snapshot(engine, previews)) + "\n");
      }
      if (!actions.length || plannedPiece !== engine.stats.pieces || frame < due) return {};
      const {key} = actions.shift();
      due = frame + (actions[0]?.delay ?? 1);
      // A hard drop during a spawn delay may be ignored. Retry until the lock is observed.
      if (key === "drop" && !actions.length) actions.push({key, delay: 1});
      return {keys: tap(key, frame)};
    } catch (error) {
      fail(error.message);
      return {};
    }
  });
  return () => { stopped = true; planner.kill(); };
}
