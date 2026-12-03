(async () => {
  const output = document.querySelector("[role=status]");
  const link = document.querySelector("a");
  const buttons = [...document.querySelectorAll("button[id]")];
  const form = document.querySelector("form");
  const input = form.querySelector("input");
  const [tab] = await browser.tabs.query({active: true, currentWindow: true});
  const invite = /^https:\/\/tetr\.io\/#([a-z0-9_-]{1,32})$/i.exec(tab?.url || "");
  if (invite) input.value = invite[1].toUpperCase();
  form.onsubmit = event => {
    event.preventDefault();
    refresh("join/" + encodeURIComponent(input.value.toUpperCase()));
  };
  let busy = false;
  async function refresh(action = "status") {
    if (busy) return;
    busy = true;
    try {
      const session = await fetch(browser.runtime.getURL("bridge-session.json"), {cache: "no-store"});
      const {pairing} = await session.json();
      const response = await fetch("http://127.0.0.1:8766/" + action, {
        method: action === "status" ? "GET" : "POST",
        headers: {Authorization: "Bearer " + pairing}, redirect: "error",
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok && response.status !== 409) throw new Error();
      const {state, room, message, host} = await response.json();
      form.hidden = state !== "offline";
      link.hidden = !room;
      if (room) {
        link.href = "https://tetr.io/#" + encodeURIComponent(room);
        link.textContent = "Join room " + room;
      }
      output.textContent = message || "Bot is " + state + ".";
      for (const button of buttons) {
        button.hidden = button.id === "create" ? state !== "offline" :
          button.id === "start" ? state !== "ready" || host === false : state === "offline";
      }
    } catch {
      form.hidden = true;
      link.hidden = true;
      buttons.forEach(button => { button.hidden = true; });
      output.textContent = "Waiting for the local bridge. Start it from this extension’s project folder.";
    } finally { busy = false; }
  }
  buttons.forEach(button => { button.onclick = () => refresh(button.id); });
  await refresh();
  setInterval(refresh, 1000);
})();
