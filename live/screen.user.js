// ==UserScript==
// @name         TETR.IO screen player
// @namespace    tetr.py
// @version      1.1
// @match        https://tetr.io/*
// @run-at       document-start
// @grant        none
// @sandbox      raw
// @noframes
// ==/UserScript==
(() => {
  "use strict";
  if (window.tetrScreenBot) return;
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, options, ...rest) {
    if (["webgl", "webgl2", "experimental-webgl"].includes(type))
      options = {...options, preserveDrawingBuffer: true};
    return original.call(this, type, options, ...rest);
  };

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", {willReadFrequently: true});
  const keys = {
    cw: ["ArrowUp", "ArrowUp", 38], ccw: ["z", "KeyZ", 90],
    left: ["ArrowLeft", "ArrowLeft", 37], right: ["ArrowRight", "ArrowRight", 39],
    hold: ["c", "KeyC", 67], drop: [" ", "Space", 32]
  };
  const state = {running: false, message: "Screen player ready - F8 starts", turns: 0, observed: null, predicted: null, drifts: 0};
  let frame, geometry, panel, generation = 0;
  let readingIssue;
  function message(value) {
    state.message = value;
    if (!panel) {
      panel = document.createElement("output");
      panel.style.cssText = "position:fixed;bottom:4px;left:4px;z-index:2147483647;background:#171717;color:white;padding:4px;font:13px sans-serif;pointer-events:none";
      document.documentElement.append(panel);
    }
    panel.textContent = value;
  }
  if (document.body) message(state.message);
  else document.addEventListener("DOMContentLoaded",()=>message(state.message),{once:true});
  function pixel(x, y) {
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) return [0,0,0];
    const i = (y * frame.width + x) * 4;
    return [frame.data[i], frame.data[i+1], frame.data[i+2]];
  }
  const white = (x,y) => { const p = pixel(x,y); return Math.min(...p) > 150 && Math.max(...p)-Math.min(...p) < 45; };
  function valid(g) {
    return g && [.12,.45,.78,.95].every(n => white(g.x,g.bottom-n*20*g.cell) &&
      white(g.right,g.bottom-n*20*g.cell)) && [.15,.5,.85].every(n => white(g.x+n*10*g.cell,g.bottom));
  }
  function locate() {
    // A continuous bottom border joins two upright borders. Prefer the largest board.
    let best;
    for (let y = frame.height-1; y >= 0; y--) {
      for (let x = 0; x < frame.width;) {
        if (!white(x,y)) { x++; continue; }
        const left = x++;
        while (x < frame.width && white(x,y)) x++;
        const width = x-left-1;
        if (width < 40 || width <= (best?.cell ?? 0)*10 || y < width*2-5) continue;
        for (let inset = 0; inset <= 3; inset++) {
          const g = {x:left+inset, right:x-1-inset, bottom:y, cell:(width-2*inset)/10};
          if (valid(g)) { best = g; break; }
        }
      }
    }
    return best;
  }
  const hues = {Z:0,L:30,O:58,S:112,I:182,J:225,T:280};
  function colour([r,g,b]) {
    const hi = Math.max(r,g,b), lo = Math.min(r,g,b), d = hi-lo;
    if (hi < 85 || d < hi*.32) return "";
    const h = ((hi===r ? (g-b)/d : hi===g ? 2+(b-r)/d : 4+(r-g)/d)*60+360)%360;
    const distance = k => Math.min(Math.abs(h-hues[k]),360-Math.abs(h-hues[k]));
    return Object.keys(hues).reduce((a,b) => distance(a)<distance(b)?a:b);
  }
  function previews(g,left,right,limit) {
    const result = [];
    let sum = [0,0,0], count = 0, gap = 0;
    const flush = () => {
      if (count >= 3) result.push(colour(sum.map(v => v/count)));
      sum = [0,0,0]; count = 0;
    };
    for (let row = -.5; row < (limit===1 ? 4 : 18) && result.length<limit; row+=.25) {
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
  const patterns = {T:[".X.","XXX"],J:["X..","XXX"],L:["..X","XXX"],O:["XX","XX"],
    I:["XXXX"],S:[".XX","XX."],Z:["XX.",".XX"]};
  function normalize(points) {
    const x = Math.min(...points.map(p=>p[0])), y = Math.min(...points.map(p=>p[1]));
    return points.map(([a,b])=>[a-x,b-y]).sort((a,b)=>a[1]-b[1] || a[0]-b[0]);
  }
  const forms = {};
  for (const [kind,rows] of Object.entries(patterns)) {
    let points = rows.flatMap((row,y)=>Array.from(row,(v,x)=>v==="X"?[x,y]:null).filter(Boolean));
    forms[kind]=[];
    for (let i=0;i<4;i++) {
      points=normalize(points);
      forms[kind].push(points);
      points=points.map(([x,y])=>[-y,x]);
    }
  }
  function observe() {
    readingIssue = "Game canvas unavailable. Start a game and press F8.";
    const source = document.querySelector("canvas#pixi, #pixi canvas");
    if (!source?.width || !source.height) return null;
    if (canvas.width!==source.width || canvas.height!==source.height) {
      canvas.width=source.width; canvas.height=source.height; geometry=null;
    }
    ctx.drawImage(source,0,0);
    frame=ctx.getImageData(0,0,canvas.width,canvas.height);
    readingIssue = "Board frame not visible. Check that the white board border is visible.";
    if (!valid(geometry)) geometry=locate();
    if (!geometry) return null;
    const {x,bottom,cell}=geometry, cells=new Map(), board=Array(20).fill(0);
    for (let y=-2;y<20;y++) for (let col=0;col<10;col++) {
      const votes={};
      for (const [dx,dy] of [[.5,.5],[.3,.3],[.7,.3],[.3,.7],[.7,.7]]) {
        const p=pixel(x+(col+dx)*cell,bottom+(y-20+dy)*cell);
        const k=colour(p) || (Math.min(...p)>90 ? "garbage" : "");
        votes[k]=(votes[k]||0)+1;
      }
      const k=Object.keys(votes).find(k=>k && votes[k]>=3);
      if (k) { cells.set(y*10+col,k); if (y>=0) board[y]|=1<<col; }
    }
    const visited=new Set(), candidates=[];
    for (const [index,kind] of cells) {
      if (visited.has(index) || !forms[kind]) continue;
      const todo=[index], group=[];
      visited.add(index);
      while (todo.length) {
        const i=todo.pop(), y=Math.floor(i/10), x=i-y*10;
        group.push([x,y]);
        for (const [a,b] of [[x-1,y],[x+1,y],[x,y-1],[x,y+1]]) {
          const j=b*10+a;
          if (a>=0 && a<10 && !visited.has(j) && cells.get(j)===kind) { visited.add(j); todo.push(j); }
        }
      }
      if (group.length!==4) continue;
      const rot=forms[kind].findIndex(p=>JSON.stringify(p)===JSON.stringify(normalize(group)));
      // Locked islands have support or stack above. Only steer a piece in open air.
      if (rot<0 || group.some(([a,b])=>b===19 || (cells.has((b+1)*10+a) &&
          !group.some(([u,v])=>u===a && v===b+1)))) continue;
      candidates.push({kind,rot,group,x:Math.min(...group.map(p=>p[0])),y:Math.min(...group.map(p=>p[1]))});
    }
    readingIssue = "Board found, but no single falling piece was recognized.";
    if (candidates.length!==1) return null;
    readingIssue = "";
    const active=candidates[0];
    for (const [x,y] of active.group) if (y>=0) board[y]&=~(1<<x);
    return {board,active,hold:previews(geometry,-4.8,-.1,1),queue:previews(geometry,10.1,14.8,5)};
  }

  function placement(s,kind,rot,startY) {
    let best;
    for (let turns=0;turns<4;turns++) {
      const r=(rot+turns)%4, shape=forms[kind][r];
      for (let x=0;x<10;x++) {
        if (shape.some(([a])=>a+x>=10)) continue;
        const fits=y=>shape.every(([a,b])=>b+y<20 && !(s.board[b+y] & (1<<(a+x))));
        let y=startY;
        if (!fits(y)) continue;
        while (fits(y+1)) y++;
        if (shape.some(([,b])=>b+y<0)) continue;
        const board=s.board.slice();
        for (const [a,b] of shape) board[y+b]|=1<<(a+x);
        const kept=board.filter(row=>row!==1023), lines=20-kept.length;
        const next=[...Array(lines).fill(0),...kept];
        let holes=0, sum=0, rough=0, prev=0;
        for (let col=0;col<10;col++) {
          let height=0;
          next.forEach((row,i)=>{
            if (row & (1<<col)) height ||= 20-i;
            else if (height) holes++;
          });
          sum+=height;
          if (col) rough+=Math.abs(height-prev);
          prev=height;
        }
        const score=lines*5-holes*9-sum*.55-rough*.8;
        if (!best || score>best.score) best={x,y,r,turns,score,next};
      }
    }
    return best;
  }

  const tick=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  function stop(reason="Stopped") {
    generation++; state.running=false; message(reason);
  }
  async function tap(action,run) {
    if (generation!==run || document.hidden || !document.hasFocus()) throw Error("Window lost focus");
    const target=document.activeElement || document.body;
    const [key,code,keyCode]=keys[action];
    const send=type=>target.dispatchEvent(new KeyboardEvent(type,{key,code,keyCode,which:keyCode,bubbles:true,cancelable:true,composed:true}));
    send("keydown");
    try { await sleep(20); } finally { send("keyup"); }
    await tick();
  }
  async function waitFor(run,predicate) {
    for (let i=0;i<120 && generation===run;i++) {
      await tick();
      if (generation!==run) return null;
      const s=observe();
      state.observed=s;
      if (s && predicate(s)) return s;
    }
    if (generation===run) throw Error(readingIssue || "Input sent, but the expected move was not visible. Check focus and the game's default controls.");
    return null;
  }
  async function play() {
    if (state.running) return;
    const run=++generation;
    Object.assign(state,{running:true,turns:0,predicted:null,drifts:0});
    message("Reading board - F8 stops");
    try {
      let s=await waitFor(run,()=>true);
      while (s && generation===run) {
        if (state.predicted && String(state.predicted)!==String(s.board)) state.drifts++;
        const choose=()=>placement(s,s.active.kind,s.active.rot,s.active.y);
        let plan=choose();
        const replacement=s.hold || s.queue[0];
        const alt=replacement && placement(s,replacement,0,-2);
        if (replacement!==s.active.kind && alt && (!plan || alt.score>plan.score+.5)) {
          const before=s;
          await tap("hold",run);
          s=await waitFor(run,v=>v.active.kind===replacement && v.hold===before.active.kind);
          if (!s) break;
          plan=choose();
        }
        if (!plan) throw Error("No visible landing");
        const kind=s.active.kind, board=String(s.board);
        const same=v=>v.active.kind===kind && String(v.board)===board;
        const direction=plan.turns===3?"ccw":"cw";
        for (let i=0;i<(plan.turns===3?1:plan.turns);i++) {
          const prev=s.active.rot;
          await tap(direction,run);
          s=await waitFor(run,v=>same(v) && v.active.rot!==prev);
          if (!s) return;
        }
        while (s.active.x!==plan.x) {
          const dx=Math.sign(plan.x-s.active.x), x=s.active.x;
          await tap(dx>0?"right":"left",run);
          s=await waitFor(run,v=>same(v) && v.active.x===x+dx);
          if (!s) return;
        }
        if (JSON.stringify(forms[kind][s.active.rot])!==JSON.stringify(forms[kind][plan.r]))
          throw Error("Rotation did not match the target");
        const shape=forms[kind][plan.r];
        let landing=s.active.y;
        while (shape.every(([a,b])=>landing+b+1<20 && !(s.board[landing+b+1] & (1<<(a+plan.x))))) landing++;
        if (landing!==plan.y) throw Error("Visible landing changed before drop");
        const before=s;
        await tap("drop",run);
        state.predicted=plan.next;
        s=await waitFor(run,v=>String(v.board)!==board || v.queue!==before.queue ||
          v.active.kind!==kind || v.active.y<landing-2 && v.active.y<before.active.y);
        if (s) { state.turns++; message("Playing - "+state.turns+" drops - F8 stops"); }
      }
    } catch (err) { if (run===generation) stop(err.message); }
  }
  addEventListener("blur",()=>{if (state.running) stop("Paused - window lost focus");});
  addEventListener("keydown",event=>{
    if (!event.isTrusted || event.code!=="F8") return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.repeat) return;
    if (state.running) stop();
    else play();
  },true);
  window.tetrScreenBot={state,start:play,stop};
})();
