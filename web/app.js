"use strict";
const $ = id => document.getElementById(id);
const palette = {I:"#69d4d1",J:"#769bf4",L:"#f4ab64",O:"#efd168",S:"#a4d675",T:"#bc92e9",Z:"#ea8086"};
const minis = {I:[[0,0],[1,0],[2,0],[3,0]],J:[[0,0],[0,1],[1,1],[2,1]],L:[[2,0],[0,1],[1,1],[2,1]],O:[[0,0],[1,0],[0,1],[1,1]],S:[[1,0],[2,0],[0,1],[1,1]],T:[[1,0],[0,1],[1,1],[2,1]],Z:[[0,0],[1,0],[1,1],[2,1]]};
const labels = {pps:"Target PPS",burst_pps:"Burst PPS",spin:"T-Spin preference",quad:"Quad preference",b2b:"B2B preservation",width:"Beam width",depth:"Planning depth",latency:"Decision latency (ms)",accuracy:"Mechanical accuracy",consistency:"Strategic consistency",error:"Error frequency",risk:"Risk tolerance"};
const icons = {left:"←",right:"→",cw:"↻",ccw:"↺",down:"↓",sonic:"⇣",drop:"⤓",hold:"C","180":"180°"};
let finishPiece=false;
let profiles,limits,id,state,turn,chosen=0,running=false,busy=false,generation=0,replay=null,index=0,manual=false,manualTime=0;
const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
async function request(path,body) {
    const res = await fetch(path,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const data = await res.json();
    if(!res.ok) throw Error(data.error || res.statusText);
    return data;
}
function fail(e){ running=false; $("status").textContent=e.message; controls(); }
function controls(){
    $("play").textContent=running?"Pause":replay?"Play replay":state?.pieces?"Resume bot":"Start bot";
    $("play").disabled=!state || state.done || manual || (busy && !turn);
    $("step").disabled=!state || state.done || (busy && (running || !turn)) || running || manual;
    $("watch").disabled=busy || !state?.pieces;
    $("save").disabled=busy || !state?.pieces;
}
function mini(id,pieces){
    const c=$(id), g=c.getContext("2d");g.clearRect(0,0,c.width,c.height);
    for(const [n,k] of Array.from(pieces).entries()){
        const shape=minis[k];if(!shape)continue;
        const width=Math.max(...shape.map(([x])=>x))+1;
        g.fillStyle=palette[k];
        for(const [x,y] of shape)g.fillRect((110-width*18)/2+x*18,8+n*47+y*18,17,17);
    }
    c.setAttribute("aria-label",(id==="hold"?"Hold: ":"Next: ")+(pieces||"empty"));
}
function draw(s,active=s.active,kind=s.piece){
    const g=$("board").getContext("2d"),size=30;
    g.fillStyle="#0d1411";g.fillRect(0,0,300,660);
    for(let y=0;y<22;y++) for(let x=0;x<10;x++){
        g.fillStyle=s.board[y] & (1<<x)?"#778e83":y>=20?"#131a17":"#18211d";
        g.fillRect(x*size+1,(21-y)*size+1,28,28);
    }
    g.fillStyle=palette[kind];
    for(const [x,y] of active)g.fillRect(x*size+1,(21-y)*size+1,28,28);
    if($("debug").checked && turn?.alternatives?.[chosen] && s.pieces===turn.start.pieces){
        const c=turn.alternatives[chosen];
        g.strokeStyle=palette[c.piece];g.lineWidth=3;
        for(const [x,y] of c.cells)g.strokeRect(x*size+3,(21-y)*size+3,24,24);
    }
}
function render(s){
    draw(s); mini("hold",s.hold);mini("queue",s.queue);
    for(const key of ["garbage","lines","combo"])$(key).textContent=s[key];
    $("mode").textContent=s.mode;$("chain").textContent=s.b2b;
    $("pps").textContent=s.pps.toFixed(2);$("apm").textContent=s.apm.toFixed(1);
    $("pieces").textContent=s.pieces+" / "+s.limit;
    $("garbageBar").style.width=Math.min(100,8*s.garbage)+"%";
    $("garbage").title="Next packet in "+s.due+" locks";
}
function inspect(e){
    chosen=0;$("candidates").replaceChildren();
    function select(i){
        chosen=i;
        const c=e.alternatives[i];
        $("reason").textContent=c?c.piece+" · "+(c.spin?c.spin+" T-Spin · ":"")+c.lines+" lines · "+c.attack+" attack. Position "+c.position+", offense "+c.offense+". Decision "+e.latency+" ms.":"Manual input";
        for(const [j,b] of Array.from($("candidates").children).entries())b.setAttribute("aria-pressed",String(i===j));
        draw(e.start);
    }
    e.alternatives.forEach((c,i)=>{
        const b=document.createElement("button");b.className="candidate";
        b.textContent=(i===0?"Chosen":"Option "+(i+1))+" · "+c.piece+" · "+c.score.toFixed(1);
        b.onclick=()=>select(i);$("candidates").append(b);
    });
    select(0);$("mode").textContent=e.mode;
}
async function pump(single=false){
    if(busy || !state || state.done)return;
    const serial=generation;busy=true;finishPiece=single;running=!single;controls();
    try{
        do{
            turn=null;
            const event=replay?replay.turns[index++]:await request("/turn",{id});
            if(serial!==generation)return;
            turn=event;inspect(event);controls();
            $("status").textContent=replay?"Reviewing replay":"Bot playing";
            const trail=[];
            for(const frame of [{ms:event.latency},...event.frames]){
                let remaining=frame.ms;
                while(remaining>0 || (!finishPiece && !running)){
                    await wait(16);if(serial!==generation)return;
                    if(finishPiece || running)remaining-=16*Number($("speed").value);
                }
                if(!frame.key)continue;
                trail.push(icons[frame.key]||frame.key);$("inputs").textContent=trail.slice(-14).join(" ");
                if(frame.key!=="drop"){
                    draw(event.start,frame.active,frame.piece);mini("hold",frame.hold);mini("queue",frame.queue);
                }
            }
            state=event.end;render(state);
            if(event.error)$("reason").textContent+=" "+event.severity+" · "+event.error+" · "+(event.correction||"locked");
            if(replay && index>=replay.turns.length)state={...state,done:true};
        }while(!finishPiece && running && !state.done);
        $("status").textContent=state.dead?"Topped out":state.done?"Match finished":"Paused";
    }catch(e){if(serial===generation)fail(e);}
    finally{if(serial===generation){busy=false;running=false;controls();}}
}
function toggle(){
    if(busy){running=!running;$("status").textContent=running?"Playing":"Paused";controls();}
    else pump();
}
$("play").onclick=toggle;$("step").onclick=()=>{if(busy){finishPiece=true;running=false;}else pump(true);};
$("debug").onchange=()=>{if(state)draw(state);};
function tuning(){
    $("tuning").replaceChildren();
    for(const [key,value] of Object.entries(profiles[$("profile").value])){
        const label=document.createElement("label"),input=document.createElement("input");
        label.textContent=labels[key]||(key[0].toUpperCase()+key.slice(1)).replaceAll("_"," ");
        input.type="number";input.name=key;input.value=value;input.required=true;
        [input.min,input.max]=limits[key]||[0,1];input.step=["width","depth"].includes(key)?"1":"any";
        label.append(input);$("tuning").append(label);
    }
}
async function fresh(){
    const serial=++generation;running=busy=manual=false;turn=replay=null;
    const settings=Object.fromEntries(Array.from($("tuning").querySelectorAll("input"),i=>[i.name,i.valueAsNumber]));
    const data=await request("/new",{replace:id,profile:$("profile").value,seed:$("seed").valueAsNumber,settings,
        opening:$("opening").value,half_turn:$("half").checked,pressure:$("pressure").checked});
    if(serial!==generation)return;
    id=data.id;state=data.state;render(state);controls();$("status").textContent="Ready";
    $("candidates").replaceChildren();$("inputs").textContent="—";$("reason").textContent=state.opening+" opening · "+$("profile").value+" profile";
}
$("configure").onclick=()=>{running=false;controls();$("settings").showModal();};
$("close").onclick=()=>$("settings").close();
$("config").onsubmit=e=>{e.preventDefault();$("settings").close();fresh().catch(fail);};
$("profile").onchange=tuning;
function review(data){
    if(data.version!==1 || !Array.isArray(data.turns) || !data.turns.length ||
       !data.turns.every(t=>t.start?.board?.length===24 && t.end?.board?.length===24 &&
        Array.isArray(t.frames) && Array.isArray(t.alternatives) && Number.isFinite(t.latency)))throw Error("Invalid or empty replay");
    generation++;running=busy=manual=false;replay=data;index=0;turn=null;state=data.turns[0].start;
    render(state);controls();$("status").textContent="Replay ready";$("inputs").textContent="—";$("candidates").replaceChildren();
}
$("watch").onclick=async()=>{try{review(replay||await request("/replay",{id}));pump();}catch(e){fail(e);}};
$("save").onclick=async()=>{try{
    const data=replay||await request("/replay",{id});
    const url=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:"application/json"}));
    const a=document.createElement("a");a.href=url;a.download="tetr-"+data.seed+".json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}catch(e){fail(e);}};
$("load").onchange=async e=>{try{const file=e.target.files[0];if(file){if(file.size>16e6)throw Error("Replay exceeds 16 MB");review(JSON.parse(await file.text()));}}catch(err){fail(err);}finally{e.target.value="";}};
const keys={ArrowLeft:"left",ArrowRight:"right",ArrowDown:"down",ArrowUp:"cw",x:"cw",z:"ccw",a:"180",c:"hold"," ":"drop"};
document.addEventListener("keydown",async e=>{
    if(!state || state.done || replay || busy || $("settings").open || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName))return;
    if(e.key===" " && e.target.tagName==="BUTTON")return;
    const key=keys[e.key];if(!key)return;
    e.preventDefault();busy=true;const serial=generation;
    try{
        const now=performance.now(),ms=manual?Math.min(60000,Math.round(now-manualTime)):0;manualTime=now;
        const event=await request("/input",{id,key,ms});if(serial!==generation)return;
        turn=event;manual=key!=="drop" && !event.end.done;state=event.end;render(state);
        $("candidates").replaceChildren();$("reason").textContent="Manual input";$("inputs").textContent=icons[key];
        $("status").textContent=state.done?"Match finished":"Manual play";
    }catch(err){fail(err);}finally{if(serial===generation){busy=false;controls();}}
});
(async()=>{
    ({profiles,limits}=await request("/profiles"));
    for(const key of Object.keys(profiles))$("profile").add(new Option(key[0].toUpperCase()+key.slice(1),key));
    tuning();await fresh();
})().catch(fail);
