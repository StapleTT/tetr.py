// ==UserScript==
// @name         TETR.IO screen player
// @namespace    tetr.py
// @version      2.37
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
  const state = {running: false, message: "Screen player ready - F8 starts", turns: 0, observed: null, predicted: null, drifts: 0, combo: -1, b2b: 0};
  let frame, geometry, panel, generation = 0, buffer = new Uint8Array(0);
  let readingIssue, debugInfo, lastScan=-Infinity, lostSince=0, pieceless=0, home, fullSince=0;
  // The panel also shows what the bot is doing right now, so a screen recording shows
  // where it spends its time.
  let doing = "";
  function message(value, now = doing) {
    state.message = value; doing = now;
    if (!panel) {
      panel = document.createElement("output");
      panel.style.cssText = "position:fixed;bottom:4px;left:4px;z-index:2147483647;background:#171717;color:white;padding:4px;font:13px sans-serif;pointer-events:none";
      document.documentElement.append(panel);
    }
    panel.textContent = value + (doing ? " · " + doing : "");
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
    return [3,...[.12,.45,.78,.95].map(n => n*20*g.cell)].every(d => edge(g.x,g.bottom-d) &&
      edge(g.right,g.bottom-d)) && samples.every(n => edge(g.x+n*10*g.cell,g.bottom)) &&
      (color === "orange" ? clear(g.bottom-3) && clear(g.bottom-10*g.cell) :
        samples.every(n => !edge(g.x+n*10*g.cell,g.bottom-3)) && !edge(g.x+5*g.cell,g.bottom-10*g.cell));
  }
  function locate() {
    // A bottom border joins two upright borders. The garbage meter sits beside the board
    // (right in solo, left in versus) and the bottom border runs under it, so every
    // upright crossing the run is tried as either side. Geometry uses inner edges.
    // The largest board wins; on a tie the first found, the leftmost, which is the
    // player's own board in 1v1.
    let best;
    for (let y = frame.height-1; y >= 8; y--) {
      // Runs of 40+ are wanted, so sampling every 20px cannot miss one. A border pixel
      // has board interior just above it.
      for (let x = 0; x < frame.width;) {
        const color = borderColor(x,y);
        if (!color || borderColor(x,y-3) === color) { x += 20; continue; }
        let start = x;
        while (start > 0 && borderColor(start-1,y) === color) start--;
        while (x < frame.width && borderColor(x,y) === color) x++;
        const end = x-1, above = y-8, len = end-start;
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
          if (right-left < 40 || cell < (best?.cell ?? 0)+.5 || y < cell*20-5) continue;
          let bottom = y;
          while (borderColor(left+cell/2,bottom-1) === color) bottom--;
          const g = {x:left, right, bottom, cell};
          // A second upright just inside an edge means the span takes in a neighbour, such as
          // the garbage meter beside the board.
          const upright = c => [.12,.45,.78].filter(n => borderColor(c,bottom-n*20*cell) === color).length >= 2;
          let inside = false;
          for (let d = 2; d < 1.5*cell && !inside; d++) inside = upright(left+d) || upright(right-d);
          if (!inside && valid(g, color)) best = g;
        }
      }
    }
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
    // Quick Play frame around them is orange, which reads as an L.
    for (let row = 1.25; row < (limit===1 ? 4 : 15.75) && result.length<limit; row+=.25) {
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
  function garbage(g) {
    // Incoming garbage fills the meter from the bottom, one cell per line: yellow while on
    // its way, red once due. Its interior spans .15-.85 cells left of the board (the bar on
    // the right in solo is Zen's level). Both colours are dim (brightest channel 75-145) and
    // saturated (.85+); frames and the danger flash are brighter, the brick wall greyer.
    // Red ("Z" hue) sits under yellow ("O" hue): incoming counts both, ready only the red.
    const meter=(x,y)=>{
      const p=pixel(x,y);
      return Math.max(...p)<=170 && colour(p,.8,50);
    };
    let top=0, due=0;
    for (let row=.125; row<20 && row-top<=.75; row+=.25) for (const d of [.3,.45,.6]) {
      const k=meter(g.x-d*g.cell,g.bottom-row*g.cell);
      if (k!=="Z" && k!=="O") continue;
      top=row;
      if (k==="Z" && row-due<=.75) due=row;
      break;
    }
    return {incoming:Math.round(top),ready:Math.round(due)};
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
  function observe(locked) {
    readingIssue = "Game canvas unavailable. Start a game and press F8.";
    const source = document.querySelector("canvas#pixi, #pixi canvas"), gl = source && contexts.get(source);
    if (!gl || gl.isContextLost()) return null;
    const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
    if (frame?.W!==W || frame?.H!==H) geometry=null;
    const read=(ox,oy,w,h)=>{
      if (buffer.length<w*h*4) buffer=new Uint8Array(w*h*4);
      const bound=gl.getParameter(gl.FRAMEBUFFER_BINDING);
      if (bound) gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      gl.readPixels(ox,H-oy-h,w,h,gl.RGBA,gl.UNSIGNED_BYTE,buffer);
      if (bound) gl.bindFramebuffer(gl.FRAMEBUFFER,bound);
      frame={ox,oy,width:w,height:h,W,H,data:buffer,premultiplied:gl.getContextAttributes().premultipliedAlpha};
    };
    readingIssue = "Board frame not visible. Check that the board border is visible.";
    const now=performance.now();
    if (geometry) {
      // Only the board, hold and queue are read. One spare cell on each side keeps a
      // bumped board inside the area.
      const {x,right,bottom,cell}=geometry;
      const ox=Math.max(0,Math.floor(x-6*cell)), oy=Math.max(0,Math.floor(bottom-24*cell));
      read(ox,oy,Math.min(W,Math.ceil(right+6*cell))-ox,Math.min(H,Math.ceil(bottom+cell+2))-oy);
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
    }
    // A full scan costs several frames, so it runs at most once a second, and only with no
    // board, a lost one, or one that has shown no piece for a second. Spectated mini boards
    // show before our own, so a larger board replaces the current one. One the same size
    // only replaces a board that shows no piece: background art (framed paintings) can
    // pass for a board while the real frame is a colour the reader does not know.
    if ((!geometry || lostSince || pieceless && now-pieceless>1000) && now-lastScan>=1000) {
      lastScan=now;
      read(0,0,W,H);
      const found=locate();
      if (found && (!geometry || found.cell>geometry.cell+.5 ||
          pieceless && now-pieceless>1000 && found.cell>=geometry.cell-.5)) {
        geometry=home=found; lostSince=0; pieceless=0;
      }
    }
    if (!geometry) return null;
    const {x,bottom,cell}=geometry, cells=new Map(), board=Array(20).fill(0);
    for (let y=-2;y<20;y++) for (let col=0;col<10;col++) {
      const votes={};
      for (const [dx,dy] of [[.5,.5],[.3,.3],[.7,.3],[.3,.7],[.7,.7]]) {
        const p=pixel(x+(col+dx)*cell,bottom+(y-20+dy)*cell);
        // Above the board only the lit active piece belongs (brightest channel 220+); the
        // Quick Play brick wall there is as saturated but under 140.
        // Garbage is grey at 66-78; the ghost piece stays under 47 and empty cells under 27,
        // except where a floor's background art shows through the board: up to 58 there.
        const k=colour(p, y<0 ? .58 : .32, y<0 ? 170 : 85) || (y>=0 && Math.min(...p)>61 ? "garbage" : "");
        votes[k]=(votes[k]||0)+1;
      }
      const k=Object.keys(votes).find(k=>k && votes[k]>=3);
      if (k) { cells.set(y*10+col,k); if (y>=0) board[y]|=1<<col; }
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
    let candidates=[];
    if (locked) candidates=find(new Map([...cells].filter(([i])=>{
      const y=Math.floor(i/10), x=i-y*10; return y<0 || !(locked[y]>>x & 1);
    })),false);
    if (candidates.length!==1) {
      // Garbage can push a locked piece up over a garbage hole so it looks unsupported;
      // the piece in play is then the topmost one.
      candidates=find(cells,true).sort((a,b)=>a.y-b.y);
      if (candidates.length>1 && candidates[0].y<candidates[1].y) candidates.length=1;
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
    return {board,active,hold:previews(geometry,-5.2,-1.5,1),queue:previews(geometry,11,14.8,5),...garbage(geometry)};
  }

  const occupied=(board,x,y)=>x<0 || x>9 || y>19 || y>=0 && (board[y]>>x & 1);
  const fits=(board,kind,r,x,y)=>boxes[kind][r].every(([a,b])=>!occupied(board,x+a,y+b));
  // I, S and Z look identical in states 0/2 and R/L, so they only use 0 and R; the
  // state read from the screen then always matches the game's.
  const rotations=(kind,r)=>kind==="O" ? [] : "ISZ".includes(kind) ? [r ? ["ccw",0] : ["cw",1]] :
    [["cw",(r+1)%4],["ccw",(r+3)%4]];
  // Rows the piece falls, from the measured gravity, before the first key (the think delay
  // and two settling reads) and with each key after (about 65ms: tap delay, the held frame
  // and the read that confirms it). Planning for a piece already on the stack while it is
  // still in the air picks the wrong kicks. At very high gravity it reaches the stack at
  // once and slides and turns along the surface.
  const falls=()=>{
    const g=state.gravity||0;
    return {lead:g*((human.think[0]+human.think[1])/2000*pace()+.035),key:g*.065};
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
      if (v.y>=-4 && !seen.has(key)) { seen.add(key); queue.push(v); }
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
    const cells=boxes[kind][p.r].map(([a,b])=>[p.x+a,p.y+b]);
    if (cells.some(([,y])=>y<0)) return null;
    let spin="";
    if (kind==="T" && p.spin) {
      // Three-corner rule; both corners on the pointed side (or the last kick) make it full.
      const filled=([a,b])=>occupied(board,p.x+a,p.y+b);
      const corners=[[0,0],[2,0],[0,2],[2,2]].filter(filled).length;
      const front=[[[0,0],[2,0]],[[2,0],[2,2]],[[0,2],[2,2]],[[0,0],[0,2]]][p.r].every(filled);
      if (corners>=3) spin=front || p.kick===4 ? "full" : "mini";
    }
    const placed=board.slice();
    for (const [x,y] of cells) placed[y]|=1<<x;
    const kept=placed.filter(row=>row!==1023), lines=20-kept.length;
    return {next:[...Array(lines).fill(0),...kept],lines,spin,clear:lines>0 && kept.every(row=>!row)};
  }
  function tslot(board) {
    // T-spin double slot: a T-shaped gap pointing down under one overhang, with the arms
    // resting on the row below. 1 when both rows are otherwise complete, less while
    // they are still being built.
    let best=0;
    for (let y=0;y<18;y++) for (let x=0;x<8;x++) {
      if (board[y+1]>>x & 7 || board[y+2]>>x+1 & 1 || occupied(board,x+1,y)) continue;
      if (!occupied(board,x,y+2) || !occupied(board,x+2,y+2) || occupied(board,x,y)===occupied(board,x+2,y)) continue;
      let missing=0;
      for (let c=0;c<10;c++) {
        if ((c<x || c>x+2) && !(board[y+1]>>c & 1)) missing++;
        if (c!==x+1 && !(board[y+2]>>c & 1)) missing++;
      }
      best=Math.max(best,missing ? Math.max(0,.6-.15*missing) : 1);
    }
    return best;
  }
  function shape(board) {
    const h=[]; let holes=0;
    for (let c=0;c<10;c++) {
      let top=20;
      for (let y=0;y<20;y++) if (board[y]>>c & 1) top=Math.min(top,y); else if (top<20) holes++;
      h.push(20-top);
    }
    let bump=0, ready=0;
    for (let c=1;c<9;c++) bump+=Math.abs(h[c]-h[c-1]);
    for (let y=19;y>=0 && (board[y]&511)===511 && !(board[y]&512);y--) ready++;
    return {h,holes,bump,ready,max:Math.max(...h),sum:h.slice(0,9).reduce((a,b)=>a+b,0)};
  }
  // Aggressive: column 10 is kept open for Tetrises, small clears are discouraged until
  // the stack gets high, and T-spins and all clears pay most.
  function reward({lines,spin,clear},danger) {
    if (clear) return 50;
    if (spin==="full") return [1,8,28,36][lines];
    if (spin==="mini") return lines ? 2 : .5;
    return danger ? 4*lines : [0,-6,-3,-2,30][lines];
  }
  // tsd: a T is in hold or the next three, so a T-spin slot will be used soon; without
  // one a slot is only a gap the stack grows around.
  function score(board,danger,limit,tsd) {
    const f=shape(board);
    return -6*f.holes - .7*f.bump - .12*f.sum - (danger ? 0 : .5)*f.h[9] + .6*Math.min(f.ready,4) +
      (tsd ? 14*tslot(board) : 0) - (f.max>limit ? 1.5*(f.max-limit)**2 : 0);
  }
  // Lines sent by a clear, TETR.IO style. b2b: difficult clears (quads, spins) in a row so
  // far; combo: clears in a row so far, -1 for none. Back-to-back adds 1 and the combo
  // multiplies; from the third clear in a row even singles send.
  // ponytail: surge (the burst sent when a long back-to-back chain breaks) is left out.
  function attack({lines,spin,clear},b2b,combo) {
    if (!lines) return 0;
    const c=combo+1, hard=lines===4 || spin;
    const base=(spin==="full" ? 2*lines : spin==="mini" ? lines-1 : [0,0,1,2,4][lines])+(hard && b2b>0 ? 1 : 0);
    return Math.floor(Math.max(base*(1+.25*c),c>1 ? Math.log1p(1.25*c) : 0))+(clear ? 10 : 0);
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
  function ahead(board,kinds,left,b2b,combo,danger,limit,tsd) {
    const outs=[];
    for (const p of drops(board,kinds[0])) {
      const l=land(board,kinds[0],p);
      if (!l) continue;
      const sent=attack(l,b2b,combo), r=Math.min(8,Math.max(0,left-sent));
      const next=r ? raise(l.next,r) : l.next;
      const gain=reward(l,danger)+3*Math.min(sent,left)-(l.next.slice(0,r).some(Boolean) ? 1000 : 0);
      outs.push({l,next,gain,left:Math.max(0,left-sent-r),v:gain+score(next,danger,limit,tsd)});
    }
    if (kinds.length<2) return Math.max(...outs.map(o=>o.v));
    return Math.max(...outs.sort((a,b)=>b.v-a.v).slice(0,4).map(({l,next,gain,left})=>gain+ahead(next,kinds.slice(1),
      left,l.lines===4 || l.spin && l.lines ? b2b+1 : l.lines ? 0 : b2b,l.lines ? combo+1 : -1,danger,limit,tsd)));
  }
  function decide(s) {
    // Garbage that is due (red) rises on the next placement that clears nothing, up to 8
    // lines at a time. A clear only holds it back, so only the lines its attack cancels
    // (oldest, red, first) are spared; the rest is counted as risen whatever is placed.
    // Quick Play sends big spikes from the first floor and bigger ones higher up, so the
    // stack is kept low, lower as gravity rises: height penalties start at 8 rows up to
    // 3 rows/s, down to 7 rows from 8 rows/s.
    const limit=8-Math.min(1,Math.max(0,((state.gravity||0)-3)/5));
    const tsd=s.hold==="T" || (s.queue||"").slice(0,3).includes("T");
    const incoming=s.incoming||0, danger=shape(s.board).max+incoming>=limit+2, options=[];
    const consider=(kind,spots,next,hold)=>{
      for (const p of spots) {
        const landed=land(s.board,kind,p);
        if (!landed) continue;
        const sent=attack(landed,state.b2b,state.combo), rise=Math.min(8,Math.max(0,(s.ready||0)-sent));
        const after=rise ? raise(landed.next,rise) : landed.next;
        const topped=landed.next.slice(0,rise).some(Boolean);
        // Fewer keys and soft drops only win ties; flashy routes stay when they score.
        const gain=reward(landed,danger)+3*Math.min(sent,incoming)-(topped ? 1000 : 0)
          -.03*p.n-.4*p.sd; // the search's route cost
        // What is still coming after this piece (yellow, and red beyond the cap of 8), and
        // the combo and back-to-back the next piece would continue, for the look-ahead.
        const left=Math.max(0,incoming-sent-rise), {lines,spin}=landed;
        const combo=lines ? state.combo+1 : -1, b2b=lines===4 || spin && lines ? state.b2b+1 : lines ? 0 : state.b2b;
        options.push({kind,p,landed,after,next,hold,gain,left,combo,b2b,v:gain+score(after,danger,limit,tsd)});
      }
    };
    const kind=s.active.kind, [cx,cy]=corner[kind][s.active.rot];
    const q=s.queue||"";
    consider(kind,search(s.board,kind,s.active.rot,s.active.x-cx,s.active.y-cy),q.slice(0,2),false);
    const other=s.hold || s.queue[0];
    if (!state.held && other && other!==kind)
      consider(other,search(s.board,other,0,3,-2),s.hold ? q.slice(0,2) : q.slice(1,3),true);
    options.sort((a,b)=>b.v-a.v);
    // Two pieces of look-ahead for the front runners. With one, a stack ready for a Tetris
    // gave up on it (capping its well with a single) while the I was two pieces away.
    const top=options.slice(0,12);
    for (const o of top) if (o.next) {
      const best=ahead(o.after,o.next,o.left,o.b2b,o.combo,danger,limit,tsd);
      if (best>-Infinity) o.v=o.gain+best;
    }
    top.sort((a,b)=>b.v-a.v);
    // Now and then a human takes the runner-up.
    if (top[1] && Math.random()<human.misplace && top[0].v-top[1].v<10) return top[1];
    return top[0];
  }
  function route(o,board) {
    const steps=[];
    let v=o.p.from;
    for (;v.parent;v=v.parent) steps.unshift(v);
    // Occasional wrong tap, corrected straight away, before any soft drop.
    if (Math.random()<human.mistap) {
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
    burstChance:.08,burstPieces:[2,5],misplace:.14,mistap:.18};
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
  const pace=()=>Math.max(.1,Math.min(1,(3/(state.gravity||0))**2));
  const wait=(normal,burst,extra=0)=>sleep((between(state.burst>0 ? burst : normal)+extra)*pace());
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
  async function waitFor(run,predicate,locked,frames=120) {
    for (let i=0;i<frames && generation===run;i++) {
      await tick();
      if (generation!==run) return null;
      const started=performance.now(), s=observe(locked);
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
    // (it locked early, or garbage rose after no clear), so the planned combo did not happen.
    if (state.predicted && String(state.predicted)!==String(s.board)) { state.drifts++; state.combo=-1; }
    state.predicted=null;
    state.measuring=true;
    const o=decide(s);
    if (!o) { state.issue="No reachable landing"; return false; }
    phase((o.hold ? "hold for " : "plan ")+o.kind+" to column "+(o.p.x+corner[o.kind][o.p.r][0]+1));
    const hesitation=Math.random()<human.hesitationChance ? between(human.hesitation) : 0;
    await wait(human.think,human.burstThink,hesitation);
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
    // moved up keeps the plan (same column and turn, landing as many rows higher). A cell or
    // two flickering for a frame (sparkles and text crossing the board) is not a lock, which
    // adds four. Anything else is a surprise and replanned.
    const kind=s.active.kind;
    let locked=s.board, shift=0;
    const risen=b=>{
      for (let k=0;k<=8;k++) if (String(b.slice(0,20-k))===String(locked.slice(k))) return k;
      return -1;
    };
    const flicker=b=>b.reduce((n,row,y)=>{ for (let d=row^locked[y];d;d&=d-1) n++; return n; },0)<=2;
    const same=v=>v.active.kind===kind && (risen(v.board)>=0 || flicker(v.board));
    const follow=v=>{ const k=risen(v.board); if (k>0) { locked=v.board; shift+=k; } };
    const at=(v,r,x,y)=>v.active.x===x+corner[kind][r][0] && (y===undefined || v.active.y===y+corner[kind][r][1]) &&
      JSON.stringify(forms[kind][v.active.rot])===JSON.stringify(forms[kind][r]);
    let grounded=false;
    const steps=route(o,locked);
    for (const [i,step] of steps.entries()) {
      phase("key "+(i+1)+"/"+steps.length+" "+step.move);
      if (step.move==="down") {
        key("down","keydown",run);
        state.measuring=false;
        try { s=await waitFor(run,v=>!same(v) || v.active.y>=step.y-shift+corner[kind][step.r][1],locked,600); }
        // Measuring stays off for the rest of the piece: the game sees the key released a
        // frame or two late, and those soft-drop rows read as gravity.
        finally { key("down","keyup",run); }
        grounded=true;
      } else {
        await wait(human.tap,human.burstTap);
        await tap(step.move,run);
        // Gravity moves the piece while it travels; once grounded the row must match too.
        // A key shows within a frame or two; anything else is replanned from where the
        // piece really is instead of waiting while it falls and locks.
        s=await waitFor(run,v=>{
          if (!same(v)) return true;
          follow(v);
          return at(v,step.r,step.x,grounded ? step.y-shift : undefined);
        },locked,8);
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
    const before=s;
    state.measuring=false;
    phase("drop");
    await tap("drop",run);
    state.predicted=shift ? null : o.landed.next;
    // Combo and back-to-back follow the planned clear; the screen shows neither reliably.
    const {lines,spin}=o.landed;
    state.combo=lines ? state.combo+1 : -1;
    state.b2b=lines===4 || spin && lines ? state.b2b+1 : lines ? 0 : state.b2b;
    if (o.landed.lines===4) state.tetrises++;
    if (o.landed.spin) state.spins++;
    const board=String(locked);
    return await waitFor(run,v=>String(v.board)!==board || v.queue!==before.queue ||
      v.active.kind!==kind || v.active.y<s.active.y) ? "dropped" : false;
  }
  async function play() {
    if (state.running) return;
    const run=++generation;
    Object.assign(state,{running:true,turns:0,misses:0,missed:{},combo:-1,b2b:0,predicted:null,drifts:0,held:false,slowest:0,readMs:0,gravity:0,rows:0,watched:0,measuring:false,
      burst:0,tetrises:0,spins:0});
    geometry=null; lastScan=-Infinity;
    // Longest gap between rendered frames, shown so stutter can be measured.
    let previous=performance.now();
    const measure=now=>{
      if (generation!==run) return;
      state.slowest=Math.max(state.slowest,now-previous); previous=now;
      requestAnimationFrame(measure);
    };
    requestAnimationFrame(measure);
    message("Reading board - F8 stops");
    let fails=0;
    try {
      while (generation===run) {
        // Two identical reads in a row: line-clear and spawn animations have settled. The
        // predicted stack lets a piece that already landed be read during its lock delay.
        let last;
        phase("reading");
        const s=await waitFor(run,v=>{ const b=String(v.board)+v.active.kind, ok=b===last; last=b; return ok; },state.predicted);
        const result=s && await turn(run,s);
        if (generation!==run) return;
        if (!result) { state.misses++; state.missed[state.issue]=(state.missed[state.issue]||0)+1; }
        if (result==="held") fails=0;
        else if (result) {
          fails=0; state.turns++; state.held=false;
          if (state.burst>0) state.burst--;
          else if (Math.random()<human.burstChance) state.burst=Math.round(between(human.burstPieces));
          message("Playing - "+state.turns+" drops, "+state.tetrises+" tetrises, "+state.spins+" T-spins"+
            (state.burst ? " (burst)" : "")+" | incoming "+s.incoming+" ("+s.ready+" due), combo "+Math.max(0,state.combo)+", b2b "+state.b2b+", gravity "+state.gravity.toFixed(1)+" rows/s, "+state.drifts+" drifts, slowest frame "+Math.round(state.slowest)+
            "ms, read "+state.readMs.toFixed(1)+"ms, "+state.misses+" misses"+(state.misses ? " (last: "+state.issue+")" : "")+" - F8 stops");
          state.slowest=0;
        } else if (++fails>=3) message("Waiting - "+state.issue+" - F8 stops");
      }
    } catch (err) { if (run===generation) stop(err.message); }
  }
  addEventListener("keydown",event=>{
    if (!event.isTrusted || event.code!=="F8") return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.repeat) return;
    if (state.running) stop();
    else play();
  },true);
  window.tetrScreenBot={state,start:play,stop,observe,decide,land,attack,fall,pace,debug:()=>debugInfo};
})();
