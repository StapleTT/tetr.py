import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { fork } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

if (!process.env.TETR_BOT_TOKEN) {
  console.error("Set TETR_BOT_TOKEN to your official bot account token before starting the bridge.");
  process.exit(1);
}
const pairing = randomBytes(24).toString("base64url");
let worker, status = {state: "offline"};
function disconnect(message) {
  const old = worker;
  worker = undefined;
  if (old?.connected) old.disconnect();
  status = {state: "offline", message};
}
const server = createServer((req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json");
  if (req.headers.host !== "127.0.0.1:8766" || req.headers.authorization !== "Bearer " + pairing) {
    res.writeHead(403).end("{}");
    return;
  }
  const join = /^\/join\/([A-Z0-9_-]{1,32})$/.exec(req.url);
  if (req.method === "POST" && (req.url === "/create" || join) && !worker) {
    status = {state: "connecting"};
    const current = fork(fileURLToPath(new URL("session.mjs", import.meta.url)), join ? [join[1]] : [], {windowsHide: true});
    worker = current;
    current.on("message", message => {
      if (current !== worker) return;
      if (message.ended) status = {state: "offline", message: message.ended};
      else status = message;
    });
    const exited = () => {
      if (current !== worker) return;
      worker = undefined;
      if (status.state !== "offline") status = {state: "offline", message: "Bot session closed."};
    };
    current.on("exit", exited);
    current.on("error", exited);
  } else if (req.method === "POST" && req.url === "/stop") {
    disconnect("Disconnected.");
  } else if (req.method === "POST" && req.url === "/start" && worker?.connected && status.state === "ready") {
    status = {...status, state: "starting", message: ""};
    worker.send("start");
  } else if (req.method !== "GET" || req.url !== "/status") {
    res.writeHead(409).end(JSON.stringify(status));
    return;
  }
  res.end(JSON.stringify(status));
});
server.on("error", err => { console.error(err.message); process.exit(1); });
server.listen(8766, "127.0.0.1", () => {
  // Firefox loads this private extension resource from the unpacked add-on directory.
  writeFileSync(new URL("firefox/bridge-session.json", import.meta.url),
    JSON.stringify({pairing}), {mode: 0o600});
  console.log("Local bridge ready. Open the Firefox extension to create a private room.");
});
