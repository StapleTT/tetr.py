// ==UserScript==
// @name         TETR.IO screen player
// @namespace    tetr.py
// @version      2.88
// @match        https://tetr.io/*
// @run-at       document-start
// @grant        none
// @sandbox      raw
// @noframes
// ==/UserScript==
(() => {
  "use strict";
  if (window.tetrScreenBot) return;
  // The game's own WebGL context is kept so pixels can be read straight from it.
  const contexts = new WeakMap();
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, options, ...rest) {
    const webgl = ["webgl", "webgl2", "experimental-webgl"].includes(type);
    if (webgl) options = {...options, preserveDrawingBuffer: true};
    const context = original.call(this, type, options, ...rest);
    if (webgl && context) contexts.set(this, context);
    return context;
  };
  const keys = {
    cw: ["ArrowUp", "ArrowUp", 38], ccw: ["z", "KeyZ", 90],
    left: ["ArrowLeft", "ArrowLeft", 37], right: ["ArrowRight", "ArrowRight", 39],
    hold: ["c", "KeyC", 67], drop: [" ", "Space", 32],
    down: ["ArrowDown", "ArrowDown", 40]
  };
  // Shown in the panel; keep in step with @version above.
  const VERSION = "2.88";
  const state = {running: false, message: "Ready", turns: 0, observed: null, predicted: null, drifts: 0, combo: -1, b2b: 0};
  let frame, geometry, panel, generation = 0, buffer = new Uint8Array(0);
  let readingIssue, debugInfo, lastScan=-Infinity, lostSince=0, pieceless=0, home, fullSince=0, rival, rivalFound, rivalAt=-Infinity;
  // The panel shows only the name and version; \ opens what the bot is doing right now,
  // so a screen recording shows where it spends its time.
  let doing = "", details = false;
  // TETR.IO's own menu block: its HUN and PFW faces, #181c27 with lit top and shaded bottom edges.
  const PANEL = "position:fixed;bottom:8px;left:8px;z-index:2147483647;pointer-events:none;box-sizing:border-box;max-width:min(46em,calc(100vw - 16px));" +
    "background:#181c27;border-top:3px solid #283145;border-bottom:3px solid #0f1117;border-radius:3px;padding:5px 10px 6px;color:#dee3fc;font:12px/1.45 PFW,ui-monospace,monospace";
  function message(value, now = doing) {
    state.message = value; doing = now;
    if (!panel) {
      panel = document.createElement("output");
      panel.style.cssText = PANEL;
      document.documentElement.append(panel);
    }
    const line = (text, css) => Object.assign(document.createElement("div"), {textContent: text, style: css});
    const head = line("", "display:flex;align-items:baseline;gap:.6em;white-space:nowrap");
    head.append(line("tetr.py", "font:16px HUN,sans-serif;letter-spacing:.02em"), line("v" + VERSION, "color:#7a91c8"));
    panel.replaceChildren(head);
    if (!details) return;
    const [status, ...rest] = value.split("\n");
    panel.append(line(status + (doing ? " · " + doing : ""), "margin-top:4px;color:#dee3fc"));
    for (const text of rest) panel.append(line(text, "color:#7a91c8"));
    panel.append(line((state.running ? "` stop" : "` start") + "   \\ hide", "margin-top:4px;padding-top:4px;border-top:1px solid #283145;color:#7a91c8;white-space:pre"));
  }
  const phase = now => message(state.message, now);
  if (document.body) message(state.message);
  else document.addEventListener("DOMContentLoaded",()=>message(state.message),{once:true});
  // Thousands of samples per frame share one array, so reading allocates nothing and
  // never triggers the garbage-collector pauses that showed up as periodic stutter.
  const scratch = new Float64Array(3);
  function pixel(x, y) {
    x = Math.floor(x)-frame.ox; y = Math.floor(y)-frame.oy;
    if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) { scratch.fill(0); return scratch; }
    // WebGL rows run bottom-up; premultiplied colour is divided back out like a 2D canvas does.
    const d = frame.data, i = ((frame.height-1-y) * frame.width + x) * 4, a = d[i+3];
    const k = frame.premultiplied && a && a < 255 ? 255/a : 1;
    scratch[0] = d[i]*k; scratch[1] = d[i+1]*k; scratch[2] = d[i+2]*k;
    return scratch;
  }
  function borderColor(x, y) {
    // Hot path of the board scan: reads the buffer directly.
    x = Math.floor(x)-frame.ox; y = Math.floor(y)-frame.oy;
    if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) return "";
    const d = frame.data, i = ((frame.height-1-y) * frame.width + x) * 4, a = d[i+3];
    let r = d[i], g = d[i+1], b = d[i+2];
    if (frame.premultiplied && a < 255) { if (!a) return ""; r = r*255/a; g = g*255/a; b = b*255/a; }
    const lo = Math.min(r,g,b);
    if (lo > 235 && Math.max(r,g,b)-lo < 20) return "white";
    // Quick Play's frame is orange tinted per floor (hue 14-34), and red (hue 12) while the
    // danger warning flashes. Hue 8-40 is accepted: the yellow phase of that flash (hue 51)
    // would also match the O piece, so the board is then read in place instead.
    const span = r-b;
    if (r > 150 && r > g && g > b && span >= .3*r && g-b >= .13*span && g-b <= .67*span) return "orange";
    return "";
  }
  function valid(g, color = g && borderColor(g.x+5*g.cell,g.bottom)) {
    if (!color) return false;
    const edge = (x,y) => borderColor(x,y) === color;
    const samples = [.15,.5,.85];
    // Interior probes reject flashes. Orange blocks can cover a single probe.
    const clear = y => samples.filter(n => !edge(g.x+n*10*g.cell,y)).length >= 2;
    // The uprights must reach the bottom edge: Quick Play flashes orange bars just under
    // the board that would otherwise pass as its bottom.
    // An upright may sit a pixel outside the edge found: anti-aliasing widened one border to
    // two pixels just above the bottom, where edges are measured, and in 1v1 our board then
    // failed and the opponent's was read.
    return [3,...[.12,.45,.78,.95].map(n => n*20*g.cell)].every(d => (edge(g.x,g.bottom-d) || edge(g.x-1,g.bottom-d)) &&
      (edge(g.right,g.bottom-d) || edge(g.right+1,g.bottom-d))) && samples.every(n => edge(g.x+n*10*g.cell,g.bottom)) &&
      (color === "orange" ? clear(g.bottom-3) && clear(g.bottom-10*g.cell) :
        samples.every(n => !edge(g.x+n*10*g.cell,g.bottom-3)) && !edge(g.x+5*g.cell,g.bottom-10*g.cell));
  }
  function locate() {
    // A bottom border joins two upright borders. The garbage meter sits beside the board
    // (right in solo, left in versus) and the bottom border runs under it, so every
    // upright crossing the run is tried as either side. Geometry uses inner edges.
    // The largest board wins; on a tie the leftmost, which is the player's own board in 1v1.
    // A board the same size to its right is the opponent's.
    let best; const boards=[];
    for (let y = frame.height-1; y >= 8; y--) {
      // Runs of 40+ are wanted, so sampling every 20px cannot miss one. A border pixel
      // has board interior just above it.
      for (let x = 0; x < frame.width;) {
        const color = borderColor(x,y);
        if (!color || borderColor(x,y-3) === color) { x += 20; continue; }
        let start = x;
        while (start > 0 && borderColor(start-1,y) === color) start--;
        while (x < frame.width && borderColor(x,y) === color) x++;
        const end = x-1, len = end-start;
        // Quick Play's frame cuts the board's bottom corners at an angle, about .3 cells high.
        // Uprights looked for a fixed 8px up were found on that slant once a cell passed 30px
        // or so, a few pixels inside the real ones: our board failed and a small spectated one
        // was read. The run is 10-12 cells long, so this looks half a cell up or more.
        const above = y-Math.max(8,Math.ceil(len*.05));
        // A border is a thin line; a run that is the same color just above is bright artwork.
        if (len < 40 || [.25,.5,.75].every(n => borderColor(start+n*len,y-3) === color)) continue;
        // Thin anti-aliased borders can end the run a few pixels off the uprights.
        const lefts = [], rights = [];
        for (let c = start-4; c <= end+4; c++) if (borderColor(c,above) === color) {
          if (borderColor(c+1,above) !== color) lefts.push(c);
          if (borderColor(c-1,above) !== color) rights.push(c);
        }
        for (const left of lefts) for (const right of rights) {
          const cell = (right-left)/10;
          // Rows are scanned from the bottom, so without the x test the lowest of two equal
          // boards won: in 1v1 the opponent's board, dipping a few pixels on each hard drop.
          if (right-left < 40 || y < cell*20-5 || best && cell < best.cell-.5) continue;
          let bottom = y;
          while (borderColor(left+cell/2,bottom-1) === color) bottom--;
          const g = {x:left, right, bottom, cell};
          // A second upright just inside an edge means the span takes in a neighbour, such as
          // the garbage meter beside the board.
          const upright = c => [.12,.45,.78].filter(n => borderColor(c,bottom-n*20*cell) === color).length >= 2;
          let inside = false;
          for (let d = 2; d < 1.5*cell && !inside; d++) inside = upright(left+d) || upright(right-d);
          if (inside || !valid(g, color)) continue;
          boards.push(g);
          if (!best || cell >= best.cell+.5 || left < best.x) best = g;
        }
      }
    }
    rivalFound = best && boards.find(g => Math.abs(g.cell-best.cell) < .5 && g.x > best.right);
    return best;
  }
  function track(g) {
    // TETR.IO bumps and sways the board on drops and moves; follow it locally instead
    // of rescanning the whole canvas, which costs whole frames.
    const reach=Math.ceil(g.cell);
    for (let d=1;d<=reach;d++) for (let dy=-d;dy<=d;dy++) for (let dx=-d;dx<=d;dx++) {
      if (Math.max(Math.abs(dx),Math.abs(dy))!==d) continue;
      const moved={...g,x:g.x+dx,right:g.right+dx,bottom:g.bottom+dy};
      if (valid(moved)) return moved;
    }
  }
  // Measured from the default TETR.IO skin.
  const hues = {Z:0,L:25,O:50,S:82,I:160,J:250,T:305};
  function colour([r,g,b], saturation=.32, bright=85) {
    const hi = Math.max(r,g,b), lo = Math.min(r,g,b), d = hi-lo;
    if (hi < bright || d < hi*saturation) return "";
    const h = ((hi===r ? (g-b)/d : hi===g ? 2+(b-r)/d : 4+(r-g)/d)*60+360)%360;
    const distance = k => Math.min(Math.abs(h-hues[k]),360-Math.abs(h-hues[k]));
    const kind = Object.keys(hues).reduce((a,b) => distance(a)<distance(b)?a:b);
    // Skin colours sit within a few degrees of the table; sky and background art do not.
    return distance(kind) <= 20 ? kind : "";
  }
  function previews(g,left,right,limit) {
    const result = [];
    let sum = [0,0,0], count = 0, gap = 0;
    const flush = () => {
      // A preview piece gives 16+ samples; fewer is background speckle.
      if (count >= 8) result.push(colour(sum.map(v => v/count)));
      sum = [0,0,0]; count = 0;
    };
    // Box interiors start below the HOLD/NEXT header (row 1.16) and end at row 15.8; the
    // Quick Play frame around them is orange, which reads as an L. Cells measure up to .25px
    // large, which puts row 1.25 on the header of a small board; pieces start at row 1.57.
    for (let row = 1.5; row < (limit===1 ? 4 : 15.75) && result.length<limit; row+=.25) {
      let found = false;
      for (let col=left; col<right; col+=.25) {
        const p = pixel(g.x+col*g.cell,g.bottom+(row-20)*g.cell);
        if (!colour(p)) continue;
        for (let i=0;i<3;i++) sum[i]+=p[i];
        found=true; count++;
      }
      gap = found ? 0 : gap+1;
      if (gap===2) flush();
    }
    flush();
    return result.filter(Boolean).slice(0,limit).join("");
  }
  // TETR.IO's danger sign, a bright yellow diamond with a dark outline, sits on the board's
  // left edge from the garbage meter over columns 1-2, a few rows high. Its yellow is the O's
  // (hue 51), so under it empty cells read as an O and a row read full: the bot waited on a
  // "line clear" with a piece at the top until it died. Its outline passed for meter yellow
  // and the incoming count jumped between 2 and 19. The meter's own yellow is dim (under 170).
  const sign=(g,y)=>[.3,.45,.6,.75].some(d=>[-.6,0,.6].some(dy=>{
    const p=pixel(g.x-d*g.cell,y+dy*g.cell);
    return Math.max(...p)>200 && colour(p)==="O";
  }));
  function garbage(g) {
    // Incoming garbage fills the meter from the bottom, one cell per line: yellow while on
    // its way, red once due. Its interior spans .15-.85 cells left of the board (the bar on
    // the right in solo is Zen's level). Both colours are dim (brightest channel 75-145) and
    // saturated (.85+); frames and the danger flash are brighter, the brick wall greyer.
    // Red ("Z" hue) sits under yellow ("O" hue): incoming counts both, ready only the red.
    // In 1v1 the meter pulses up to 250 as garbage comes due, and nothing else bright sits
    // there: capped at 170, a 15-line spike read as 0-15 from frame to frame.
    const meter=(x,y)=>{
      const p=pixel(x,y);
      return (state.versus || Math.max(...p)<=170) && colour(p,.8,50);
    };
    // Cells are counted, not scanned up to the first gap: a cancel flashes the bottom cell
    // cyan, and rising garbage drains the meter from the bottom while the rest waits above.
    let lines=0, due=0;
    for (let row=.125; row<20; row+=.25) for (const d of [.3,.45,.6]) {
      if (sign(g,g.bottom-row*g.cell)) break;
      const k=meter(g.x-d*g.cell,g.bottom-row*g.cell);
      if (k!=="Z" && k!=="O") continue;
      lines+=.25; if (k==="Z") due+=.25;
      break;
    }
    return {incoming:Math.round(lines),ready:Math.round(due)};
  }
  // SRS rotation boxes: cells for states 0, R, 2, L with y running down.
  const boxes = {
    I:[[[0,1],[1,1],[2,1],[3,1]],[[2,0],[2,1],[2,2],[2,3]],[[0,2],[1,2],[2,2],[3,2]],[[1,0],[1,1],[1,2],[1,3]]],
    O:Array(4).fill([[1,0],[2,0],[1,1],[2,1]]),
    T:[[[1,0],[0,1],[1,1],[2,1]],[[1,0],[1,1],[2,1],[1,2]],[[0,1],[1,1],[2,1],[1,2]],[[1,0],[0,1],[1,1],[1,2]]],
    J:[[[0,0],[0,1],[1,1],[2,1]],[[1,0],[2,0],[1,1],[1,2]],[[0,1],[1,1],[2,1],[2,2]],[[1,0],[1,1],[0,2],[1,2]]],
    L:[[[2,0],[0,1],[1,1],[2,1]],[[1,0],[1,1],[1,2],[2,2]],[[0,1],[1,1],[2,1],[0,2]],[[0,0],[1,0],[1,1],[1,2]]],
    S:[[[1,0],[2,0],[0,1],[1,1]],[[1,0],[1,1],[2,1],[2,2]],[[1,1],[2,1],[0,2],[1,2]],[[0,0],[0,1],[1,1],[1,2]]],
    Z:[[[0,0],[1,0],[1,1],[2,1]],[[2,0],[1,1],[2,1],[1,2]],[[0,1],[1,1],[1,2],[2,2]],[[1,0],[0,1],[1,1],[0,2]]]
  };
  // SRS wall kicks, listed with y upwards as in the guideline.
  const kicks = {
    "01":[[0,0],[-1,0],[-1,1],[0,-2],[-1,-2]], "10":[[0,0],[1,0],[1,-1],[0,2],[1,2]],
    "12":[[0,0],[1,0],[1,-1],[0,2],[1,2]], "21":[[0,0],[-1,0],[-1,1],[0,-2],[-1,-2]],
    "23":[[0,0],[1,0],[1,1],[0,-2],[1,-2]], "32":[[0,0],[-1,0],[-1,-1],[0,2],[-1,2]],
    "30":[[0,0],[-1,0],[-1,-1],[0,2],[-1,2]], "03":[[0,0],[1,0],[1,1],[0,-2],[1,-2]]
  };
  const iKicks = {"01":[[0,0],[-2,0],[1,0],[-2,-1],[1,2]], "10":[[0,0],[2,0],[-1,0],[2,1],[-1,-2]]};
  function normalize(points) {
    const x = Math.min(...points.map(p=>p[0])), y = Math.min(...points.map(p=>p[1]));
    return points.map(([a,b])=>[a-x,b-y]).sort((a,b)=>a[1]-b[1] || a[0]-b[0]);
  }
  // forms: the visible shape per state; corner: where that shape sits in its box.
  const forms = {}, corner = {};
  for (const kind in boxes) {
    forms[kind] = boxes[kind].map(normalize);
    corner[kind] = boxes[kind].map(c=>[Math.min(...c.map(p=>p[0])),Math.min(...c.map(p=>p[1]))]);
  }
  // narrow: only the board is read, not hold, queue or meter, while a piece is being moved. In
  // Firefox and Zen fetching the pixels is nearly all of a read (30-48ms, analysis under 1ms).
  function observe(locked, narrow=false) {
    readingIssue = "Game canvas unavailable. Start a game and press `.";
    const source = document.querySelector("canvas#pixi, #pixi canvas"), gl = source && contexts.get(source);
    if (!gl || gl.isContextLost()) return null;
    const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
    if (frame?.W!==W || frame?.H!==H) geometry=null;
    const read=(ox,oy,w,h)=>{
      if (buffer.length<w*h*4) buffer=new Uint8Array(w*h*4);
      const bound=gl.getParameter(gl.FRAMEBUFFER_BINDING);
      if (bound) gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      const t=performance.now();
      gl.readPixels(ox,H-oy-h,w,h,gl.RGBA,gl.UNSIGNED_BYTE,buffer);
      const k=narrow ? "narrowMs" : "fullMs";
      state[k]=.9*(state[k] ?? performance.now()-t)+.1*(performance.now()-t);
      if (bound) gl.bindFramebuffer(gl.FRAMEBUFFER,bound);
      frame={ox,oy,width:w,height:h,W,H,data:buffer,premultiplied:gl.getContextAttributes().premultipliedAlpha};
    };
    readingIssue = "Board frame not visible. Check that the board border is visible.";
    const now=performance.now();
    if (geometry) {
      // Only the board, hold and queue are read. One spare cell on each side keeps a
      // bumped board inside the area.
      const {x,right,bottom,cell}=geometry;
      const side=(narrow ? 1.2 : 6)*cell;
      const ox=Math.max(0,Math.floor(x-side)), oy=Math.max(0,Math.floor(bottom-24*cell));
      read(ox,oy,Math.min(W,Math.ceil(right+side))-ox,Math.min(H,Math.ceil(bottom+cell+2))-oy);
      // Bumps always settle back where the full scan found the board, so that is where
      // reading falls back to. Tracked away from it, the frame around the name plate half
      // a cell below the board passed every check, and a frame colour the reader does not
      // know (Quick Play's purple-grey) confirmed nothing: reads stayed half a cell low
      // until death.
      if (home && valid(home)) geometry=home;
      else if (!valid(geometry)) geometry=track(home || geometry) || home || geometry;
      // Flashes, banners and frame colours the reader does not know (several Quick Play
      // floors) hide the border for long stretches, so reading goes on in place. The board
      // is never dropped: a scan cannot find it again under such a frame.
      if (valid(geometry)) lostSince=0;
      else lostSince ||= now;
      // No frame and no piece for 3 seconds is a results screen or lobby, not a frame colour
      // the reader does not know (pieces still read there). The next game starts fresh: its
      // board can sit elsewhere or be smaller, which a rescan never took over from the old one,
      // and combo, back-to-back, hold and gravity belong to the game that ended.
      if (lostSince && pieceless && now-lostSince>3000 && now-pieceless>3000) {
        geometry=home=rival=null; lostSince=pieceless=0;
        Object.assign(state,{combo:-1,b2b:0,predicted:null,expect:false,held:false,gravity:0,rows:0,watched:0,versus:false,rival:null});
      }
    }
    // A full scan costs several frames, so it runs at most once a second, and only with no
    // board, or a lost one or one that has shown no piece for a second. A lost frame with
    // pieces still read is the danger warning flashing (red, then colours the reader does not
    // know) under a full stack or heavy garbage: rescanning there every second stalled the
    // bot just when every frame counted, and the board had not moved. Spectated mini boards
    // show before our own, so a larger board replaces the current one. One the same size
    // only replaces a board that shows no piece: background art (framed paintings) can
    // pass for a board while the real frame is a colour the reader does not know.
    if ((!geometry || pieceless && now-pieceless>1000) && now-lastScan>=1000) {
      lastScan=now;
      read(0,0,W,H);
      const found=locate();
      if (found && (!geometry || found.cell>geometry.cell+.5 ||
          pieceless && now-pieceless>1000 && found.cell>=geometry.cell-.5)) {
        geometry=home=found; lostSince=0; pieceless=0;
        rival=rivalFound; state.versus=!!rival; state.rival=null;
      }
    }
    if (!geometry) return null;
    const {x,bottom,cell}=geometry, cells=new Map(), board=Array(20).fill(0);
    const probes=[[.5,.5],[.3,.3],[.7,.3],[.3,.7],[.7,.7]];
    // Fatigue (Quick Play from 8:00) adds permanent lines at the bottom: grey at 30-41, darker
    // than garbage, full width and never cleared. Read as empty they made everything above
    // look like overlay art, and the bot played blind on an empty board until it died. They
    // are a raised floor instead: the 20 rows read start above them.
    const dark=(col,row)=>probes.filter(([dx,dy])=>{
      const p=pixel(x+(col+dx)*cell,bottom+(row-20+dy)*cell), lo=Math.min(...p), hi=Math.max(...p);
      return lo>=26 && hi<=50 && hi-lo<12;
    }).length>=3;
    let floor=0;
    while (floor<10 && [...Array(10).keys()].every(col=>dark(col,19-floor))) floor++;
    let hidden=false;
    // Four rows above the board are read (as many as the read area holds over a raised
    // floor): with the spawn blocked, the warning crosses fill the two rows above the board
    // and the piece spawns over them, out of a 2-row read. The bot then waited until it had
    // fallen into view, and the opponent finished it off meanwhile.
    for (let y=floor-4;y<20;y++) for (let col=0;col<10;col++) {
      // Under the danger sign columns 1-2 are as planned. With no plan, cells it does not cover
      // (its rows reach past it) are read, and those under its yellow are empty: all of them
      // taken as empty, filled cells went missing from the plans after it, most of the drifts
      // left in Quick Play.
      if (!col) hidden=y>=0 && sign(geometry,bottom+(y-floor-19.5)*cell);
      if (hidden && col<2) {
        const filled=()=>probes.filter(([dx,dy])=>{
          const p=pixel(x+(col+dx)*cell,bottom+(y-floor-20+dy)*cell), k=colour(p);
          return k ? k!=="O" : Math.max(...p)-Math.min(...p)<40 && Math.min(...p)>61;
        }).length>=3;
        if (locked ? locked[y]>>col & 1 : filled()) board[y]|=1<<col;
        continue;
      }
      const votes={}, top=y-floor<0;
      for (const [dx,dy] of probes) {
        const p=pixel(x+(col+dx)*cell,bottom+(y-floor-20+dy)*cell);
        // Above the board only the lit active piece belongs (brightest channel 220+); the
        // Quick Play brick wall there is as saturated but under 140.
        // Garbage is grey at 66-78; the ghost piece stays under 47 and empty cells under 27,
        // except where a floor's background art shows through the board: up to 58 there.
        const k=colour(p, top ? .58 : .32, top ? 170 : 85) || (!top && Math.min(...p)>61 ? "garbage" : "");
        votes[k]=(votes[k]||0)+1;
      }
      // The stack needs only filled or not: attack particles (coloured triangles that linger a
      // second or more) over a garbage cell split its votes between garbage and a piece colour,
      // and with no kind reaching 3 a filled cell read empty, the most common misread in 1v1.
      let k=Object.keys(votes).find(k=>k && votes[k]>=3);
      // The spawn warning's red crosses are the Z's red, and their arms pass through all five
      // probes. Between the arms (edge midpoints) a Z cell is red; a cross shows the background,
      // or the piece it is drawn over. A Z next to two crosses read as a Z and an S at once,
      // and the bot saw no piece for two seconds while 12 lines rose under it.
      if (top && k==="Z") {
        const mid=[[.5,.12],[.12,.5],[.88,.5],[.5,.88]].map(([dx,dy])=>
          colour(pixel(x+(col+dx)*cell,bottom+(y-floor-20+dy)*cell),.58,170));
        const under=mid.find(m=>m && mid.filter(n=>n===m).length>=3);
        if (under!=="Z") k=under;
      }
      if (k) cells.set(y*10+col,k);
      if (y>=0 && 5-(votes[""]||0)>=3) board[y]|=1<<col;
    }
    const find=(pool,free)=>{
      const visited=new Set(), found=[];
      for (const [index,kind] of pool) {
        if (visited.has(index) || !forms[kind]) continue;
        const todo=[index], group=[];
        visited.add(index);
        while (todo.length) {
          const i=todo.pop(), y=Math.floor(i/10), x=i-y*10;
          group.push([x,y]);
          for (const [a,b] of [[x-1,y],[x+1,y],[x,y-1],[x,y+1]]) {
            const j=b*10+a;
            if (a>=0 && a<10 && !visited.has(j) && pool.get(j)===kind) { visited.add(j); todo.push(j); }
          }
        }
        if (group.length!==4) continue;
        const rot=forms[kind].findIndex(p=>JSON.stringify(p)===JSON.stringify(normalize(group)));
        // Without a known stack, locked islands look alike: only a piece in open air counts.
        if (rot<0 || free && group.some(([a,b])=>b===19 || (pool.has((b+1)*10+a) &&
            !group.some(([u,v])=>u===a && v===b+1)))) continue;
        found.push({kind,rot,group,x:Math.min(...group.map(p=>p[0])),y:Math.min(...group.map(p=>p[1]))});
      }
      return found;
    };
    // Mid-turn the stack is known, so a piece resting on it (soft drop, spins) still reads.
    // Only while all of it is on screen, raised by the garbage that rose under it, if any:
    // compared unraised, its shifted cells looked new, and an intact locked piece in it read as
    // the one in play while the real one was still hidden in the spawn delay. Not allowed for
    // at all, a piece soft dropped as garbage rose could not be seen until it locked.
    let candidates=[];
    for (let k=0;locked && k<=8 && candidates.length!==1;k++) {
      const raised=[...locked.slice(k),...Array(k).fill(0)];
      if (raised.every((row,y)=>(board[y]&row)===row)) candidates=find(new Map([...cells].filter(([i])=>{
        const y=Math.floor(i/10), x=i-y*10; return y<0 || !(raised[y]>>x & 1);
      })),false);
    }
    if (candidates.length!==1) {
      // Garbage can push a locked piece up over a garbage hole so it looks unsupported;
      // the piece in play is then the topmost one.
      candidates=find(cells,true).sort((a,b)=>a.y-b.y);
      if (candidates.length>1 && candidates[0].y<candidates[1].y) candidates.length=1;
    }
    // The spawn warning's red crosses are drawn over the piece above the board and read as Z,
    // hiding its cells (Z's own red is the same colour), and the piece went unplayed. Above the
    // board, Z cells are tried as either cross or piece; a reading that leaves exactly one
    // piece is taken.
    if (candidates.length!==1) {
      const wild=[...cells.keys()].filter(i=>i<0 && cells.get(i)==="Z"), found=new Map();
      const rest=new Map([...cells].filter(([i])=>!wild.includes(i)));
      if (wild.length<=8) for (const kind in forms) for (let m=1;m<1<<wild.length;m++) {
        const add=wild.filter((_,b)=>m>>b&1), pool=new Map(rest);
        if (add.length>4) continue;
        for (const i of add) pool.set(i,kind);
        for (const c of find(pool,true)) found.set(c.kind+JSON.stringify(c.group),c);
      }
      if (found.size===1) candidates=[...found.values()];
    }
    // Bright background art just above the board (Quick Play's gold staircase on floor 2) reads as
    // O or L cells and joins a piece of that kind in the top row into a shape that is no piece.
    // The rows above are then left out, for a piece whole on the board and touching its top.
    if (candidates.length!==1) {
      const inside=find(new Map([...cells].filter(([i])=>i>=0)),true).filter(c=>c.y===0);
      if (inside.length===1) candidates=inside;
    }
    debugInfo={geometry,cells:[...cells],candidates};
    readingIssue = "Board found, but no single falling piece was recognized ("+candidates.length+" candidates).";
    if (candidates.length!==1) {
      pieceless ||= now;
      return null;
    }
    pieceless=0;
    readingIssue = "";
    const active=candidates[0];
    for (const [x,y] of active.group) if (y>=0) board[y]&=~(1<<x);
    // The stack fills from the bottom up: lines clear whole and garbage rises from below,
    // so anything above the lowest empty row is overlay art (floor banners, control hints).
    const gap=board.lastIndexOf(0);
    if (gap>0) board.fill(0,0,gap);
    // A full row is a line clear still being animated; planning on it makes every move
    // look like a clear. One lasting over a second is a misread board instead: back to
    // where the full scan found it.
    if (board.includes(1023)) {
      readingIssue="Line clear in progress.";
      fullSince ||= now;
      if (now-fullSince>1000) { geometry=home || geometry; fullSince=0; }
      return null;
    }
    fullSince=0;
    const seen={board,active,floor,hold:previews(geometry,-5.2,-1.5,1),queue:previews(geometry,11,14.8,5),...garbage(geometry)};
    // The opponent's stack height and the garbage on its way to them, a few times a second.
    if (rival && now-rivalAt>300) {
      rivalAt=now;
      const r=rival, ox=Math.max(0,Math.floor(r.x-2*r.cell)), oy=Math.max(0,Math.floor(r.bottom-21*r.cell));
      read(ox,oy,Math.min(W,Math.ceil(r.right+2*r.cell))-ox,Math.min(H,Math.ceil(r.bottom+r.cell))-oy);
      const g=valid(r) ? r : track(r);
      if (g) {
        const rows=Array.from({length:20},(_,y)=>[...Array(10).keys()].reduce((bits,col)=>{
          const p=pixel(g.x+(col+.5)*g.cell,g.bottom+(y-19.5)*g.cell);
          return colour(p) || Math.min(...p)>61 ? bits|1<<col : bits;
        },0));
        // As for our board: anything above the lowest empty row is a falling piece or art.
        state.rival={height:19-rows.lastIndexOf(0),...garbage(g)};
      } else state.rival=null;
    }
    return seen;
  }

  const occupied=(board,x,y)=>x<0 || x>9 || y>19 || y>=0 && (board[y]>>x & 1);
  const fits=(board,kind,r,x,y)=>boxes[kind][r].every(([a,b])=>!occupied(board,x+a,y+b));
  // I, S and Z look identical in states 0/2 and R/L, so they only use 0 and R; the
  // state read from the screen then always matches the game's.
  const rotations=(kind,r)=>kind==="O" ? [] : "ISZ".includes(kind) ? [r ? ["ccw",0] : ["cw",1]] :
    [["cw",(r+1)%4],["ccw",(r+3)%4]];
  // Rows the piece falls, from the measured gravity, before the first key (the think delay,
  // which planning runs inside, and two settling reads) and with each key after (the tap
  // delay and the frame it is held; keys in the air are not waited on to show). Planning for
  // a piece already on the stack while it is still in the air picks the wrong kicks. At very
  // high gravity it reaches the stack at once and slides and turns along the surface.
  const falls=()=>{
    const g=state.gravity||0;
    return {lead:g*(Math.max(duration(human.think,(human.think[0]+human.think[1])/2),state.planMs||0)/1000+Math.max(.035,(state.readMs||0)/1000)),
      key:g*(duration(human.tap,(human.tap[0]+human.tap[1])/2)/1000+.017)};
  };
  function search(board,kind,r0,x0,y0,fall=falls()) {
    // Every resting spot reachable with shifts, kicked rotations and soft drop, each with
    // its cheapest key sequence: a soft drop is slow, so it costs as much as 13 taps.
    if (!fits(board,kind,r0,x0,y0)) return [];
    const floor=(r,x,y)=>{ while (fits(board,kind,r,x,y+1)) y++; return y; };
    const root={r:r0,x:x0,y:y0,spun:false,kick:0,n:0,sd:0,parent:null};
    const seen=new Set(), queue=[], found=new Map(), cost=v=>.03*v.n+.4*v.sd;
    const visit=v=>{
      // Falling after a turn means the turn was not the last move, so it is no spin.
      const target=y0+Math.floor(fall.lead+v.n*fall.key);
      let y=v.y;
      while (y<target && fits(board,kind,v.r,v.x,y+1)) y++;
      if (y!==v.y) { v.y=y; v.spun=false; }
      const key=((v.r*20+v.x+5)*40+v.y+10)*2+v.spun;
      if (v.y>=-6 && !seen.has(key)) { seen.add(key); queue.push(v); }
    };
    visit(root);
    for (let i=0;i<queue.length;i++) {
      const v=queue[i], y=floor(v.r,v.x,v.y), spin=v.spun && y===v.y, key=v.r+","+v.x+","+y+(spin?"s":"");
      const old=found.get(key);
      if (!old || cost(v)<cost(old)) found.set(key,{r:v.r,x:v.x,y,spin,kick:v.kick,n:v.n,sd:v.sd,from:v});
      const step=(move,r,x,yy,spun,kick)=>visit({move,r,x,y:yy,spun,kick,n:v.n+1,sd:v.sd+(move==="down"),parent:v});
      if (fits(board,kind,v.r,v.x-1,v.y)) step("left",v.r,v.x-1,v.y,false,0);
      if (fits(board,kind,v.r,v.x+1,v.y)) step("right",v.r,v.x+1,v.y,false,0);
      if (y>v.y) step("down",v.r,v.x,y,false,0);
      for (const [move,to] of rotations(kind,v.r)) {
        const list=(kind==="I"?iKicks:kicks)[""+v.r+to];
        const k=list.findIndex(([kx,ky])=>fits(board,kind,to,v.x+kx,v.y-ky));
        if (k>=0) step(move,to,v.x+list[k][0],v.y-list[k][1],true,k);
      }
    }
    return [...found.values()];
  }
  function drops(board,kind) {
    // Plain hard drops from the top, for the look-ahead piece.
    const out=[];
    for (const r of kind==="O" ? [0] : "ISZ".includes(kind) ? [0,1] : [0,1,2,3])
      for (let x=-2;x<10;x++) if (fits(board,kind,r,x,-2)) {
        let y=-2; while (fits(board,kind,r,x,y+1)) y++;
        out.push({r,x,y,spin:false,kick:0});
      }
    return out;
  }
  function land(board,kind,p) {
    // TETR.IO only ends the game when a piece locks wholly above the board (lock out). One
    // partly above is legal and, with the stack at the top, often the only move: refused, the
    // bot had no plan at all and the piece locked wherever it fell. Cells above come down
    // with the lines cleared under them; any still above are counted as over.
    const cells=boxes[kind][p.r].map(([a,b])=>[p.x+a,p.y+b]);
    if (cells.every(([,y])=>y<0)) return null;
    let spin="";
    if (kind==="T" && p.spin) {
      // Three-corner rule; both corners on the pointed side (or the last kick) make it full.
      const filled=([a,b])=>occupied(board,p.x+a,p.y+b);
      const corners=[[0,0],[2,0],[0,2],[2,2]].filter(filled).length;
      const front=[[[0,0],[2,0]],[[2,0],[2,2]],[[0,2],[2,2]],[[0,0],[0,2]]][p.r].every(filled);
      if (corners>=3) spin=front || p.kick===4 ? "full" : "mini";
    }
    const placed=board.slice();
    for (const [x,y] of cells) if (y>=0) placed[y]|=1<<x;
    const kept=placed.filter(row=>row!==1023), lines=20-kept.length, next=[...Array(lines).fill(0),...kept];
    let over=0;
    for (const [x,y] of cells) if (y<0) { if (y+lines>=0) next[y+lines]|=1<<x; else over++; }
    return {next,lines,spin,over,clear:lines>0 && !over && next.every(row=>!row)};
  }
  function tslot(board) {
    // The best T-spin slot: v, 1 for a double ready to clear and 1.5 for a triple, less
    // while the rows are still being built, but never 0: a slot only paid for when nearly
    // done was never started (0.5 T-spin doubles per 100 pieces in self-play, against 5
    // quads). holes: the holes the slot is made of, not counted while a T is near.
    // Bit masks over whole rows find the few columns that can hold a slot (planning spent
    // a fifth of its time here cell by cell); only those are looked at closely.
    const gaps=(y,keep)=>bits(~board[y]&1023&~keep);
    let best={v:0,holes:0};
    const take=(missing,v,holes)=>{ v=missing ? Math.max(.1,.6-.03*missing) : v; if (v>best.v) best={v,holes}; };
    // Double: a T-shaped gap pointing down under one overhang, the arms resting on the row below.
    for (let y=0;y<18;y++) {
      const r0=board[y], r1=board[y+1], r2=board[y+2], e1=~r1&1023;
      for (let m=e1&e1>>1&e1>>2&~(r2>>1)&r2&r2>>2&~(r0>>1)&(r0^r0>>2)&255;m;m&=m-1) {
        const x=31-Math.clz32(m&-m);
        take(gaps(y+1,7<<x)+gaps(y+2,2<<x),1,1);
      }
    }
    // Triple: a stem three deep in column c with a notch to side s at the middle row under a
    // roof, and an overhang over the stem two rows above it. The T rests flat on the roof
    // under the overhang and the last SRS kick turns it down into the stem; without the
    // overhang an earlier kick fits and it stays up. Until the overhang is placed it counts
    // as one more cell missing, and the slot as one hole, under the roof.
    for (let y=2;y<18;y++) {
      const up2=board[y-2], up=board[y-1], r0=board[y], r1=board[y+1], r2=board[y+2];
      const stem=~(up|r0|r1|r2)&1023, above=up|up2;
      const right=stem&~(r1>>1)&~(above>>1)&~(up>>2)&r0>>1&r2>>1&255;      // notch at c+1
      const left=stem&~(r1<<1)&~(above<<1)&~(up<<2)&r0<<1&r2<<1&0x3fc;      // notch at c-1
      for (let m=right|left;m;m&=m-1) {
        const c=31-Math.clz32(m&-m), over=up2>>c&1;
        for (const s of [1,-1]) if ((s>0 ? right : left)>>c&1)
          take(gaps(y,1<<c)+gaps(y+1,1<<c|1<<c+s)+gaps(y+2,1<<c)+(over ? 0 : 1),1.5,over ? 5 : 1);
      }
    }
    return best;
  }
  // Set cells in a 10-column row, looked up.
  const POP=Uint8Array.from({length:1024},(_,d)=>{ let n=0; for (;d;d&=d-1) n++; return n; });
  const bits=d=>POP[d&1023];
  const single=row=>{ const gap=1023^row; return gap && !(gap&gap-1); };
  function shape(board) {
    // Row by row with bit masks (the hottest function in planning): a column's height is
    // set by the first row it is filled in, and a hole is an empty cell under a filled one.
    const h=[0,0,0,0,0,0,0,0,0,0]; let holes=0, seen=0;
    for (let y=0;y<20;y++) {
      const row=board[y];
      for (let m=row&~seen;m;m&=m-1) h[31-Math.clz32(m&-m)]=20-y;
      holes+=bits(seen&~row); seen|=row;
    }
    // The well is the one gap of the highest row in the run of one-gap rows from the
    // bottom: column 10 kept open for Tetrises, or the hole of the garbage batch on top,
    // which clears it fastest kept open and dug down. With column 10 always the well the
    // stack grew over garbage holes after spikes; with the bottom row's gap, over the top
    // batch's hole once batches from a 1v1 opponent came with different holes.
    let t=20;
    while (t>0 && single(board[t-1])) t--;
    const w=t<20 ? 31-Math.clz32(1023^board[t]) : 9;
    let bump=0, ready=0;
    for (let c=1;c<10;c++) if (c!==w && c-1!==w) bump+=Math.abs(h[c]-h[c-1]);
    for (let y=t;y<20 && board[y]===(1023^1<<w);y++) ready++;
    let max=0, sum=0;
    for (let c=0;c<10;c++) { if (h[c]>max) max=h[c]; if (c!==w) sum+=h[c]; }
    return {h,w,holes,bump,ready,max,sum};
  }
  // Aggressive: column 10 is kept open for Tetrises, small clears are discouraged until
  // the stack gets high, and T-spins and all clears pay most. A T-spin double sends as much
  // as a Tetris from half the rows, so it pays about as much.
  function reward({lines,spin,clear,over},danger) {
    // Left above the board, the next piece will likely have nowhere to spawn: a last resort.
    if (over) return -500+10*lines;
    if (clear) return 50;
    if (spin==="full") return [1,28,36,40][lines];
    if (spin==="mini") return lines ? 2 : .5;
    return danger ? 4*lines : [0,-6,-3,-2,30][lines];
  }
  // A garbage well stays open even in danger, when digging matters most, and twice as firmly
  // as column 10: simulated, about 4% more sent per piece, survival within noise.
  // tsd: a T is in hold or the next three, so a T-spin slot will be used soon: its holes
  // are not counted and the slot is worth more. Without one a slot is still worth
  // building towards, a little. In 1v1 self-play, against slots valued only with a T near
  // and the double paid 8: 70 of 128 won, T-spin doubles 0.4 to 1.2 per 100 pieces.
  // Free holes without a T near, or heavier slots, traded quads for doubles and won less.
  // In danger slots are not built at all (no value, holes counted): near the top an overhang
  // is a hole, not a setup. A T-spin already there still pays through reward(). In self-play
  // even (135 of 256), whose spikes rarely reach danger; real opponents' do.
  function score(board,danger,limit,tsd) {
    const f=shape(board), t=danger ? {v:0,holes:0} : tslot(board);
    return (tsd ? 6*t.holes : 0)-6*f.holes - .7*f.bump - .12*f.sum - (f.w===9 ? (danger ? 0 : .5) : 1)*f.h[f.w] + .6*Math.min(f.ready,4) +
      (tsd ? 14 : 8)*t.v - (f.max>limit ? 1.5*(f.max-limit)**2 : 0);
  }
  // Lines sent by a clear, TETR.IO style. b2b: difficult clears (quads, spins) in a row so
  // far; combo: clears in a row so far, -1 for none. Back-to-back adds 1 and the combo
  // multiplies; from the third clear in a row even singles send. A clear that breaks a chain
  // shown as B2B x4 or more (b2b 5+) releases a surge: 4 lines at x4 and one more per level in
  // 1v1, 3 fewer in Quick Play. A 1v1 opponent's x16 surge took four rounds off us, and
  // releasing our own is what cancels one.
  // ponytail: the back-to-back bonus stays 1; TETR.IO grows it slowly with long chains.
  function attack({lines,spin,clear},b2b,combo) {
    if (!lines) return 0;
    const c=combo+1, hard=lines===4 || spin;
    const base=(spin==="full" ? 2*lines : spin==="mini" ? lines-1 : [0,0,1,2,4][lines])+(hard && b2b>0 ? 1 : 0);
    const surge=!hard && b2b>=5 ? b2b-1-(state.versus ? 0 : 3) : 0;
    return Math.floor(Math.max(base*(1+.25*c),c>1 ? Math.log1p(1.25*c) : 0))+(clear ? 10 : 0)+surge;
  }
  function raise(board,n) {
    // Garbage rows enter from below. Their hole is unknown; under the lowest column is a guess.
    const h=shape(board).h, hole=h.indexOf(Math.min(...h));
    return [...board.slice(n),...Array(n).fill(1023^1<<hole)];
  }
  // Best value of dropping the queued pieces in turn, keeping the 4 best boards after each.
  // Danger is judged once, from the board as it is: judged after each option, a taller
  // stack switched the look-ahead to danger rewards, so towers paid for themselves.
  // Garbage still coming rises on each piece too, less what it cancels: pictured without
  // it, a stack built up for a Tetris looked safe right up to a spike's arrival.
  // A T is searched like the piece in play, spins and tucks included, so a T-spin two pieces
  // away is seen; other pieces only hard drop, at a sixth of the cost.
  function ahead(board,kinds,left,b2b,combo,k,depth=0) {
    const {danger,limit,tsd}=k, outs=[];
    for (const p of kinds[0]==="T" ? search(board,"T",0,3,k.y0) : drops(board,kinds[0])) {
      const l=land(board,kinds[0],p);
      if (!l) continue;
      const sent=attack(l,b2b,combo), r=Math.min(8,Math.max(0,left-sent));
      const next=r ? raise(l.next,r) : l.next;
      const gain=reward(l,danger)+3*Math.min(sent,left)-(l.next.slice(0,r).some(Boolean) ? 1000 : 0);
      outs.push({l,next,gain,left:Math.max(0,left-sent-r),v:gain+score(next,danger,limit,tsd)});
    }
    if (kinds.length<2) return Math.max(...outs.map(o=>o.v));
    return Math.max(...outs.sort((a,b)=>b.v-a.v).slice(0,BEAM[depth]).map(({l,next,gain,left})=>gain+ahead(next,kinds.slice(1),
      left,l.lines===4 || l.spin && l.lines ? b2b+1 : l.lines ? 0 : b2b,l.lines ? combo+1 : -1,k,depth+1)));
  }
  // Look-ahead over the whole visible queue (5 pieces), keeping the 4 best boards after the
  // first, then 2, then 1 and 1. In 1v1 self-play, against 3 pieces with 4 kept at each step:
  // 83 of 128 won, attack/piece .44 to .52, T-spins 1.1 to 3.5 per 100 pieces, at 80ms a
  // piece in node against 53ms (inside 1v1's think delay, about 80ms). Keeping 4,3,2,1 took
  // 160ms; 3,2,2,1 played the same at 93ms. (Times before shape() and tslot() used row
  // masks, which cut planning to a third: 26ms a piece.)
  const BEAM=[4,2,1,1], DEPTH=5;
  // Openers for the first bag of a 1v1 round, from the Hard Drop wiki, and their mirrors.
  // TKI-3: L, Z, S, O and I build a T-spin double slot (the I before the Z); the J goes on
  // top of the O and S, the T waits in hold. Each piece has one place (rotation and position),
  // taken from the diagram. Placing them is all the opener does; the T-spin after it is the
  // usual planning. Steering by a bonus for cells that fit instead, the planner wandered off
  // the shape within a few pieces.
  // ponytail: the Perfect Clear Opener was dropped: its setup was built, but the clear needs
  // tucks and spins for pieces the look-ahead only hard drops, and it never came.
  const BOOK=[[["L..ZZ.S...","L...ZZSSOO","LL.IIIISOO"],true]]
    .flatMap(([rows,j])=>[[rows,j,false],[rows,j,true]]).map(([rows,j,mirror])=>{
      const top=20-rows.length, cells=Array(20).fill(0), groups={}, targets=new Map();
      rows.forEach((row,i)=>[...row].forEach((ch,x)=>{
        if (ch===".") return;
        const c=mirror ? 9-x : x;
        cells[top+i]|=1<<c; (groups[ch]||=[]).push([c,top+i]);
      }));
      for (const [k,group] of Object.entries(groups)) for (const rot of k==="O" ? [0] : "ISZ".includes(k) ? [0,1] : [0,1,2,3]) {
        const box=boxes[k][rot], bx=Math.min(...group.map(p=>p[0]))-Math.min(...box.map(p=>p[0])),
          by=Math.min(...group.map(p=>p[1]))-Math.min(...box.map(p=>p[1]));
        if (box.every(([a,b])=>group.some(([x,y])=>x===bx+a && y===by+b))) { targets.set(k,{key:rot+","+bx+","+by,cells:box.map(([a,b])=>[bx+a,by+b])}); break; }
      }
      // Where TKI's J may go: on the O and S side, above the setup.
      const side=mirror ? [15,7] : [960,896], jcells=Array(20).fill(0);
      if (j) for (let y=0;y<=top;y++) jcells[y]=y<top ? side[0] : side[1];
      return {targets,cells,jcells,j};
    });
  const spot=p=>p.r+","+p.x+","+p.y;
  const done=(board,t)=>t.cells.every(([x,y])=>board[y]>>x & 1);
  const inJ=(b,p)=>boxes.J[p.r].every(([a,c])=>b.jcells[p.y+c]>>p.x+a & 1);
  // How many of a book's pieces the known pieces place, with hold, before it gets stuck.
  function rehearse(b,s) {
    let board=s.board, hold=s.hold||"", held=false, placed=0, i=0;
    const seq=[s.active.kind,...(s.queue||"")], left=new Map([...b.targets].filter(([,t])=>!done(board,t)));
    let cur=seq[i++];
    const at=k=>{ const t=left.get(k); return t && search(board,k,0,3,-2).find(p=>spot(p)===t.key); };
    const onTop=()=>b.j && search(board,"J",0,3,-2).find(p=>inJ(b,p));
    while (cur && left.size) {
      let p;
      if ((p=at(cur))) { board=land(board,cur,p).next; left.delete(cur); placed++; cur=seq[i++]; held=false; }
      else if (cur==="J" && (p=onTop())) { board=land(board,"J",p).next; cur=seq[i++]; held=false; }
      else if (hold && !held && (p=at(hold))) { board=land(board,hold,p).next; left.delete(hold); placed++; hold=cur; cur=seq[i++]; }
      else if (hold==="J" && !held && (p=onTop())) { board=land(board,"J",p).next; hold=cur; cur=seq[i++]; }
      else if (!hold) { hold=cur; cur=seq[i++]; held=true; }
      else break;
    }
    return left.size ? placed : 99;
  }
  // The book being played this round (an index into BOOK, -1 for none): chosen on an empty
  // board as the one the known pieces get furthest with, given up at garbage or a board off it.
  function opening(s) {
    if (!state.versus) return null;
    if (s.board.every(row=>!row)) {
      const tries=BOOK.map(b=>rehearse(b,s)), best=Math.max(...tries);
      state.book=best>=2 ? tries.indexOf(best) : -1;
    }
    const b=BOOK[state.book];
    if (!b || s.incoming || s.board.some((row,y)=>row&~(b.cells[y]|b.jcells[y]))) { state.book=-1; return null; }
    const left=new Map([...b.targets].filter(([,t])=>!done(s.board,t)));
    if (!left.size) { state.book=-1; return null; }
    return {b,left};
  }
  function* plan(s) {
    // Garbage that is due (red) rises on the next placement that clears nothing, up to 8
    // lines at a time. A clear only holds it back, so only the lines its attack cancels
    // (oldest, red, first) are spared; the rest is counted as risen whatever is placed.
    // Quick Play sends big spikes from the first floor and bigger ones higher up, so the
    // stack is kept low, lower as gravity rises: height penalties start at 8 rows up to
    // 3 rows/s, down to 7 rows from 8 rows/s.
    // Fatigue's permanent lines take their rows off the top, so the stack is kept that much lower.
    // A 1v1 opponent sends 9 lines and more at once from the start: the stack is kept 2 rows
    // lower there, but danger (clears over everything) still starts where it does solo. Tied
    // to the lower limit, 4-5 lines coming over a 3-row stack switched to danger, and singles
    // and doubles that sent nothing lost a round to the opponent's quads.
    const safe=8-Math.min(1,Math.max(0,((state.gravity||0)-3)/5))-(s.floor||0), limit=safe-(state.versus ? 2 : 0);
    // Lines that top the opponent out (their stack and the garbage already on its way to them
    // reaching 20 rows) are taken. Anything less is left for bigger clears: chip damage sent
    // to a high opponent fed the combos they dug out with, and a 12-line counter killed us.
    const rival=state.rival, lethal=rival ? Math.max(1,20-rival.height-rival.incoming) : Infinity;
    const tsd=s.hold==="T" || (s.queue||"").slice(0,3).includes("T");
    const incoming=s.incoming||0, danger=shape(s.board).max+incoming>=safe+2, options=[];
    const consider=(kind,spots,next,hold)=>{
      for (const p of spots) {
        const landed=land(s.board,kind,p);
        if (!landed) continue;
        const sent=attack(landed,state.b2b,state.combo), rise=Math.min(8,Math.max(0,(s.ready||0)-sent));
        const after=rise ? raise(landed.next,rise) : landed.next;
        const topped=landed.next.slice(0,rise).some(Boolean);
        // Fewer keys and soft drops only win ties; flashy routes stay when they score.
        const gain=reward(landed,danger)+3*Math.min(sent,incoming)+(sent-incoming>=lethal ? 30 : 0)-(topped ? 1000 : 0)
          -.03*p.n-.4*p.sd; // the search's route cost
        // What is still coming after this piece (yellow, and red beyond the cap of 8), and
        // the combo and back-to-back the next piece would continue, for the look-ahead.
        const left=Math.max(0,incoming-sent-rise), {lines,spin}=landed;
        const combo=lines ? state.combo+1 : -1, b2b=lines===4 || spin && lines ? state.b2b+1 : lines ? 0 : state.b2b;
        // In 1v1 a back-to-back chain is stored surge: worth a point a level while safe, so it is
        // not thrown away on a small clear. In danger clearing comes first.
        const chain=state.versus && !danger ? b2b-state.b2b : 0;
        options.push({kind,p,landed,after,next,hold,gain:gain+chain,left,combo,b2b,v:gain+chain+score(after,danger,limit,tsd)});
      }
    };
    const kind=s.active.kind, [cx,cy]=corner[kind][s.active.rot];
    // With the stack near the top every key is urgent: three pieces of look-ahead, at a third
    // of the time.
    const q=s.queue||"", depth=panic() ? 3 : DEPTH;
    consider(kind,search(s.board,kind,s.active.rot,s.active.x-cx,s.active.y-cy),q.slice(0,depth),false);
    yield;
    const other=s.hold || s.queue[0];
    if (!state.held && other && other!==kind)
      consider(other,search(s.board,other,0,3,-2+(s.floor||0)),s.hold ? q.slice(0,depth) : q.slice(1,depth+1),true);
    options.sort((a,b)=>b.v-a.v);
    // While an opener is being built: the piece in play to its place, or the held one, or
    // into hold; TKI's J on top of its O and S. Anything else ends the opener.
    const book=opening(s);
    if (book) {
      const hit=o=>book.left.get(o.kind)?.key===spot(o.p);
      const onTop=o=>book.b.j && o.kind==="J" && inJ(book.b,o.p);
      const pick=options.find(o=>!o.hold && hit(o)) || options.find(o=>!o.hold && onTop(o)) ||
        options.find(o=>o.hold && hit(o)) || options.find(o=>o.hold && onTop(o)) ||
        (!s.hold && !state.held && options.find(o=>o.hold));
      if (pick) return pick;
      state.book=-1;
    }
    // Look-ahead (BEAM, DEPTH) for the 8 front runners. With one piece, a stack ready for a
    // Tetris gave up on it (capping its well with a single) while the I was two pieces away.
    // 8 front runners won 70 of 128 self-play games against 12, at two thirds of the time.
    const top=options.slice(0,8);
    for (const o of top) if (o.next) {
      const best=ahead(o.after,o.next,o.left,o.b2b,o.combo,{danger,limit,tsd,y0:-2+(s.floor||0)});
      if (best>-Infinity) o.v=o.gain+best;
      yield;
    }
    top.sort((a,b)=>b.v-a.v);
    // Now and then a human takes the runner-up, but only while calm: under garbage it cost
    // a quarter of simulated survival. Never in 1v1, where it lost 79 of 192 self-play games.
    if (top[1] && !state.versus && !danger && !s.incoming && Math.random()<human.misplace && top[0].v-top[1].v<10) return top[1];
    return top[0];
  }
  // Planning in one go held the game's main thread for 80ms and more a piece, and it dropped
  // frames. turn() runs it a front runner per task so the game draws in between; tests and
  // self-play take it in one go.
  const decide=s=>{ const g=plan(s); let r; while (!(r=g.next()).done); return r.value; };
  async function planned(s) {
    // Each yield costs 4ms or more, so only once 8ms of planning have gone by.
    let t=performance.now();
    for (const g=plan(s);;) {
      const r=g.next();
      if (r.done) return r.value;
      if (performance.now()-t>=8) { await new Promise(go=>setTimeout(go)); t=performance.now(); }
    }
  }
  function route(o,board) {
    const steps=[];
    let v=o.p.from;
    for (;v.parent;v=v.parent) steps.unshift(v);
    // Occasional wrong tap, corrected straight away, before any soft drop.
    if (!panic() && Math.random()<human.mistap) {
      const end=steps.findIndex(v=>v.move==="down"), at=Math.floor(Math.random()*((end<0?steps.length:end)+1));
      const base=at ? steps[at-1] : v, d=Math.random()<.5 ? -1 : 1;
      if (fits(board,o.kind,base.r,base.x+d,base.y))
        steps.splice(at,0,{move:d<0?"left":"right",r:base.r,x:base.x+d,y:base.y},
          {move:d<0?"right":"left",r:base.r,x:base.x,y:base.y});
    }
    return steps;
  }

  // Feel, in ms. Bursts are short runs of quick pieces.
  const human={tap:[55,145],burstTap:[35,75],think:[160,370],burstThink:[65,150],
    hesitation:[130,310],hesitationChance:.18,
    burstChance:.12,burstPieces:[2,6],misplace:.14,mistap:.18};
  const between=([a,b])=>a+Math.random()*(b-a);
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  // Gravity in rows per second: rows fallen over time watched, between reads of the same
  // piece in the same rotation while only gravity moves it (not during soft or hard drops,
  // and not across rotations, whose kicks shift it). A row changes at a random moment of
  // the watch, so the totals stay true even when a piece is watched for under a row, as on
  // slow floors; older watching fades out over about 5 seconds. Delays shrink with the
  // square so pieces still get placed before they lock as the game speeds up: full length
  // up to 3 rows/s (the first Quick Play floor), a quarter at 6, 10% from 9.5.
  let fallen=null;
  function fall(s,now=performance.now()) {
    const f=fallen, board=String(s.board), {kind,rot,y}=s.active;
    if (f && f.measuring && state.measuring && f.kind===kind && f.rot===rot && f.board===board &&
        y>=f.y && now>f.t) {
      const keep=Math.exp((f.t-now)/5000);
      state.rows=(state.rows||0)*keep+y-f.y;
      state.watched=(state.watched||0)*keep+(now-f.t)/1000;
      if (state.watched>=.5) state.gravity=state.rows/state.watched;
    }
    fallen={kind,rot,board,y,t:now,measuring:state.measuring};
  }
  // Tempo wanders piece by piece, a random walk in log space that drifts back to 1 (about
  // 0.5x to 1.9x, holding for ten or so pieces), so speed comes in spells instead of rising
  // in a straight line with gravity. Garbage coming cuts any slow spell short.
  const drift=incoming=>{
    const noise=.24*(Math.random()+Math.random()+Math.random()-1.5);
    state.tempo=Math.max(-.9,Math.min(.9,.92*(state.tempo||0)+noise));
    if (incoming) state.tempo=Math.min(state.tempo,0);
  };
  // Panic changes search depth and move choice only.
  const panic=()=>(state.height||0)>=14;
  // Against a 1v1 opponent speed is attack: there delays are cut to 20%. Full ones gave 1.46
  // pieces/s, halved 1.56-1.59, 30% 1.73-2.2, against opponents' 1.66-2.10; the frames each
  // key waits to be seen on screen, and planning, are most of what is left.
  // Quick Play plays 1.5x as fast throughout, and twice as fast on the first floors
  // (delays at most half length).
  const gravityPace=()=>Math.max(.1,Math.min(1,(3/(state.gravity||0))**2));
  const fallPace=()=>{ const c=gravityPace(); return state.versus ? c : Math.min(.5,c/1.5); };
  const pace=()=>fallPace()*Math.exp(state.tempo||0)*
    Math.max(.5,Math.min(1,1.5-(state.height||0)/12))*(state.versus ? .2 : 1);
  // Keep the gravity forecast and execution on the same minimum timings: 130ms to think and
  // 35ms a key up to 3.5 rows/s, shrinking with gravity to 17ms and 5ms from 9.5. Fixed ones
  // could not keep up: simulated at 10 rows/s, 1.7 pieces/s against 3.2.
  const duration=(range,ms)=>Math.max((range===human.think ? 130 : 35)*Math.min(1,gravityPace()*4/3),ms*pace());
  // spent: ms already gone on the way (planning), taken off the delay.
  const wait=(normal,burst,extra=0,spent=0)=>sleep(Math.max(0,duration(normal,between(state.burst>0 ? burst : normal)+extra)-spent));
  // rAF callbacks run in registration order, so ours may fire before the game renders.
  // The task queued from rAF runs after every rAF callback, on the frame just drawn.
  const tick=()=>new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve)));
  function stop(reason="Stopped") {
    generation++; state.running=false; message(reason,"");
  }
  function key(action,type,run) {
    // Keys go to the page itself, so other windows may have focus (an opponent playing
    // beside it). A hidden tab stops rendering, so play pauses there.
    if (type==="keydown" && (generation!==run || document.hidden)) throw Error("Paused - tab hidden");
    const [key,code,keyCode]=keys[action];
    state.last=action;
    (document.activeElement || document.body).dispatchEvent(new KeyboardEvent(type,
      {key,code,keyCode,which:keyCode,bubbles:true,cancelable:true,composed:true}));
  }
  async function tap(action,run) {
    // Held across exactly one rendered frame, so the game loop sees the press once
    // even when frames run long.
    key(action,"keydown",run);
    try { await tick(); } finally { key(action,"keyup",run); }
  }
  async function waitFor(run,predicate,locked,frames=120,narrow=false) {
    for (let i=0;i<frames && generation===run;i++) {
      await tick();
      if (generation!==run) return null;
      const started=performance.now(), s=observe(locked,narrow);
      state.readMs=state.readMs*.9+(performance.now()-started)*.1;
      state.observed=s;
      if (s) fall(s);
      if (s && predicate(s)) return s;
    }
    state.issue=readingIssue || "Input sent ("+state.last+"), but the expected move was not visible. Check focus and the game's default controls.";
    return null;
  }
  async function turn(run,s) {
    // "dropped" or "held" on success. Any surprise (gravity lock, kick, misread) returns
    // false so the caller re-reads and re-plans.
    // A board other than the predicted one means the last placement did not go as planned
    // (it locked early or was misread), so the planned combo did not happen. Garbage rising
    // under the predicted stack after no clear is expected and not counted.
    const was=state.predicted || state.recheck, rose=was && [...Array(9).keys()].some(k=>String(s.board.slice(0,20-k))===String(was.slice(k)));
    if (was && !rose) {
      // What went wrong, for the panel: cells off (+ read but not planned, - planned but not
      // read), the rows (from the bottom) and the move.
      const more=s.board.reduce((n,row,y)=>n+bits(row&~was[y]),0), less=s.board.reduce((n,row,y)=>n+bits(was[y]&~row),0);
      const rows=s.board.flatMap((row,y)=>row!==was[y] ? [20-y] : []);
      // In a 1v1 match one turn in ten read a single cell off the plan, low in the stack, after
      // every kind of piece: a misread, not a misplacement, which moves 4 cells. One or two
      // cells off are read once more before the combo is given up.
      // A misplaced piece adds as many cells as it leaves out. One to three cells only added or
      // only missing are an effect drawn over the board (attack numbers, sparks, flares), so
      // the plan is kept; twice in a row at most, in case the plan is what was misread.
      const effect=more!==less && more+less<=3 && (state.kept||0)<2;
      const text=row=>[...Array(10).keys()].map(x=>row>>x & 1 ? "#" : ".").join("");
      const grid=rows.slice(0,3).map(n=>"\n  row "+n+" "+text(was[20-n])+" read "+text(s.board[20-n])).join("");
      if (effect) {
        state.kept=(state.kept||0)+1; state.effects++;
        state.effect="+"+more+"/-"+less+grid;
        s={...s,board:was.slice()};
      } else if (more+less<=2 && !state.recheck) {
        state.recheck=was; state.predicted=null;
        state.issue="Board read "+(more+less)+" cell(s) off the plan, reading again";
        return false;
      } else {
      state.kept=0; state.drifts++; state.combo=-1;
      state.drift="+"+more+"/-"+less+" cells, rows "+rows.at(-1)+"-"+rows[0]+", after "+state.move+(state.recheck ? ", read twice" : "")+grid;
      console.debug("tetr bot drift",state.drift,{planned:was,read:s.board});
      }
    } else { state.kept=0; if (state.recheck) state.rereads=(state.rereads||0)+1; }
    state.predicted=state.recheck=null;
    state.height=shape(s.board).max+(s.floor||0);  // fatigue's permanent lines take rows too
    state.measuring=true;
    const t0=performance.now(), o=await planned(s);
    state.planMs=.8*(state.planMs||0)+.2*(performance.now()-t0);
    if (!o) { state.issue="No reachable landing"; return false; }
    phase((o.hold ? "hold for " : "plan ")+o.kind+" to column "+(o.p.x+corner[o.kind][o.p.r][0]+1));
    const hesitation=Math.random()<human.hesitationChance ? between(human.hesitation) : 0;
    // Planning is part of the think: a deeper search only costs time where it outlasts it.
    await wait(human.think,human.burstThink,hesitation,performance.now()-t0);
    if (o.hold) {
      // Hold works once per piece; a re-plan after a hold must not press it again. Any new
      // piece means it worked (the hold box may have been misread). The same piece still
      // there means the game refused it: play on without hold rather than wait while the
      // piece falls and locks.
      state.held=true;
      await tap("hold",run);
      const v=await waitFor(run,v=>v.active.kind!==s.active.kind,undefined,8);
      if (!v) state.issue="Hold refused";
      return v ? "held" : false;
    }
    // Incoming garbage rises a row a frame while the next piece falls. A stack that only
    // moved up keeps the plan (same column and turn, landing as many rows higher). Up to three
    // cells flickering for a frame (sparkles and text crossing the board) is not a lock, which
    // adds four. Anything else is a surprise and replanned.
    const kind=s.active.kind, queue=s.queue;
    let locked=s.board, shift=0;
    const risen=b=>{
      for (let k=0;k<=8;k++) if (String(b.slice(0,20-k))===String(locked.slice(k))) return k;
      return -1;
    };
    const flicker=b=>b.reduce((n,row,y)=>{ for (let d=row^locked[y];d;d&=d-1) n++; return n; },0)<=3;
    const same=v=>v.active.kind===kind && (risen(v.board)>=0 || flicker(v.board));
    const follow=v=>{ const k=risen(v.board); if (k>0) { locked=v.board; shift+=k; } };
    const at=(v,r,x,y)=>v.active.x===x+corner[kind][r][0] && (y===undefined || v.active.y===y+corner[kind][r][1]) &&
      JSON.stringify(forms[kind][v.active.rot])===JSON.stringify(forms[kind][r]);
    let grounded=false;
    const steps=route(o,locked);
    for (const [i,step] of steps.entries()) {
      phase("key "+(i+1)+"/"+steps.length+" "+step.move);
      if (step.move==="down") {
        // Soft drop runs at the game's soft drop factor (Config > Handling, SDF). The default
        // 6x gravity takes seconds to bring a piece down to a spin at the first league
        // speed, so the rate is shown with a hint while it is under 30 rows/s.
        key("down","keydown",run);
        state.measuring=false;
        const y0=s.active.y, t0=performance.now(), [cx,cy]=corner[kind][step.r];
        // Down is let go once the piece is at the planned row, rests on the stack short of it,
        // or cannot be seen for half a second. Garbage rising under the stack while the piece
        // fell left the planned row out of reach; with down held, every new piece then dropped
        // straight down the middle for 10 seconds (two rounds lost in one match).
        let unread=0;
        try {
          for (let f=0;f<600;f++) {
            const v=await waitFor(run,()=>true,locked,1,true);
            if (generation!==run) return false;
            if (!v) { if (++unread>=30) break; continue; }
            unread=0; s=v;
            if (!same(v)) break;
            follow(v);
            const bx=v.active.x-cx, by=v.active.y-cy;
            if (by>=step.y-shift || !fits(locked,kind,step.r,bx,by+1)) break;
          }
        }
        // Measuring stays off for the rest of the piece: the game sees the key released a
        // frame or two late, and those soft-drop rows read as gravity.
        finally { key("down","keyup",run); }
        if (s && s.active.y-y0>=4) state.softDrop=(s.active.y-y0)/((performance.now()-t0)/1000);
        grounded=true;
      } else {
        await wait(human.tap,human.burstTap);
        await tap(step.move,run);
        // In the air, shifts go back to back and only the last of a run is waited on to show
        // (waiting on each, a frame or two apiece, was most of a piece's time). Turns are
        // always waited on, as is every key on the stack: a kick other than the one planned
        // sent the shifts after it the wrong way. A shift that did not take shows as the wrong
        // spot at the end of the run, and the piece is replanned from where it is.
        const next=steps[i+1];
        if (!grounded && "leftright".includes(step.move) && next && next.move!=="down") continue;
        // Gravity moves the piece while it travels; once grounded the row must match too.
        // A key shows within a frame or two; anything else is replanned from where the
        // piece really is instead of waiting while it falls and locks.
        s=await waitFor(run,v=>{
          if (!same(v)) return true;
          follow(v);
          return at(v,step.r,step.x,grounded ? step.y-shift : undefined);
        },locked,8,true);
      }
      if (!s) return false;
      if (!same(s)) { state.issue="Piece locked or changed mid-move"; return false; }
      follow(s);
    }
    const p=o.p;
    if (!at(s,p.r,p.x)) { state.issue="Piece is not where the route ended"; return false; }
    let y=s.active.y-corner[kind][p.r][1];
    while (fits(locked,kind,p.r,p.x,y+1)) y++;
    if (y!==p.y-shift) { state.issue="Visible landing changed before drop"; return false; }
    await wait(human.tap,human.burstTap);
    state.measuring=false;
    phase("drop");
    await tap("drop",run);
    state.predicted=shift ? null : o.landed.next;
    state.move=o.kind+(o.landed.lines ? " clearing "+o.landed.lines : "")+(o.p.spin ? " spin" : "")+(o.p.sd ? " soft drop" : "");
    // The next board is read once it has at least the rows planned, garbage included, or after
    // 250ms when it has fewer (less garbage came than the meter showed). Due garbage rises a row
    // at a time, and planned mid-rise an I was laid flat over its well; while fatigue's lines
    // and garbage animate in, the board briefly reads empty.
    state.expect=!shift && {rows:o.after.filter(Boolean).length,until:performance.now()+250};
    // Combo and back-to-back follow the planned clear; the screen shows neither reliably.
    const {lines,spin}=o.landed;
    state.combo=lines ? state.combo+1 : -1;
    state.b2b=lines===4 || spin && lines ? state.b2b+1 : lines ? 0 : state.b2b;
    if (o.landed.lines===4) state.tetrises++;
    if (o.landed.spin) state.spins++;
    const board=String(locked), expected=String(state.predicted);
    const v=await waitFor(run,v=>String(v.board)!==board || v.queue!==queue ||
      v.active.kind!==kind || v.active.y<s.active.y);
    // The planned board with the next piece over it has settled: play() need not read it again.
    if (v && String(v.board)===expected && v.queue!==queue && settled(v)) state.next=v;
    return v ? "dropped" : false;
  }
  const settled=v=>!state.expect || v.board.filter(Boolean).length>=state.expect.rows || performance.now()>state.expect.until;
  async function play() {
    if (state.running) return;
    const run=++generation;
    Object.assign(state,{running:true,turns:0,misses:0,missed:{},combo:-1,b2b:0,predicted:null,recheck:null,next:null,expect:false,rereads:0,drift:"",drifts:0,effect:"",effects:0,kept:0,began:performance.now(),held:false,slowest:0,readMs:0,gravity:0,rows:0,watched:0,measuring:false,
      burst:0,tempo:0,height:0,tetrises:0,spins:0});
    geometry=null; lastScan=-Infinity;
    // Longest gap between rendered frames, shown so stutter can be measured.
    let previous=performance.now();
    const measure=now=>{
      if (generation!==run) return;
      state.slowest=Math.max(state.slowest,now-previous); previous=now;
      requestAnimationFrame(measure);
    };
    requestAnimationFrame(measure);
    message("Reading board");
    let fails=0;
    try {
      while (generation===run) try {
        // Two identical reads in a row: line-clear and spawn animations have settled. The
        // predicted stack lets a piece that already landed be read during its lock delay.
        let last;
        phase("reading");
        const s=state.next || await waitFor(run,v=>{ const b=String(v.board)+v.active.kind, ok=b===last; last=b;
          return ok && settled(v); },state.predicted);
        state.expect=false; state.next=null;
        const result=s && await turn(run,s);
        if (generation!==run) return;
        if (!result) { state.misses++; state.missed[state.issue]=(state.missed[state.issue]||0)+1; }
        if (result==="held") fails=0;
        else if (result) {
          fails=0; state.turns++; state.held=false;
          drift(s.incoming);
          if (state.burst>0) state.burst--;
          else if (Math.random()<human.burstChance) state.burst=Math.round(between(human.burstPieces));
          message("Playing - "+state.turns+" drops, "+state.tetrises+" tetrises, "+state.spins+" T-spins"+
            (state.burst ? " (burst)" : "")+"\nIncoming "+s.incoming+" ("+s.ready+" due)"+
            (state.versus ? ", 1v1 opponent "+(state.rival ? state.rival.height+" high +"+state.rival.incoming : "unread") : "")+", combo "+Math.max(0,state.combo)+", b2b "+state.b2b+"\nGravity "+state.gravity.toFixed(1)+" rows/s"+
            (state.softDrop ? ", soft drop "+Math.round(state.softDrop)+" rows/s"+(state.softDrop<30 ? " (raise SDF in Config > Handling)" : "") : "")+"\n"+state.drifts+" drifts"+(state.drift ? " (last: "+state.drift+")" : "")+", "+(state.rereads||0)+" misreads fixed by reading again"+
            "\n"+state.effects+" effects over the board ignored"+(state.effect ? " (last: "+state.effect+")" : "")+
            "\n"+(state.turns/((performance.now()-state.began)/1000)).toFixed(2)+" pieces/s, plan "+Math.round(state.planMs||0)+"ms, pixels "+Math.round(state.fullMs||0)+"ms full "+Math.round(state.narrowMs||0)+"ms board only"+
            "\nSlowest frame "+Math.round(state.slowest)+
            "ms, read "+state.readMs.toFixed(1)+"ms, "+state.misses+" misses"+(state.misses ? " (last: "+state.issue+")" : ""));
          state.slowest=0;
        } else if (++fails>=3) message("Waiting - "+state.issue);
      } catch (err) {
        // A hidden tab or a stop ends play. Any other error is one bad turn: once it ended
        // the whole match, and the pieces fell down the middle from then on.
        if (generation!==run || document.hidden) throw err;
        console.error(err);
        state.misses++; state.issue="Error: "+err.message;
        message("Waiting - "+state.issue);
        await sleep(100);
      }
    } catch (err) { if (run===generation) stop(err.message); }
  }
  addEventListener("keydown",event=>{
    if (!event.isTrusted || (event.code!=="Backquote" && event.code!=="Backslash")) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.repeat) return;
    if (event.code==="Backslash") { details=!details; message(state.message); }
    else if (state.running) stop();
    else play();
  },true);
  window.tetrScreenBot={drift,state,start:play,stop,observe,decide,land,shape,score,attack,fall,pace,debug:()=>debugInfo};
})();
