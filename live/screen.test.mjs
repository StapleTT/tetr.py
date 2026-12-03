import assert from "node:assert/strict";
import test from "node:test";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";

test("document-start WebGL capture, fixed default bindings and verified keyboard placements over CDP", async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {channel:"chrome"}),
    args:["--remote-debugging-port=9222","--remote-debugging-address=127.0.0.1","--enable-unsafe-swiftshader"]
  });
  try {
    const cdp = await chromium.connectOverCDP("http://127.0.0.1:9222");
    const context = cdp.contexts()[0];
    await context.addInitScript({path:fileURLToPath(new URL("screen.user.js",import.meta.url))});
    await context.addInitScript(() => localStorage.setItem("tetrScreenKeys", JSON.stringify(
      Object.fromEntries(["cw","ccw","left","right","hold","drop"].map(k=>[k,["p","KeyP",80]]))
    )));
    const page = await context.newPage();
    await page.route("https://screen.test/**",route=>route.fulfill({contentType:"text/html",body:
      '<canvas id="pixi" tabindex="0" width="350" height="330"></canvas>'}));
    await page.goto("https://screen.test/");
    await page.evaluate(()=>{
      const c=document.querySelector("#pixi"), gl=c.getContext("webgl");
      if (!gl.getContextAttributes().preserveDrawingBuffer) throw Error("WebGL buffer cleared");
      gl.enable(gl.SCISSOR_TEST);
      function rect(x,y,w,h,r,g,b) {
        gl.scissor(x,c.height-y-h,w,h); gl.clearColor(r,g,b,1); gl.clear(gl.COLOR_BUFFER_BIT);
      }
      const pieces={O:[[0,0],[1,0],[0,1],[1,1]],I:[[0,0],[1,0],[2,0],[3,0]],T:[[1,0],[0,1],[1,1],[2,1]]};
      const colors={O:[1,1,0],I:[0,1,1],T:[.7,0,1]};
      let active="T",queue=["I","O","T"],held="",x=4,shape=pieces.T;
      // Four-deep well rewards holding for I, rotating, and moving to column 0.
      const stack=Array.from({length:20},(_,y)=>Array(10).fill(y>=16?"G":""));
      stack.forEach(row=>row[0]="");
      window.events=[];
      function draw() {
        rect(0,0,350,330,0,0,0);
        rect(100,49,122,242,1,1,1);
        rect(101,50,120,240,0,0,0);
        function tile(xx,yy,k) {rect(101+12*xx,50+12*yy,11,11,...(colors[k] || [.6,.6,.6]));}
        stack.forEach((row,y)=>row.forEach((k,x)=>{if(k) tile(x,y,k);}));
        shape.forEach(([a,b])=>tile(x+a,1+b,active));
        function preview(k,x,y) {pieces[k]?.forEach(([a,b])=>tile(x+a,y+b,k));}
        preview(held,-4,0);
        queue.forEach((k,i)=>preview(k,11,i*3));
      }
      function spawn(k) {active=k; shape=pieces[k]; x=4;}
      for (const type of ["keydown","keyup"]) c.addEventListener(type,e=>{
        if (e.isTrusted) return;
        window.events.push([type,e.key,e.code,e.keyCode,performance.now()]);
        if (type==="keyup") return;
        if(e.code==="KeyC") {const old=held; held=active; spawn(old || queue.shift());}
        if(e.code==="ArrowLeft") x--;
        if(e.code==="ArrowRight") x++;
        if(e.code==="ArrowUp" || e.code==="KeyZ") {
          const p=shape.map(([a,b])=>e.code==="ArrowUp"?[-b,a]:[b,-a]);
          shape=p.map(([a,b])=>[a-Math.min(...p.map(v=>v[0])),b-Math.min(...p.map(v=>v[1]))]);
        }
        if(e.code==="Space") {
          let y=1;
          while(shape.every(([a,b])=>y+b+1<20 && !stack[y+b+1][x+a])) y++;
          shape.forEach(([a,b])=>stack[y+b][x+a]=active);
          const kept=stack.filter(row=>row.includes(""));
          while(kept.length<20) kept.unshift(Array(10).fill(""));
          stack.splice(0,20,...kept);
          spawn(queue.shift()); queue.push("O");
        }
        draw();
      });
      draw(); c.focus();
    });
    await page.keyboard.press("F9");
    assert.match(await page.locator("output").innerText(), /ready - F8 starts/);
    await page.keyboard.press("F8");
    await page.waitForFunction(()=>tetrScreenBot.state.turns>=2 || !tetrScreenBot.state.running);
    const {state,events}=await page.evaluate(()=>{
      tetrScreenBot.stop(tetrScreenBot.state.message);
      return {state:tetrScreenBot.state,events:window.events};
    });
    assert.ok(state.turns>=2,state.message);
    assert.equal(state.drifts,0);
    const first=events.filter(e=>e[0]==="keydown").map(e=>e[2]);
    assert.deepEqual(first.slice(0,7),["KeyC","ArrowUp","ArrowLeft","ArrowLeft","ArrowLeft","ArrowLeft","Space"]);
    for (let i=0;i+1<events.length;i+=2) {
      assert.equal(events[i+1][0],"keyup");
      assert.deepEqual(events[i].slice(1,4),events[i+1].slice(1,4));
      const expected={KeyC:["c",67],ArrowUp:["ArrowUp",38],ArrowLeft:["ArrowLeft",37],
        ArrowRight:["ArrowRight",39],KeyZ:["z",90],Space:[" ",32]};
      assert.deepEqual([events[i][1],events[i][3]],expected[events[i][2]]);
      assert.ok(events[i+1][4]-events[i][4]>=17);
    }
    await page.screenshot(process.env.TETR_SCREENSHOT ? {path:process.env.TETR_SCREENSHOT} : {});
  } finally {await browser.close();}
});
