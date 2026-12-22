// ══════════════════════════════════════════════
//  STATE
// ══════════════════════════════════════════════
let exercises = [];
let entries   = [];
let pendingSets = [];
let currentView = 'log';

const DEFAULT_EXERCISES = [
  'Bench Press','Squat','Deadlift','Overhead Press','Barbell Row',
  'Pull-Up','Dumbbell Curl','Tricep Pushdown','Leg Press','Romanian Deadlift'
].map((name, i) => ({ id: uid(), name, cat: ['Push','Legs','Pull','Push','Pull','Pull','Pull','Push','Legs','Legs'][i] }));

function uid(){ return Math.random().toString(36).slice(2,9); }

window.addEventListener('DOMContentLoaded', () => {
  document.getElementById('inp-date').value = todayStr();
  document.getElementById('inp-date').addEventListener('change', renderTodaySession);
  ['inp-reps','inp-weight'].forEach(id =>
    document.getElementById(id).addEventListener('keydown', e => { if(e.key==='Enter') addSet(); })
  );
  document.getElementById('inp-reps').addEventListener('input', updateRepMaxHint);
  document.getElementById('sel-exercise').addEventListener('change', updateRepMaxHint);
});

// ══════════════════════════════════════════════
//  NAV
// ══════════════════════════════════════════════
const VIEW_TITLES = { log:'Workout', history:'History', exercises:'Exercises', food:'Food' };

function showView(name) {
  currentView = name;
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-'+name));
  document.querySelectorAll('nav button').forEach(b => {
    if(b.dataset.view === name) b.setAttribute('aria-current','page'); else b.removeAttribute('aria-current');
  });
  document.getElementById('view-title').textContent = VIEW_TITLES[name];
  if(name==='food') rollFoodDate();
  refreshView();
  window.scrollTo(0,0);
}

// Redraw the current view from the data.
function refreshView() {
  if(currentView==='history'){ populateFilterEx(); renderHistory(); }
  if(currentView==='exercises') renderExercises();
  if(currentView==='food') renderFood();
  if(currentView==='log'){ populateExerciseSelect(); renderTodaySession(); }
}

// ══════════════════════════════════════════════
//  LOG VIEW
// ══════════════════════════════════════════════
function populateExerciseSelect() {
  const sel = document.getElementById('sel-exercise');
  const cur = sel.value;
  sel.innerHTML = '<option value="">— select —</option>';
  exercises.slice().sort((a,b)=>a.name.localeCompare(b.name)).forEach(ex => {
    const o=document.createElement('option'); o.value=ex.id; o.textContent=ex.name; sel.appendChild(o);
  });
  if(cur) sel.value=cur;
}

// Local calendar date — toISOString() is UTC and flips to tomorrow in the evening.
function localDateStr(d){ return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
function todayStr(){ return localDateStr(new Date()); }

function epley1RM(weight, reps) { return reps === 1 ? weight : weight * (1 + reps / 30); }
function epleyAtReps(orm, reps)  { return reps === 1 ? orm : orm / (1 + reps / 30); }

function updateRepMaxHint() {
  const hint = document.getElementById('rep-max-hint');
  const reps = parseInt(document.getElementById('inp-reps').value);
  const exId = document.getElementById('sel-exercise').value;
  if (!reps || reps < 1 || !exId) { hint.innerHTML = ''; hint.className = 'rep-max-hint'; return; }

  let maxWeight = -1;
  let bestORM   = -1;

  entries.forEach(entry => {
    if (entry.exId !== exId) return;
    entry.sets.forEach(set => {
      if (set.weight <= 0) return;
      if (set.reps === reps && set.weight > maxWeight) maxWeight = set.weight;
      const orm = epley1RM(set.weight, set.reps);
      if (orm > bestORM) bestORM = orm;
    });
  });

  const label = `${reps} rep${reps===1?'':'s'}`;
  hint.className = 'rep-max-hint';

  if (maxWeight < 0 && bestORM <= 0) {
    hint.innerHTML = `<span style="color:var(--muted)">No data for ${label}</span>`;
    return;
  }

  const parts = [];
  if (maxWeight >= 0) {
    parts.push(`<span style="color:var(--accent)">Best at ${label}: ${maxWeight} lbs</span>`);
  }
  if (bestORM > 0) {
    const est = Math.round(epleyAtReps(bestORM, reps) / 2.5) * 2.5;
    const label2 = maxWeight >= 0 ? 'Est. from best set' : `Est. at ${label}`;
    parts.push(`<span style="color:var(--accent2)">${label2}: ~${est} lbs</span>`);
  }
  hint.innerHTML = parts.join('<br>');
}

function addSet() {
  const reps  = parseInt(document.getElementById('inp-reps').value);
  const wt    = parseFloat(document.getElementById('inp-weight').value)||0;
  if(!reps||reps<1){ toastMsg('Enter reps first',true); return; }
  pendingSets.push({reps,weight:wt});
  renderSetList();
  document.getElementById('inp-reps').value='';
  document.getElementById('inp-weight').value='';
  document.getElementById('inp-reps').focus();
}

function renderSetList() {
  document.getElementById('set-list').innerHTML = pendingSets.map((s,i)=>
    `<li class="set-item"><span class="set-num">S${i+1}</span>
     <span>${s.reps} reps @ ${s.weight>0?s.weight+' lbs':'BW'}</span>
     <button class="set-del" aria-label="Remove set ${i+1}" onclick="removeSet(${i})">✕</button></li>`
  ).join('');
}

function removeSet(i){ pendingSets.splice(i,1); renderSetList(); }

function logEntry() {
  const exId  = document.getElementById('sel-exercise').value;
  const date  = document.getElementById('inp-date').value||todayStr();
  const notes = document.getElementById('inp-notes').value.trim();
  if(!exId){ toastMsg('Select an exercise',true); return; }
  if(!pendingSets.length){ toastMsg('Add at least one set',true); return; }
  const ex = exercises.find(e=>e.id===exId);
  entries.unshift({id:uid(),exId,exName:ex.name,date,notes,sets:[...pendingSets],ts:Date.now()});
  saveAll(); pendingSets=[];
  renderSetList();
  document.getElementById('inp-notes').value='';
  renderTodaySession();
  toastMsg('Logged');
}

function renderTodaySession() {
  const dateVal = document.getElementById('inp-date').value||todayStr();
  const list    = document.getElementById('session-list');
  const lbl     = document.getElementById('today-label');
  const todays  = entries.filter(e=>e.date===dateVal);
  lbl.textContent = dateVal===todayStr()?"Today's Session":`Session — ${fmtDate(dateVal)}`;
  if(!todays.length){ list.innerHTML='<div class="empty">No sets logged for this day.</div>'; return; }
  list.innerHTML = todays.map(e=>`
    <div class="session-entry">
      <div class="entry-header"><span class="entry-name">${esc(e.exName)}</span><span class="entry-time">${fmtTime(e.ts)}</span></div>
      <div class="entry-sets">
        ${e.sets.map((s,i)=>`<span class="set-pill">S${i+1} <strong>${s.reps}r</strong> × ${s.weight>0?s.weight+'lb':'BW'}</span>`).join('')}
        ${e.notes?`<span class="set-pill">${esc(e.notes)}</span>`:''}
      </div>
    </div>`).join('');
}

// ══════════════════════════════════════════════
//  HISTORY
// ══════════════════════════════════════════════
function populateFilterEx() {
  const sel=document.getElementById('filter-exercise'), cur=sel.value;
  sel.innerHTML='<option value="">All Exercises</option>';
  exercises.slice().sort((a,b)=>a.name.localeCompare(b.name)).forEach(ex=>{
    const o=document.createElement('option'); o.value=ex.id; o.textContent=ex.name; sel.appendChild(o);
  });
  if(cur) sel.value=cur;
}

function filteredEntries() {
  const exId=document.getElementById('filter-exercise').value;
  const from=document.getElementById('filter-from').value;
  const to=document.getElementById('filter-to').value;
  return entries.filter(e=>{
    if(exId&&e.exId!==exId) return false;
    if(from&&e.date<from) return false;
    if(to&&e.date>to) return false;
    return true;
  });
}

function entryVolume(e){ return e.sets.reduce((s,set)=>s+set.reps*(set.weight||0),0); }
function entryBest1RM(e){ const v=e.sets.filter(s=>s.weight>0).map(s=>epley1RM(s.weight,s.reps)); return v.length?Math.max(...v):0; }

function renderHistory() {
  const rows=filteredEntries();
  const tbody=document.getElementById('history-body');
  const empty=document.getElementById('history-empty');
  document.getElementById('stat-sessions').textContent=new Set(entries.map(e=>e.date)).size;
  document.getElementById('stat-volume').textContent=Math.round(entries.reduce((s,e)=>s+entryVolume(e),0)).toLocaleString();
  document.getElementById('stat-exercises').textContent=new Set(entries.map(e=>e.exId)).size;
  if(!rows.length){ tbody.innerHTML=''; empty.style.display='block'; renderChart([]); return; }
  empty.style.display='none';
  tbody.innerHTML=rows.map(e=>{
    const orm=entryBest1RM(e), reps=e.sets.reduce((s,set)=>s+set.reps,0);
    const stats=[`${e.sets.length} set${e.sets.length!==1?'s':''}`,`${reps} reps`,`${entryVolume(e).toLocaleString()} lb`];
    if(orm>0) stats.push(`1RM ~${Math.round(orm)} lb`);
    return `<li class="list-row">
      <div class="food-main">
        <div class="food-name" id="row-ex-${e.id}">${esc(e.exName)}</div>
        <div class="food-sub">${fmtDate(e.date)} · ${stats.join(' · ')}</div>
      </div>
      <button class="btn-text" onclick="startReassign('${e.id}')">Move</button>
      <button class="btn-text danger" onclick="deleteEntry('${e.id}')">Delete</button>
    </li>`;
  }).join('');
  renderChart(rows);
}

function startReassign(id) {
  const entry = entries.find(e=>e.id===id);
  if(!entry) return;
  const cell = document.getElementById('row-ex-'+id);
  const opts = exercises.slice().sort((a,b)=>a.name.localeCompare(b.name))
    .map(ex=>`<option value="${ex.id}"${ex.id===entry.exId?' selected':''}>${esc(ex.name)}</option>`).join('');
  cell.innerHTML = `
    <div class="inline-form">
      <select id="reassign-sel-${id}" aria-label="Exercise">${opts}</select>
      <button class="btn btn-primary btn-sm" onclick="confirmReassign('${id}')">Save</button>
      <button class="btn btn-ghost btn-sm" onclick="renderHistory()">Cancel</button>
    </div>`;
}

function confirmReassign(id) {
  const entry  = entries.find(e=>e.id===id);
  const sel    = document.getElementById('reassign-sel-'+id);
  if(!entry||!sel) return;
  const target = exercises.find(e=>e.id===sel.value);
  if(!target) return;
  entry.exId   = target.id;
  entry.exName = target.name;
  saveAll(); renderHistory();
  toastMsg(`Moved to "${target.name}"`);
}

function deleteEntry(id){
  const e=entries.find(e=>e.id===id);
  if(!e||!confirm(`Delete ${e.exName} on ${fmtDate(e.date)}?`)) return;
  entries=entries.filter(e=>e.id!==id);
  saveAll(); renderHistory(); toastMsg('Entry deleted');
}

function exportData() {
  const data = {
    exported: new Date().toISOString(),
    exercises: exercises.map(e => ({ name: e.name, category: e.cat })),
    entries: entries.slice().sort((a,b)=>a.date.localeCompare(b.date)).map(e => ({
      date: e.date,
      exercise: e.exName,
      notes: e.notes || '',
      sets: e.sets.map(s => ({ reps: s.reps, weight: s.weight > 0 ? s.weight : 'BW' }))
    })),
    nutrition
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = `iron-log-export-${todayStr()}.json`;
  a.click();
  URL.revokeObjectURL(url);
  toastMsg('Exported');
}

function clearFilters(){
  document.getElementById('filter-exercise').value='';
  document.getElementById('filter-from').value='';
  document.getElementById('filter-to').value='';
  renderHistory();
}

// ══════════════════════════════════════════════
//  CHART
// ══════════════════════════════════════════════
function renderChart(rows) {
  const canvas=document.getElementById('vol-chart'), ctx=canvas.getContext('2d');
  const css=getComputedStyle(document.documentElement), col=n=>css.getPropertyValue(n).trim();
  const font='-apple-system,system-ui,sans-serif';
  const dpr=window.devicePixelRatio||1, W=canvas.parentElement.clientWidth-32, H=180;
  canvas.width=W*dpr; canvas.height=H*dpr; canvas.style.width=W+'px'; canvas.style.height=H+'px';
  ctx.scale(dpr,dpr); ctx.clearRect(0,0,W,H);
  if(!rows||rows.length<2){
    ctx.fillStyle=col('--muted'); ctx.font='15px '+font; ctx.textAlign='center';
    ctx.fillText('Log at least two days to see a trend',W/2,H/2); return;
  }
  const exId=document.getElementById('filter-exercise').value;
  const useORM=!!exId;
  const byDate={};
  rows.forEach(e=>{
    if(useORM){ const orm=entryBest1RM(e); if(orm>0&&(!byDate[e.date]||orm>byDate[e.date])) byDate[e.date]=orm; }
    else { byDate[e.date]=(byDate[e.date]||0)+entryVolume(e); }
  });
  const dates=Object.keys(byDate).sort(), vols=dates.map(d=>byDate[d]);
  if(dates.length<2){ renderChart([]); return; }
  const pad={t:16,r:16,b:32,l:52}, pw=W-pad.l-pad.r, ph=H-pad.t-pad.b, maxV=Math.max(...vols);
  const xOf=i=>pad.l+(i/(dates.length-1))*pw, yOf=v=>pad.t+ph-(maxV?v/maxV:0)*ph;
  ctx.strokeStyle=col('--border'); ctx.lineWidth=1;
  [0,.25,.5,.75,1].forEach(f=>{
    const y=pad.t+ph*(1-f); ctx.beginPath(); ctx.moveTo(pad.l,y); ctx.lineTo(pad.l+pw,y); ctx.stroke();
    ctx.fillStyle=col('--muted'); ctx.font='11px '+font; ctx.textAlign='right';
    ctx.fillText(Math.round(maxV*f).toLocaleString(),pad.l-6,y+3);
  });
  ctx.beginPath(); ctx.moveTo(xOf(0),yOf(vols[0]));
  vols.forEach((v,i)=>{ if(i>0)ctx.lineTo(xOf(i),yOf(v)); });
  ctx.lineTo(xOf(dates.length-1),pad.t+ph); ctx.lineTo(xOf(0),pad.t+ph);
  ctx.closePath(); ctx.globalAlpha=0.12; ctx.fillStyle=col('--accent'); ctx.fill(); ctx.globalAlpha=1;
  ctx.beginPath(); ctx.strokeStyle=col('--accent'); ctx.lineWidth=2; ctx.lineJoin='round'; ctx.lineCap='round';
  vols.forEach((v,i)=>{ if(i===0)ctx.moveTo(xOf(i),yOf(v)); else ctx.lineTo(xOf(i),yOf(v)); });
  ctx.stroke();
  const step=Math.ceil(dates.length/(W<500?4:8));
  vols.forEach((v,i)=>{
    const x=xOf(i),y=yOf(v);
    ctx.beginPath(); ctx.arc(x,y,3,0,Math.PI*2); ctx.fillStyle=col('--accent'); ctx.fill();
    if(i%step===0){
      ctx.fillStyle=col('--muted'); ctx.font='11px '+font; ctx.textAlign='center';
      ctx.fillText(fmtDateShort(dates[i]),x,H-6);
    }
  });
  const exSel=document.getElementById('filter-exercise');
  const exName=exSel.value?exercises.find(e=>e.id===exSel.value)?.name:'All Exercises';
  document.getElementById('chart-title').textContent=useORM?`Estimated 1RM, ${exName}`:`Volume, ${exName}`;
}

// ══════════════════════════════════════════════
//  EXERCISES
// ══════════════════════════════════════════════
function startRename(id) {
  const ex = exercises.find(e=>e.id===id);
  if(!ex) return;
  const edit = document.getElementById('ex-edit-'+id);
  edit.style.display = 'block';
  edit.innerHTML = `
    <input type="text" id="rename-inp-${id}" value="${esc(ex.name)}" aria-label="New name">
    <div class="row">
      <button class="btn btn-primary btn-sm" style="width:auto;" onclick="confirmRename('${id}')">Save</button>
      <button class="btn btn-ghost btn-sm" style="width:auto;" onclick="renderExercises()">Cancel</button>
    </div>`;
  const inp = document.getElementById('rename-inp-'+id);
  inp.focus(); inp.select();
  inp.addEventListener('keydown', e=>{ if(e.key==='Enter') confirmRename(id); if(e.key==='Escape') renderExercises(); });
}

function confirmRename(id) {
  const newName = document.getElementById('rename-inp-'+id)?.value.trim();
  if(!newName) { toastMsg('Enter a name',true); return; }
  if(exercises.some(e=>e.id!==id&&e.name.toLowerCase()===newName.toLowerCase())) { toastMsg('Name already exists',true); return; }
  const ex = exercises.find(e=>e.id===id);
  const old = ex.name;
  ex.name = newName;
  entries.forEach(entry=>{ if(entry.exId===id) entry.exName=newName; });
  saveAll(); renderExercises(); populateExerciseSelect();
  toastMsg(`Renamed "${old}" → "${newName}"`);
}

function startMoveEntries(id) {
  const ex = exercises.find(e => e.id === id);
  if (!ex) return;
  const exEntries = entries.filter(e => e.exId === id).slice().sort((a, b) => b.date.localeCompare(a.date));
  if (!exEntries.length) { toastMsg('No entries to move', true); return; }
  const others = exercises.filter(e => e.id !== id).sort((a, b) => a.name.localeCompare(b.name));
  if (!others.length) { toastMsg('No other exercises to move into', true); return; }
  const edit = document.getElementById('ex-edit-' + id);
  edit.style.display = 'block';
  edit.innerHTML = `
    <div class="card-label" style="margin-bottom:6px;">Move to</div>
    <select id="move-sel-${id}">${others.map(e => `<option value="${e.id}">${esc(e.name)}</option>`).join('')}</select>
    <div class="card-label" style="margin:10px 0 6px;">Select entries to move</div>
    <div class="move-entry-list" id="move-entries-${id}">
      ${exEntries.map(e => {
        const setsStr = e.sets.map((s, i) => `S${i+1} ${s.reps}r × ${s.weight > 0 ? s.weight + 'lb' : 'BW'}`).join(' · ');
        const notesStr = e.notes ? `<div style="color:var(--muted);font-size:0.8125rem;margin-top:2px;">${esc(e.notes)}</div>` : '';
        return `<label class="move-entry-row">
          <input type="checkbox" value="${e.id}" style="cursor:pointer;flex-shrink:0;">
          <div>
            <div>${fmtDate(e.date)}</div>
            <div style="color:var(--muted);font-size:0.8125rem;margin-top:2px;">${setsStr}</div>
            ${notesStr}
          </div>
        </label>`;
      }).join('')}
    </div>
    <div class="row" style="margin-top:8px;">
      <button class="btn btn-primary btn-sm" style="width:auto;" onclick="confirmMoveEntries('${id}')">Move Selected</button>
      <button class="btn btn-ghost btn-sm" style="width:auto;" onclick="renderExercises()">Cancel</button>
    </div>`;
}

function confirmMoveEntries(sourceId) {
  const targetId = document.getElementById('move-sel-' + sourceId)?.value;
  const target = exercises.find(e => e.id === targetId);
  if (!target) return;
  const checked = document.querySelectorAll(`#move-entries-${sourceId} input[type="checkbox"]:checked`);
  const ids = Array.from(checked).map(c => c.value);
  if (!ids.length) { toastMsg('Select at least one entry', true); return; }
  const idSet = new Set(ids);
  entries.forEach(entry => {
    if (idSet.has(entry.id)) { entry.exId = targetId; entry.exName = target.name; }
  });
  saveAll(); renderExercises(); populateExerciseSelect();
  toastMsg(`Moved ${ids.length} entr${ids.length !== 1 ? 'ies' : 'y'} to "${target.name}"`);
}

function startMerge(id) {
  const others = exercises.filter(e=>e.id!==id).sort((a,b)=>a.name.localeCompare(b.name));
  if(!others.length) { toastMsg('No other exercises to merge into',true); return; }
  const edit = document.getElementById('ex-edit-'+id);
  edit.style.display = 'block';
  edit.innerHTML = `
    <select id="merge-sel-${id}">${others.map(e=>`<option value="${e.id}">${esc(e.name)}</option>`).join('')}</select>
    <div class="row">
      <button class="btn btn-primary btn-sm" style="width:auto;" onclick="confirmMerge('${id}')">Merge</button>
      <button class="btn btn-ghost btn-sm" style="width:auto;" onclick="renderExercises()">Cancel</button>
    </div>`;
}

function confirmMerge(sourceId) {
  const targetId = document.getElementById('merge-sel-'+sourceId)?.value;
  const source = exercises.find(e=>e.id===sourceId);
  const target = exercises.find(e=>e.id===targetId);
  if(!source||!target) return;
  const count = entries.filter(e=>e.exId===sourceId).length;
  if(!confirm(`Merge "${source.name}" into "${target.name}"?\n\n${count} entr${count!==1?'ies':'y'} will be reassigned. This cannot be undone.`)) return;
  entries.forEach(entry=>{ if(entry.exId===sourceId){ entry.exId=targetId; entry.exName=target.name; } });
  exercises = exercises.filter(e=>e.id!==sourceId);
  saveAll(); renderExercises(); populateExerciseSelect();
  toastMsg(`Merged into "${target.name}"`);
}

function addExercise() {
  const name=document.getElementById('new-ex-name').value.trim();
  const cat=document.getElementById('new-ex-cat').value;
  if(!name){ toastMsg('Enter a name',true); return; }
  if(exercises.some(e=>e.name.toLowerCase()===name.toLowerCase())){ toastMsg('Already exists',true); return; }
  exercises.push({id:uid(),name,cat});
  saveAll(); document.getElementById('new-ex-name').value='';
  renderExercises(); populateExerciseSelect(); toastMsg(`${name} added`);
}

function deleteExercise(id) {
  const count=entries.filter(e=>e.exId===id).length;
  const name=exercises.find(e=>e.id===id)?.name;
  if(!confirm(count?`Delete "${name}"? Its ${count} logged entr${count!==1?'ies stay':'y stays'} in your history.`:`Delete "${name}"?`)) return;
  exercises=exercises.filter(e=>e.id!==id);
  saveAll(); renderExercises(); populateExerciseSelect(); toastMsg('Exercise removed');
}

function renderExercises() {
  const grid=document.getElementById('exercises-grid');
  if(!exercises.length){ grid.innerHTML='<div class="empty">No exercises yet.</div>'; return; }
  grid.innerHTML=exercises.slice().sort((a,b)=>a.name.localeCompare(b.name)).map(ex=>{
    const count=entries.filter(e=>e.exId===ex.id).length;
    const vol=entries.filter(e=>e.exId===ex.id).reduce((s,e)=>s+entryVolume(e),0);
    return `<div class="exercise-card" id="ex-card-${ex.id}">
      <div class="exercise-card-name" id="ex-name-${ex.id}">${esc(ex.name)}</div>
      <div class="exercise-card-cat">${esc(ex.cat)}</div>
      <div class="exercise-card-stat" id="ex-stat-${ex.id}">${count} session${count!==1?'s':''} · ${Math.round(vol).toLocaleString()} lbs total</div>
      <div class="exercise-card-actions">
        <button onclick="startRename('${ex.id}')">Rename</button>
        <button class="move-entries-btn" onclick="startMoveEntries('${ex.id}')">Move entries</button>
        <button class="merge-btn" onclick="startMerge('${ex.id}')">Merge…</button>
        <button class="danger" onclick="deleteExercise('${ex.id}')">Delete</button>
      </div>
      <div class="exercise-inline-edit" id="ex-edit-${ex.id}" style="display:none;"></div>
    </div>`;
  }).join('');
}

// ══════════════════════════════════════════════
//  UTILS
// ══════════════════════════════════════════════
function fmtDate(s){ if(!s)return''; const[y,m,d]=s.split('-'); return`${m}/${d}/${y}`; }
function fmtDateShort(s){ if(!s)return''; const[,m,d]=s.split('-'); return`${m}/${d}`; }
function fmtTime(ts){ if(!ts)return''; return new Date(ts).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}); }

let toastTimer;
function toastMsg(msg, isErr=false) {
  const el=document.getElementById('toast');
  // Modal dialogs cover everything outside them, so show the toast in the top one.
  const host=[...document.querySelectorAll('dialog[open]')].pop()||document.body;
  if(el.parentElement!==host) host.appendChild(el);
  el.textContent=msg; el.className=isErr?'err':'';
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>el.classList.remove('show'),2200);
}

window.addEventListener('resize',()=>{
  if(document.querySelector('#view-history.active')) renderChart(filteredEntries());
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change',()=>{
  if(currentView==='history') renderChart(filteredEntries());
});
