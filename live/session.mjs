import { Client } from "@haelp/teto";
import { playRound, privateRoom } from "./player.mjs";

let client, room, roomId, stopRound;
const requestedRoom = process.argv[2];
let closing = false;
const send = message => process.send?.(message);
const endRound = () => { stopRound?.(); stopRound = null; };
function stop(message) {
  if (closing) return;
  closing = true;
  endRound();
  if (process.connected) process.send({ended: message}, () => process.exit());
  else process.exit();
}
process.on("disconnect", () => stop("Bridge closed."));
process.on("exit", endRound);
const authorized = () => !closing && room && client.room === room &&
  !client.disconnected && privateRoom(room, roomId);

async function connect() {
  client = await Client.create({token: process.env.TETR_BOT_TOKEN, game: {handling: {
    arr: 0, das: 5, dcd: 0, sdf: 41, cancel: false, safelock: false, may20g: false,
    irs: "tap", ihs: "tap"
  }}});
  delete process.env.TETR_BOT_TOKEN;
  if (client.user.role !== "bot") return stop("An official bot account is required.");
  for (const event of ["client.dead", "client.close", "room.leave", "room.kick"]) {
    client.on(event, () => stop("Bot disconnected from the room."));
  }
  client.on("room.join", () => {
    if (roomId) stop("Room changed. Create a new private room to reconnect.");
  });
  client.on("room.update", update => {
    if (!privateRoom(update, roomId || requestedRoom || update?.id)) stop("Room privacy could not be verified.");
    else if (requestedRoom && update.allowBots !== true) stop("Enable bots in your private room, then try again.");
  });
  client.on("client.game.round.start", ([register, engine]) => {
    endRound();
    if (!authorized()) return stop("Room privacy could not be verified.");
    const options = client.game.self.options;
    stopRound = playRound(register, engine, options.display_next ? options.nextcount : 0, authorized, stop);
    send({state: "playing", room: roomId});
  });
  for (const event of ["client.game.over", "client.game.round.end"]) client.on(event, endRound);
  for (const event of ["client.game.end", "client.game.abort"]) {
    client.on(event, () => {
      endRound();
      if (authorized()) ready();
    });
  }
  room = requestedRoom ? await client.rooms.join(requestedRoom) : await client.rooms.create("private");
  roomId = requestedRoom || room.id;
  if (!authorized()) return stop("Room privacy could not be verified.");
  if (requestedRoom && room.allowBots !== true) return stop("Enable bots in your private room, then try again.");
  await room.switch("player");
  if (!authorized()) return stop("Room privacy could not be verified.");
  ready();
  process.on("message", async command => {
    if (command !== "start" || !authorized()) return;
    if (!room.isHost) return ready();
    const timeout = setTimeout(() => stop("No match-start response. Create a new room to reconnect."), 15000);
    try { await room.start(); }
    catch { send({state: "ready", room: roomId, message: "Start failed. Check the player list and try again."}); }
    finally { clearTimeout(timeout); }
  });
}
function ready() {
  send({state: "ready", room: roomId, host: room.isHost,
    message: room.isHost ? "" : "Bot seated. Start the match from the host’s TETR.IO lobby."});
}
connect().catch(() => stop("Could not connect. Check the bot token, room code and room settings."));
