import assert from "node:assert/strict";
import test from "node:test";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";

test("recognizes white and orange WebGL board borders", async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {channel:"chrome"}),
    args:["--enable-unsafe-swiftshader"]
  });
  try {
    for (const border of [[1,1,1], [1,.55,.08]]) {
      const page = await browser.newPage();
      await page.setContent('<canvas id="pixi" width="350" height="330"></canvas>');
      await page.addScriptTag({path:fileURLToPath(new URL("screen.user.js",import.meta.url))});
      const reading = await page.evaluate(border=>{
        const canvas = document.querySelector("#pixi"), gl = canvas.getContext("webgl");
        gl.enable(gl.SCISSOR_TEST);
        function rect(x,y,w,h,r,g,b) {
          gl.scissor(x,canvas.height-y-h,w,h);
          gl.clearColor(r,g,b,1);
          gl.clear(gl.COLOR_BUFFER_BIT);
        }
        for (const x of [100,102]) {
          rect(0,0,350,330,0,0,0);
          rect(x,49,122,242,...border);
          rect(x+1,50,120,240,0,0,0);
          for (const [col,row] of [[4,1],[5,1],[4,2],[5,2]]) {
            rect(x+1+12*col,50+12*row,11,11,1,1,0);
          }
          tetrScreenBot.observe();
        }
        return tetrScreenBot.debug();
      },border);
      assert.equal(reading?.candidates[0]?.kind,"O");
      assert.deepEqual(reading.geometry,{x:102,right:223,bottom:290,cell:12.1});
      await page.close();
    }
  } finally {await browser.close();}
});

test("a bumped board is read where it settles, not on the name plate frame below it", async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {channel:"chrome"}),
    args:["--enable-unsafe-swiftshader"]
  });
  try {
    const page = await browser.newPage();
    await page.setContent('<canvas id="pixi" width="350" height="330"></canvas>');
    await page.addScriptTag({path:fileURLToPath(new URL("screen.user.js",import.meta.url))});
    const bottoms = await page.evaluate(()=>{
      const canvas = document.querySelector("#pixi"), gl = canvas.getContext("webgl");
      gl.enable(gl.SCISSOR_TEST);
      function rect(x,y,w,h,r,g,b) {
        gl.scissor(x,canvas.height-y-h,w,h); gl.clearColor(r,g,b,1); gl.clear(gl.COLOR_BUFFER_BIT);
      }
      // From the bump on, the uprights run on to a name plate frame 12px below the board,
      // dark in between: the full scan found the board before that frame showed.
      const draw = (dy, plate, frame=[1,1,1]) => {
        rect(0,0,350,330,0,0,0);
        rect(100,49+dy,122,plate ? 254 : 242,...frame);
        rect(101,50+dy,120,240,0,0,0);
        if (plate) rect(101,291+dy,120,11,0,0,0);
        for (const [col,row] of [[4,1],[5,1],[4,2],[5,2]]) rect(101+12*col,50+dy+12*row,11,11,1,1,0);
        tetrScreenBot.observe();
        return tetrScreenBot.debug().geometry.bottom;
      };
      // Last, the frame turns a colour the reader does not know: nothing confirms the board.
      return [draw(0,false), draw(12,true), draw(0,true), draw(12,true), draw(0,true,[.34,.35,.5])];
    });
    assert.deepEqual(bottoms,[290,302,290,302,290]);
  } finally {await browser.close();}
});

test("reads Quick Play: orange frame around hold and queue, red wall above the board", async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {channel:"chrome"}),
    args:["--enable-unsafe-swiftshader"]
  });
  try {
    const page = await browser.newPage();
    await page.setContent('<canvas id="pixi" width="350" height="330"></canvas>');
    await page.addScriptTag({path:fileURLToPath(new URL("screen.user.js",import.meta.url))});
    const reading = await page.evaluate(()=>{
      const canvas = document.querySelector("#pixi"), gl = canvas.getContext("webgl");
      gl.enable(gl.SCISSOR_TEST);
      function rect(x,y,w,h,r,g,b) {
        gl.scissor(x,canvas.height-y-h,w,h); gl.clearColor(r,g,b,1); gl.clear(gl.COLOR_BUFFER_BIT);
      }
      const tile=(col,row,c)=>rect(Math.round(103+12.1*col),Math.round(48+12.1*row),11,11,...c);
      rect(0,0,350,330,.45,.18,.16);            // saturated brick wall
      rect(20,49,272,256,.675,.46,.365);        // frame as tinted on floor 3, thick at the bottom
      rect(103,50,120,240,0,0,0);               // board
      rect(24,63,62,33,0,0,0);                  // hold box below its header band
      rect(229,63,60,177,0,0,0);                // next box below its header band
      rect(102,312,122,3,1,.7,0);               // flashing bar under the board
      for (const [a,b] of [[1,0],[0,1],[1,1],[2,1]]) tile(3+a,-2+b,[.8,0,.75]);
      for (const a of [0,1,2,3]) tile(11+a,2,[0,1,.7]);
      for (const [a,b] of [[0,0],[1,0],[0,1],[1,1]]) tile(12+a,5+b,[1,1,0]);
      tile(6,9,[.76,.45,.25]);                  // control hint icon over the empty board
      // Incoming garbage in the left meter, colours as measured: 3 lines due (red) under 2
      // still on their way (yellow).
      rect(96,Math.round(290-3*12.1),6,36,.34,.055,.02);
      rect(96,Math.round(290-5*12.1),6,23,.31,.27,.04);
      const first = tetrScreenBot.observe();
      // A frame colour the reader does not know keeps the board it already found.
      rect(20,49,83,256,.5,.2,.9); rect(223,49,69,256,.5,.2,.9); rect(103,290,120,15,.5,.2,.9);
      return tetrScreenBot.observe()?.active.kind===first?.active.kind && first;
    });
    assert.deepEqual(reading?.active && [reading.active.kind,reading.active.y,reading.hold,reading.queue,reading.incoming,reading.ready],
      ["T",-2,"","IO",5,3]);
    assert.ok(reading.board.every(row=>!row));
  } finally {await browser.close();}
});

test("document-start WebGL capture, fixed default bindings and verified keyboard placements over CDP", async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {channel:"chrome"}),
    args:["--remote-debugging-port=9222","--remote-debugging-address=127.0.0.1","--enable-unsafe-swiftshader"]
  });
  try {
    const cdp = await chromium.connectOverCDP("http://127.0.0.1:9222");
    const context = cdp.contexts()[0];
    // Pinned so no deliberate "human" mistaps or misplacements change the keys.
    await context.addInitScript(() => { Math.random = () => 0.99; });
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
      // Hues match the default skin the reader is tuned to.
      const colors={O:[1,1,0],I:[0,1,.7],T:[.8,0,.75]};
      let active="T",queue=["I","O","T"],held="",x=4,y=1,shape=pieces.T;
      // Four-deep well rewards holding for I, rotating, and moving to column 0.
      const stack=Array.from({length:20},(_,y)=>Array(10).fill(y>=16?"G":""));
      stack.forEach(row=>row[0]="");
      window.events=[];
      let frames=0;
      (function count() {frames++; requestAnimationFrame(count);})();
      function draw() {
        rect(0,0,350,330,0,0,0);
        rect(100,49,122,242,1,1,1);
        rect(101,50,120,240,0,0,0);
        function tile(xx,yy,k) {rect(101+12*xx,50+12*yy,11,11,...(colors[k] || [.6,.6,.6]));}
        stack.forEach((row,y)=>row.forEach((k,x)=>{if(k) tile(x,y,k);}));
        shape.forEach(([a,b])=>tile(x+a,y+b,active));
        function preview(k,x,y) {pieces[k]?.forEach(([a,b])=>tile(x+a,y+b,k));}
        // Box interiors start below the HOLD/NEXT header, as in TETR.IO.
        preview(held,-4.5,2);
        queue.forEach((k,i)=>preview(k,11,2+i*3));
      }
      function spawn(k) {active=k; shape=pieces[k]; x=4; y=1;}
      const land=()=>{ while(shape.every(([a,b])=>y+b+1<20 && !stack[y+b+1][x+a])) y++; };
      for (const type of ["keydown","keyup"]) c.addEventListener(type,e=>{
        if (e.isTrusted) return;
        window.events.push([type,e.key,e.code,e.keyCode,frames]);
        if (type==="keyup") return;
        if(e.code==="KeyC") {const old=held; held=active; spawn(old || queue.shift());}
        if(e.code==="ArrowLeft") x--;
        // Garbage rises under the stack mid-move, keeping the well in column 0.
        if(e.code==="ArrowLeft" && !window.rose) {
          window.rose=true; stack.shift(); const g=Array(10).fill("G"); g[0]=""; stack.push(g);
        }
        if(e.code==="ArrowRight") x++;
        if(e.code==="ArrowUp" || e.code==="KeyZ") {
          const p=shape.map(([a,b])=>e.code==="ArrowUp"?[-b,a]:[b,-a]);
          shape=p.map(([a,b])=>[a-Math.min(...p.map(v=>v[0])),b-Math.min(...p.map(v=>v[1]))]);
        }
        if(e.code==="ArrowDown") land();
        if(e.code==="Space") {
          land();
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
    // The fake game turns pieces around their corner, not by SRS, so a turn can miss; the
    // garbage that rose mid-move must not.
    assert.ok(!state.missed["Piece locked or changed mid-move"],JSON.stringify(state.missed));
    const first=events.filter(e=>e[0]==="keydown").map(e=>e[2]);
    // Hold for the I, then one rotation and four shifts in either order, then the drop.
    assert.equal(first[0],"KeyC");
    assert.deepEqual(first.slice(1,6).sort(),["ArrowLeft","ArrowLeft","ArrowLeft","ArrowLeft","ArrowUp"]);
    assert.equal(first[6],"Space");
    for (let i=0;i+1<events.length;i+=2) {
      assert.equal(events[i+1][0],"keyup");
      assert.deepEqual(events[i].slice(1,4),events[i+1].slice(1,4));
      const expected={KeyC:["c",67],ArrowUp:["ArrowUp",38],ArrowLeft:["ArrowLeft",37],
        ArrowRight:["ArrowRight",39],KeyZ:["z",90],Space:[" ",32],ArrowDown:["ArrowDown",40]};
      assert.deepEqual([events[i][1],events[i][3]],expected[events[i][2]]);
      // Each key stays down across a rendered frame, so the game loop sees it once.
      assert.ok(events[i+1][4]>events[i][4]);
    }
    await page.screenshot(process.env.TETR_SCREENSHOT ? {path:process.env.TETR_SCREENSHOT} : {});
  } finally {await browser.close();}
});
