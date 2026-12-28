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

test("a piece above the board is read under the spawn warning's red crosses", async () => {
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
      const read = piece => {
        rect(0,0,350,330,0,0,0);
        rect(100,49,122,242,1,1,1);
        rect(101,50,120,240,0,0,0);
        // Stack a row short of the top, so the warning shows.
        for (let row=1;row<20;row++) for (let col=0;col<10;col++) if (col!==9) rect(101+12*col,50+12*row,11,11,.28,.28,.28);
        for (const [col,row,c] of piece) {
          if (c!=="cross") { rect(101+12*col,50+12*row,11,11,...c); continue; }
          // A real cross: red arms through the five probes, background between them.
          for (const [dx,dy] of [[.3,.3],[.7,.3],[.5,.5],[.3,.7],[.7,.7]])
            rect(Math.floor(100+(col+dx)*12.1)-1,Math.floor(48+(row+dy)*12.1)-1,3,3,1,.25,.25);
        }
        tetrScreenBot.observe();
        return tetrScreenBot.debug().candidates.map(c=>[c.kind,c.x,c.y]);
      };
      const O=[1,1,0], J=[0,0,1], X=[1,.25,.25];
      // An O whose top half is crossed out, one more cross beside it; a J with its corner crossed.
      // A Z (the crosses' red) with two crosses beside its top row.
      const Z=[1,.25,.25];
      return [read([[4,-1,O],[5,-1,O],[3,-2,X],[4,-2,X],[5,-2,X]]), read([[3,-1,J],[4,-1,J],[5,-1,J],[3,-2,X],[4,-2,X]]),
        read([[3,-2,Z],[4,-2,Z],[4,-1,Z],[5,-1,Z],[5,-2,"cross"],[6,-2,"cross"]]),
        // With the spawn blocked, the piece spawns over two rows of crosses.
        read([[4,-4,O],[5,-4,O],[4,-3,O],[5,-3,O],[3,-2,"cross"],[4,-2,"cross"],[5,-2,"cross"],[4,-1,"cross"],[5,-1,"cross"]])];
    });
    assert.deepEqual(reading, [[["O",4,-2]], [["J",3,-2]], [["Z",3,-2]], [["O",4,-4]]]);
  } finally {await browser.close();}
});

test("a garbage cell under attack particles of several colours still reads filled", async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {channel:"chrome"}),
    args:["--enable-unsafe-swiftshader"]
  });
  try {
    const page = await browser.newPage();
    await page.setContent('<canvas id="pixi" width="350" height="330"></canvas>');
    await page.addScriptTag({path:fileURLToPath(new URL("screen.user.js",import.meta.url))});
    const rows = await page.evaluate(()=>{
      const canvas = document.querySelector("#pixi"), gl = canvas.getContext("webgl");
      gl.enable(gl.SCISSOR_TEST);
      function rect(x,y,w,h,r,g,b) {
        gl.scissor(x,canvas.height-y-h,w,h); gl.clearColor(r,g,b,1); gl.clear(gl.COLOR_BUFFER_BIT);
      }
      rect(0,0,350,330,0,0,0);
      rect(100,49,122,242,1,1,1);
      rect(101,50,120,240,0,0,0);
      for (let row=17;row<20;row++) for (let col=0;col<9;col++) rect(101+12*col,50+12*row,11,11,.28,.28,.28);
      for (const [col,row] of [[4,1],[5,1],[4,2],[5,2]]) rect(101+12*col,50+12*row,11,11,1,1,0);
      // Three small particles (purple, blue, green) on three of the five probes of column 3, row 18.
      for (const [dx,dy,c] of [[.3,.3,[.7,0,.7]],[.7,.3,[0,0,1]],[.5,.5,[0,1,0]]])
        rect(Math.floor(100+(3+dx)*12.1)-1,Math.floor(48+(18+dy)*12.1)-1,3,3,...c);
      return tetrScreenBot.observe().board.slice(17);
    });
    assert.deepEqual(rows,[511,511,511]);
  } finally {await browser.close();}
});

test("the yellow danger sign over the board's left edge does not fill a row", async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {channel:"chrome"}),
    args:["--enable-unsafe-swiftshader"]
  });
  try {
    const page = await browser.newPage();
    await page.setContent('<canvas id="pixi" width="350" height="330"></canvas>');
    await page.addScriptTag({path:fileURLToPath(new URL("screen.user.js",import.meta.url))});
    const rows = await page.evaluate(()=>{
      const canvas = document.querySelector("#pixi"), gl = canvas.getContext("webgl");
      gl.enable(gl.SCISSOR_TEST);
      function rect(x,y,w,h,r,g,b) {
        gl.scissor(x,canvas.height-y-h,w,h); gl.clearColor(r,g,b,1); gl.clear(gl.COLOR_BUFFER_BIT);
      }
      const draw = sign => {
        rect(0,0,350,330,0,0,0);
        rect(100,49,122,242,1,1,1);
        rect(101,50,120,240,0,0,0);
        // Garbage with its hole in column 1, under a bright yellow sign from left of the board.
        for (let row=17;row<20;row++) for (let col=1;col<10;col++) rect(101+12*col,50+12*row,11,11,.28,.28,.28);
        for (const [col,row] of [[4,1],[5,1],[4,2],[5,2]]) rect(101+12*col,50+12*row,11,11,1,1,0);
        if (sign) rect(88,50+12*17,32,24,1,.85,0);
        return tetrScreenBot.observe();
      };
      draw(false);
      return draw(true)?.board.slice(17);
    });
    // Under the sign columns 1-2 read as planned: with no plan, empty. Before, column 1 read as
    // an O and the rows as full. The bottom row is next to the sign, not under it: its garbage
    // in column 2 shows, and was once taken as empty too.
    assert.deepEqual(rows,[1020,1020,1022]);
  } finally {await browser.close();}
});

test("of two boards the same size the left one is read (1v1), even when the right one dips lower", async () => {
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
      rect(0,0,350,330,0,0,0);
      // Ours with an O; the opponent's three pixels lower with a T.
      for (const [x,dy,piece,c] of [[20,0,[[4,1],[5,1],[4,2],[5,2]],[1,1,0]],[190,3,[[4,1],[3,2],[4,2],[5,2]],[.8,0,.75]]]) {
        rect(x,49+dy,122,242,1,1,1);
        rect(x+1,50+dy,120,240,0,0,0);
        for (const [col,row] of piece) rect(x+1+12*col,50+dy+12*row,11,11,...c);
      }
      // Anti-aliasing: our right border two pixels wide just above the bottom, where edges are measured.
      rect(140,280,1,10,1,1,1);
      // The opponent has three garbage rows and two lines due in the meter left of its board.
      rect(191,53+12*17,120,35,.28,.28,.28);
      rect(184,53+12*18,4,24,.5,0,0);
      tetrScreenBot.observe();
      return {...tetrScreenBot.debug(), versus: tetrScreenBot.state.versus, rival: tetrScreenBot.state.rival};
    });
    assert.equal(reading?.geometry.x, 20);
    assert.equal(reading.candidates[0]?.kind, "O");
    assert.equal(reading.versus, true);
    assert.deepEqual(reading.rival, {height: 3, incoming: 2, ready: 2});
  } finally {await browser.close();}
});

test("after a results screen the next game's board is found again, even a smaller one elsewhere", async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {channel:"chrome"}),
    args:["--enable-unsafe-swiftshader"]
  });
  try {
    const page = await browser.newPage();
    await page.setContent('<canvas id="pixi" width="350" height="330"></canvas>');
    await page.addScriptTag({path:fileURLToPath(new URL("screen.user.js",import.meta.url))});
    const geometry = await page.evaluate(()=>{
      let now = 0;
      performance.now = () => now;
      const canvas = document.querySelector("#pixi"), gl = canvas.getContext("webgl");
      gl.enable(gl.SCISSOR_TEST);
      function rect(x,y,w,h,r,g,b) {
        gl.scissor(x,canvas.height-y-h,w,h); gl.clearColor(r,g,b,1); gl.clear(gl.COLOR_BUFFER_BIT);
      }
      const board = (x,y,cell) => {
        rect(0,0,350,330,0,0,0);
        rect(x-1,y-1,10*cell+2,20*cell+2,1,1,1);
        rect(x,y,10*cell,20*cell,0,0,0);
        for (const [col,row] of [[4,1],[5,1],[4,2],[5,2]]) rect(x+cell*col,y+cell*row,cell-1,cell-1,1,1,0);
      };
      board(100,50,12);
      tetrScreenBot.observe();
      tetrScreenBot.state.b2b = 3;
      // Results screen: no board for five seconds.
      rect(0,0,350,330,0,0,0);
      for (; now < 5000; now += 100) tetrScreenBot.observe();
      board(30,60,10);
      for (; now < 7000; now += 100) tetrScreenBot.observe();
      return [tetrScreenBot.debug().geometry, tetrScreenBot.state.b2b];
    });
    assert.deepEqual(geometry, [{x:29,right:130,bottom:260,cell:10.1}, 0]);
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
      // A cancel flashes the bottom cell cyan: the lines above it still count.
      rect(96,Math.round(290-12.1),6,12,0,1,.8);
      const first = tetrScreenBot.observe();
      // A frame colour the reader does not know keeps the board it already found.
      rect(20,49,83,256,.5,.2,.9); rect(223,49,69,256,.5,.2,.9); rect(103,290,120,15,.5,.2,.9);
      return tetrScreenBot.observe()?.active.kind===first?.active.kind && first;
    });
    assert.deepEqual(reading?.active && [reading.active.kind,reading.active.y,reading.hold,reading.queue,reading.incoming,reading.ready],
      ["T",-2,"","IO",4,2]);
    assert.ok(reading.board.every(row=>!row));
  } finally {await browser.close();}
});

test("reads a large Quick Play board with angled corners, not the small spectated one beside it", async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {channel:"chrome"}),
    args:["--enable-unsafe-swiftshader"]
  });
  try {
    const page = await browser.newPage();
    await page.setContent('<canvas id="pixi" width="1160" height="1040"></canvas>');
    await page.addScriptTag({path:fileURLToPath(new URL("screen.user.js",import.meta.url))});
    const reading = await page.evaluate(()=>{
      const canvas = document.querySelector("#pixi"), gl = canvas.getContext("webgl");
      gl.enable(gl.SCISSOR_TEST);
      function rect(x,y,w,h,r,g,b) {
        gl.scissor(x,canvas.height-y-h,w,h); gl.clearColor(r,g,b,1); gl.clear(gl.COLOR_BUFFER_BIT);
      }
      // Proportions and colours measured from a real floor 1 board with 41px cells; left and
      // top are the board's inner corner.
      const O=[[0,0],[1,0],[0,1],[1,1]], frame=[.79,.45,.28];
      const draw = (left,top,cell) => {
        const at=(col,row,w,h,c)=>rect(Math.round(left+col*cell),Math.round(top+row*cell),Math.round(w*cell),Math.round(h*cell),...c);
        at(-7,0,7,4.5,frame); at(-6.5,1.14,5.2,2.8,[0,0,0]);         // hold
        at(10,0,6.2,16.4,frame); at(10.5,1.14,5.1,14.8,[0,0,0]);     // next
        at(-1.4,0,11.9,20.5,frame);
        at(-.85,0,.65,20,[0,0,0]);                                   // garbage meter
        at(0,0,10,20,[.06,.03,.02]);
        const cut=Math.round(.28*cell), bottom=top+20*cell;
        for (let i=0;i<cut;i++) {                                    // angled bottom corners
          rect(left,bottom-1-i,cut-i,1,...frame); rect(left+10*cell-cut+i,bottom-1-i,cut-i,1,...frame);
        }
        const tile=(col,row,c)=>at(col,row,.97,.97,c);
        return tile;
      };
      rect(0,0,1160,1040,.45,.18,.16);
      const mini=draw(100,450,13);
      for (const [a,b] of O) mini(4+a,3+b,[1,1,0]);
      const ours=draw(438,93,41);
      for (const a of [0,1,2,3]) ours(3+a,15,[.43,.96,.7]);
      [[.79,.72,.33],[.64,.29,.65],[.6,.77,.29],[.72,.29,.31],[.33,.29,.65]].forEach((c,i)=>{
        for (const [a,b] of O) ours(12+a,1.57+3*i+b,c);
      });
      const s=tetrScreenBot.observe();
      return s && {cell:tetrScreenBot.debug().geometry.cell,active:[s.active.kind,s.active.x,s.active.y],
        hold:s.hold,queue:s.queue,filled:s.board.filter(Boolean).length};
    });
    assert.ok(reading, "no board or piece read");
    assert.ok(Math.abs(reading.cell-41)<.5, String(reading.cell));
    assert.deepEqual([reading.active,reading.hold,reading.queue,reading.filled],[["I",3,15],"","OTSZJ",0]);
  } finally {await browser.close();}
});

test("bright background art above the board does not hide a piece in the top row", async () => {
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
      const read = piece => {
        rect(0,0,350,330,0,0,0);
        rect(100,49,122,242,1,.55,.08);
        rect(101,50,120,240,0,0,0);
        // Gold and orange art over columns 1-3 of the row above the board.
        rect(113,36,12,13,.9,.75,.12); rect(125,36,12,13,.9,.45,.12); rect(137,36,12,13,.9,.75,.12);
        for (const [col,row] of piece) rect(101+12*col,50+12*row,11,11,.9,.75,.12);
        const s=tetrScreenBot.observe();
        return s && [s.active.kind,s.active.x,s.active.y,s.board.filter(Boolean).length];
      };
      return [read([[0,0],[1,0],[0,1],[1,1]]), read([[4,3],[5,3],[4,4],[5,4]])];
    });
    assert.deepEqual(reading, [["O",0,0,0],["O",4,3,0]]);
  } finally {await browser.close();}
});

test("a predicted stack that garbage pushed up does not turn a locked piece into the one in play", async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {channel:"chrome"}),
    args:["--enable-unsafe-swiftshader"]
  });
  try {
    const page = await browser.newPage();
    await page.setContent('<canvas id="pixi" width="350" height="330"></canvas>');
    await page.addScriptTag({path:fileURLToPath(new URL("screen.user.js",import.meta.url))});
    const reads = await page.evaluate(()=>{
      const canvas = document.querySelector("#pixi"), gl = canvas.getContext("webgl");
      gl.enable(gl.SCISSOR_TEST);
      function rect(x,y,w,h,r,g,b) {
        gl.scissor(x,canvas.height-y-h,w,h); gl.clearColor(r,g,b,1); gl.clear(gl.COLOR_BUFFER_BIT);
      }
      const tile=(col,row,c)=>rect(Math.round(103+12.1*col),Math.round(48+12.1*row),11,11,...c);
      rect(0,0,350,330,.45,.18,.16);
      rect(20,49,272,256,.675,.46,.365);
      rect(103,50,120,240,0,0,0);
      rect(24,63,62,33,0,0,0);
      rect(229,63,60,177,0,0,0);
      const row=bits=>bits.split("").map(c=>c==="#" ? 1 : 0);
      // Two garbage rows rose under a locked T; the next piece is still hidden in its spawn delay.
      for (const [y,bits] of [[18,"#.########"],[19,".#########"]]) row(bits).forEach((b,x)=>b && tile(x,y,[.3,.3,.3]));
      for (const [a,b] of [[1,16],[0,17],[1,17],[2,17]]) tile(a,b,[.8,0,.75]);
      tetrScreenBot.observe();
      // The stack as predicted before the garbage: the T two rows lower.
      const predicted=Array(20).fill(0); predicted[18]=0b10; predicted[19]=0b111;
      return [tetrScreenBot.observe()?.active.kind ?? null, tetrScreenBot.observe(predicted)?.active.kind ?? null];
    });
    assert.deepEqual(reads, [null, null]);
  } finally {await browser.close();}
});

test("fatigue's permanent lines are read as a raised floor, not as an empty row", async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {channel:"chrome"}),
    args:["--enable-unsafe-swiftshader"]
  });
  try {
    const page = await browser.newPage();
    await page.setContent('<canvas id="pixi" width="350" height="330"></canvas>');
    await page.addScriptTag({path:fileURLToPath(new URL("screen.user.js",import.meta.url))});
    const s = await page.evaluate(()=>{
      const canvas = document.querySelector("#pixi"), gl = canvas.getContext("webgl");
      gl.enable(gl.SCISSOR_TEST);
      function rect(x,y,w,h,r,g,b) {
        gl.scissor(x,canvas.height-y-h,w,h); gl.clearColor(r,g,b,1); gl.clear(gl.COLOR_BUFFER_BIT);
      }
      const tile=(col,row,c)=>rect(Math.round(103+12.1*col),Math.round(48+12.1*row),11,11,...c);
      rect(0,0,350,330,.45,.18,.16);
      rect(20,49,272,256,.675,.46,.365);
      rect(103,50,120,240,0,0,0);
      rect(24,63,62,33,0,0,0);
      rect(229,63,60,177,0,0,0);
      // Two permanent lines, a garbage row with its hole in column 6, and an O falling.
      for (let x=0;x<10;x++) { tile(x,19,[.13,.13,.13]); tile(x,18,[.13,.13,.13]); if (x!==6) tile(x,17,[.28,.28,.28]); }
      for (const [a,b] of [[4,5],[5,5],[4,6],[5,6]]) tile(a,b,[.9,.8,.2]);
      return tetrScreenBot.observe();
    });
    assert.equal(s.floor, 2);
    assert.equal(s.active.kind, "O");
    assert.equal(s.active.y, 7);
    assert.deepEqual(s.board.slice(18), [0, 0b1110111111]);
  } finally {await browser.close();}
});

test("soft drop is let go when garbage rising under the stack leaves the planned row out of reach", async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {channel:"chrome"}),
    args:["--enable-unsafe-swiftshader"]
  });
  try {
    const page = await browser.newPage();
    await page.setContent('<canvas id="pixi" tabindex="0" width="350" height="330"></canvas>');
    await page.addInitScript(() => { Math.random = () => 0.99; });
    await page.addScriptTag({content:"Math.random = () => 0.99;"});
    await page.addScriptTag({path:fileURLToPath(new URL("screen.user.js",import.meta.url))});
    const held = await page.evaluate(async ()=>{
      const c=document.querySelector("#pixi"), gl=c.getContext("webgl");
      gl.enable(gl.SCISSOR_TEST);
      const rect=(x,y,w,h,r,g,b)=>{ gl.scissor(x,c.height-y-h,w,h); gl.clearColor(r,g,b,1); gl.clear(gl.COLOR_BUFFER_BIT); };
      // An overhang over column 2: the best place for the O is tucked under it, which takes a
      // soft drop and a shift. Garbage rises as soon as down is pressed.
      const rows=["..........","..........","..........","..........","..........","..........","..........",
        "..........","..........","..........","..........","..........","..........","..........","..........",
        "..........","##........","#...######","#...######","#########."];
      const stack=rows.map(r=>[...r].map(ch=>ch==="#"?"G":""));
      let x=4,y=0,down=-1,frames=0,rose=false;
      (function count(){ frames++; requestAnimationFrame(count); })();
      const fits=(xx,yy)=>[[0,0],[1,0],[0,1],[1,1]].every(([a,b])=>xx+a>=0 && xx+a<10 && yy+b<20 && !stack[yy+b][xx+a]);
      const draw=()=>{
        rect(0,0,350,330,0,0,0); rect(100,49,122,242,1,1,1); rect(101,50,120,240,0,0,0);
        const tile=(xx,yy,col)=>rect(101+12*xx,50+12*yy,11,11,...col);
        stack.forEach((row,yy)=>row.forEach((k,xx)=>{ if (k) tile(xx,yy,[.6,.6,.6]); }));
        for (const [a,b] of [[0,0],[1,0],[0,1],[1,1]]) tile(x+a,y+b,[1,1,0]);
        for (let i=0;i<3;i++) for (const [a,b] of [[0,0],[1,0],[0,1],[1,1]]) tile(11+a,2+i*3+b,[1,1,0]);
      };
      window.result=null;
      for (const type of ["keydown","keyup"]) c.addEventListener(type,e=>{
        if (e.code==="ArrowDown" && type==="keydown") {
          down=frames;
          if (!rose) { rose=true; stack.shift(); const g=Array(10).fill("G"); g[9]=""; stack.push(g); }
          while (fits(x,y+1)) y++;
        }
        if (e.code==="ArrowDown" && type==="keyup") window.result=frames-down;
        if (type!=="keydown") return;
        if (e.code==="ArrowLeft" && fits(x-1,y)) x--;
        if (e.code==="ArrowRight" && fits(x+1,y)) x++;
        draw();
      });
      draw(); c.focus();
      tetrScreenBot.start();
      for (let i=0;i<300 && window.result===null;i++) await new Promise(r=>setTimeout(r,20));
      tetrScreenBot.stop();
      return window.result;
    });
    // Before, down stayed held for 600 frames (10 s) waiting for a row the piece could not reach.
    assert.ok(held!==null && held<30, String(held));
  } finally {await browser.close();}
});

test("an effect drawn over the board is not taken for cells of the stack", async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {channel:"chrome"}),
    args:["--enable-unsafe-swiftshader"]
  });
  try {
    const page = await browser.newPage();
    await page.setContent('<canvas id="pixi" tabindex="0" width="350" height="330"></canvas>');
    await page.addScriptTag({content:"Math.random = () => 0.99;"});
    await page.addScriptTag({path:fileURLToPath(new URL("screen.user.js",import.meta.url))});
    const result = await page.evaluate(async ()=>{
      const c=document.querySelector("#pixi"), gl=c.getContext("webgl");
      gl.enable(gl.SCISSOR_TEST);
      const rect=(x,y,w,h,r,g,b)=>{ gl.scissor(x,c.height-y-h,w,h); gl.clearColor(r,g,b,1); gl.clear(gl.COLOR_BUFFER_BIT); };
      // O pieces on an empty board; from the first drop on, a pale number covers two empty
      // cells in the bottom row, at the far side from the piece that landed.
      const stack=Array.from({length:20},()=>Array(10).fill(false)), O=[[0,0],[1,0],[0,1],[1,1]];
      let x=4, y=0, drops=0, effect=-1, queue=["I","T","L","J","S"];
      const fits=(xx,yy)=>O.every(([a,b])=>xx+a>=0 && xx+a<10 && yy+b<20 && !stack[yy+b][xx+a]);
      const draw=()=>{
        rect(0,0,350,330,0,0,0); rect(100,49,122,242,1,1,1); rect(101,50,120,240,0,0,0);
        const tile=(xx,yy,col)=>rect(101+12*xx,50+12*yy,11,11,...col);
        stack.forEach((row,yy)=>row.forEach((k,xx)=>{ if (k) tile(xx,yy,[.6,.6,.6]); }));
        for (const [a,b] of O) tile(x+a,y+b,[1,1,0]);
        for (let i=0;i<5;i++) for (const [a,b] of O) tile(11+a,2+i*3+b,[1,1,0]);
        if (effect>=0) for (const a of [0,1]) tile(effect+a,19,[.45,.95,1]);
      };
      c.addEventListener("keydown",e=>{
        if (e.code==="ArrowLeft" && fits(x-1,y)) x--;
        if (e.code==="ArrowRight" && fits(x+1,y)) x++;
        if (e.code==="Space") {
          while (fits(x,y+1)) y++;
          for (const [a,b] of O) stack[y+b][x+a]=true;
          effect=x<5 ? 7 : 1; x=4; y=0; drops++;
        }
        draw();
      });
      draw(); c.focus();
      tetrScreenBot.start();
      for (let i=0;i<300 && drops<2;i++) await new Promise(r=>setTimeout(r,20));
      const {effects,drifts}=tetrScreenBot.state;
      tetrScreenBot.stop();
      return {drops,effects,drifts};
    });
    assert.deepEqual(result,{drops:2,effects:1,drifts:0});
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
    assert.match(await page.locator("output").innerText(), /^tetr\.py\s+v[\d.]+$/);
    await page.keyboard.press("Backquote");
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
