// ══════════════════════════════════════════════
//  NUTRITION — food diary, barcode scanner, saved meals & recipes
//  Shares globals (uid, todayStr, saveAll, toastMsg, …) with index.html.
//
//  Every loggable thing is an "item": nutrition per ONE serving plus a qty.
//    { id, name, serving, grams|null, unit:'g'|'ml', kcal, p, c, f, qty, srcId }
//  Items are snapshots: editing a food, meal or recipe never rewrites
//  what was already logged.
// ══════════════════════════════════════════════
const MEAL_SLOTS = ['Breakfast','Lunch','Dinner','Snacks'];
const NUTRIENTS  = ['kcal','p','c','f'];
const OFF_URL    = 'https://world.openfoodfacts.org/api/v2/product/';

let nutrition = normalizeNutrition();
let foodDate  = todayStr();
let foodToday = foodDate;    // what "today" was when foodDate was last set
let foodTab   = 'diary';
let pickCtx   = null;        // where picked/scanned items go: {kind:'diary',slot} | {kind:'draft'}
let draft     = null;        // meal/recipe being built
let draftOrig = '';
let amountRef = null;        // item open in the amount sheet
let foodForm  = null;        // context of the open food form
let scanSession = null;

function normalizeNutrition(n) {
  n = n || {};
  return { foods:n.foods||[], log:n.log||[], meals:n.meals||[], recipes:n.recipes||[], goals:n.goals||{} };
}

const $id = id => document.getElementById(id);

// Product names come from a public, crowd-edited database — always escape.
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
function round(n, d=1) { const m = 10**d; return Math.round((n + Number.EPSILON) * m) / m; }
function numOrNull(v) {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function sumItems(items) {
  const t = {kcal:0,p:0,c:0,f:0};
  items.forEach(i => NUTRIENTS.forEach(k => { t[k] += (i[k]||0) * i.qty; }));
  return t;
}
function perServing(rec) {
  const t = sumItems(rec.items);
  NUTRIENTS.forEach(k => { t[k] /= rec.servings || 1; });
  return t;
}
function macroStr(t) { return `P ${round(t.p)} · C ${round(t.c)} · F ${round(t.f)}`; }
function isWeightBased(i) { return !!i.grams && i.serving === `${i.grams} ${i.unit}`; }
function amountStr(i) {
  if (isWeightBased(i)) return `${round(i.qty*i.grams)} ${i.unit}`;
  return `${round(i.qty,2)} × ${i.serving}`;
}
function toItem(src, qty=1) {
  const {name,serving,grams,unit,kcal,p,c,f} = src;
  return { id:uid(), name, serving, grams:grams||null, unit:unit||'g', kcal, p, c, f, qty, srcId:src.srcId||src.id };
}
function recipeAsSource(r) {
  const t = perServing(r);
  return { id:r.id, name:r.name, serving:'serving', grams:null, kcal:round(t.kcal), p:round(t.p), c:round(t.c), f:round(t.f) };
}
function defaultSlot() {
  const h = new Date().getHours();
  return h < 11 ? 'Breakfast' : h < 16 ? 'Lunch' : h < 21 ? 'Dinner' : 'Snacks';
}

// ── Dialog helpers ────────────────────────────
function openDlg(id) { const d = $id(id); if (!d.open) d.showModal(); }
function closeDlg(id) { const d = $id(id); if (d.open) d.close(); }

// ══════════════════════════════════════════════
//  FOOD VIEW
// ══════════════════════════════════════════════
function showFoodTab(tab) { foodTab = tab; renderFood(); }

function renderFood() {
  document.querySelectorAll('#food-tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === foodTab));
  $id('food-diary').style.display   = foodTab === 'diary' ? '' : 'none';
  $id('food-library').style.display = foodTab === 'diary' ? 'none' : '';
  if (foodTab === 'diary') renderDiary(); else renderLibrary();
}

function setFoodDate(d) { foodDate = d || todayStr(); foodToday = todayStr(); renderDiary(); }
function shiftFoodDate(days) {
  const [y,m,d] = foodDate.split('-').map(Number);
  setFoodDate(localDateStr(new Date(y, m-1, d+days)));
}
// Phone tabs stay open for days; don't log breakfast to yesterday.
function rollFoodDate() {
  if (foodDate === foodToday && foodToday !== todayStr()) setFoodDate(todayStr());
}

function renderDiary() {
  $id('food-date').value = foodDate;
  const day = nutrition.log.filter(e => e.date === foodDate);
  const tot = sumItems(day), goals = nutrition.goals;
  const cells = [['kcal','Calories','','var(--c-kcal)'],['p','Protein','g','var(--c-p)'],['c','Carbs','g','var(--c-c)'],['f','Fat','g','var(--c-f)']];
  $id('macro-bar').innerHTML = cells.map(([k,lbl,u,col]) => {
    const goal = goals[k], pct = goal ? Math.min(100, tot[k]/goal*100) : 0;
    const left = goal ? Math.round(goal - tot[k]) : null;
    return `<div class="stat-cell">
      <div class="stat-val">${Math.round(tot[k]).toLocaleString()}${u}</div>
      <div class="stat-lbl">${lbl}</div>
      ${goal ? `<div class="macro-track" aria-hidden="true"><div style="width:${pct}%;background:${col}"></div></div>
      <div class="macro-goal">${left >= 0 ? `${left.toLocaleString()}${u} left` : `${(-left).toLocaleString()}${u} over`} of ${goal.toLocaleString()}${u}</div>` : ''}
    </div>`;
  }).join('');

  $id('diary-slots').innerHTML = MEAL_SLOTS.map(slot => {
    const items = day.filter(e => e.slot === slot);
    return `<div class="card slot-card">
      <div class="slot-head">
        <span class="entry-name">${slot}</span>
        <span class="slot-kcal">${items.length ? Math.round(sumItems(items).kcal).toLocaleString()+' kcal' : ''}</span>
      </div>
      ${items.map(itemRow).join('')}
      <div class="slot-actions">
        <button class="btn-text" onclick="openPicker({kind:'diary',slot:'${slot}'})">Add food</button>
        ${items.length ? `<button class="btn-text" onclick="saveSlotAsMeal('${slot}')">Save as meal</button>` : ''}
      </div>
    </div>`;
  }).join('');
}

function itemRow(i) {
  const t = sumItems([i]);
  return `<button class="food-row" onclick="openAmount('${i.id}')">
    <span class="food-main"><span class="food-name">${esc(i.name)}</span>
    <span class="food-sub">${esc(amountStr(i))} · ${macroStr(t)}</span></span>
    <span class="food-kcal">${Math.round(t.kcal)}</span>
  </button>`;
}

function saveGoals() {
  const g = {};
  NUTRIENTS.forEach(k => { const v = numOrNull($id('goal-'+k).value); if (v) g[k] = v; });
  nutrition.goals = g;
  saveAll(); closeDlg('dlg-goals'); renderDiary(); toastMsg('Targets saved');
}
function openGoals() {
  NUTRIENTS.forEach(k => { $id('goal-'+k).value = nutrition.goals[k] ?? ''; });
  openDlg('dlg-goals');
}

// ── Library: foods, meals, recipes ────────────
function renderLibrary() {
  const q = $id('library-search').value.trim().toLowerCase();
  const list = nutrition[foodTab].filter(x => x.name.toLowerCase().includes(q)).sort((a,b) => a.name.localeCompare(b.name));
  const one = {foods:'food',meals:'meal',recipes:'recipe'}[foodTab];
  $id('library-new').textContent = `New ${one}`;
  $id('library-search').placeholder = `Search ${foodTab}`;
  const hint = {
    foods:'Foods you scan or create are kept here.',
    meals:'Save foods you eat together, then log them in one tap.',
    recipes:'Add ingredients and servings to get macros per serving.'
  }[foodTab];
  $id('library-list').innerHTML = list.length ? list.map(x => {
    const t = foodTab === 'foods' ? x : foodTab === 'meals' ? sumItems(x.items) : perServing(x);
    const sub = foodTab === 'foods' ? x.serving
      : foodTab === 'meals' ? x.items.map(i => i.name).join(', ')
      : `Makes ${x.servings} · per serving`;
    return `<div class="exercise-card">
      <div class="exercise-card-name">${esc(x.name)}</div>
      <div class="food-sub" style="margin-bottom:8px;">${esc(sub)}</div>
      <div class="exercise-card-stat"><strong>${Math.round(t.kcal)} kcal</strong> · ${macroStr(t)}</div>
      <div class="exercise-card-actions">
        <button onclick="logFromLibrary('${x.id}')">Log</button>
        <button onclick="editFromLibrary('${x.id}')">Edit</button>
        <button class="danger" onclick="deleteFromLibrary('${x.id}')">Delete</button>
      </div>
    </div>`;
  }).join('') : `<div class="empty">${q ? 'No matches.' : `No ${foodTab} yet.<br>${hint}`}</div>`;
}

function newFromLibrary() {
  if (foodTab === 'foods') openFoodForm({}, {});
  else openBuilder(foodTab === 'meals' ? 'meal' : 'recipe');
}
function editFromLibrary(id) {
  const x = nutrition[foodTab].find(o => o.id === id);
  if (!x) return;
  if (foodTab === 'foods') openFoodForm(x, {foodId:id});
  else openBuilder(foodTab === 'meals' ? 'meal' : 'recipe', x);
}
function deleteFromLibrary(id) {
  const x = nutrition[foodTab].find(o => o.id === id);
  if (!x || !confirm(`Delete "${x.name}"? Days you already logged keep it.`)) return;
  nutrition[foodTab] = nutrition[foodTab].filter(o => o.id !== id);
  saveAll(); renderLibrary(); toastMsg('Deleted');
}
function logFromLibrary(id) {
  pickCtx = {kind:'diary', slot:defaultSlot()};
  pickSource(foodTab, id);
}

// ══════════════════════════════════════════════
//  ADDING ITEMS — shared by the diary and the meal/recipe builder
// ══════════════════════════════════════════════
function ctxItems() { return pickCtx?.kind === 'draft' ? draft.items : nutrition.log; }

function commitCtx() {
  if (pickCtx?.kind === 'draft') { renderBuilder(); return; }
  saveAll(); renderFood();
}

function addToCtx(item) {
  if (pickCtx.kind === 'diary') { item.date = foodDate; item.slot = pickCtx.slot; item.ts = Date.now(); }
  ctxItems().push(item);
  commitCtx();
  return item;
}

function openPicker(ctx) {
  pickCtx = ctx;
  $id('picker-title').textContent = ctx.kind === 'draft' ? 'Add ingredient' : `Add to ${ctx.slot}`;
  $id('picker-search').value = '';
  renderPicker();
  openDlg('dlg-picker');
}

function renderPicker() {
  const q = $id('picker-search').value.trim().toLowerCase();
  const kinds = pickCtx.kind === 'draft' ? ['foods','recipes'] : ['foods','meals','recipes'];
  const rows = kinds.flatMap(k => nutrition[k].map(x => ({k,x})))
    .filter(({k,x}) => x.name.toLowerCase().includes(q) && !(pickCtx.kind === 'draft' && x.id === draft.id))
    .sort((a,b) => (b.x.used||0) - (a.x.used||0) || a.x.name.localeCompare(b.x.name))
    .slice(0, 60);
  $id('picker-list').innerHTML = rows.length ? rows.map(({k,x}) => {
    const t = k === 'foods' ? x : k === 'meals' ? sumItems(x.items) : perServing(x);
    const sub = k === 'foods' ? x.serving : k === 'meals' ? `Meal · ${x.items.length} item${x.items.length!==1?'s':''}` : 'Recipe · 1 serving';
    return `<button class="food-row" onclick="pickSource('${k}','${x.id}')">
      <span class="food-main"><span class="food-name">${esc(x.name)}</span>
      <span class="food-sub">${esc(sub)} · ${macroStr(t)}</span></span>
      <span class="food-kcal">${Math.round(t.kcal)}</span></button>`;
  }).join('') : `<div class="empty" style="padding:28px 12px;">${q ? 'No matches.' : 'Nothing saved yet.'}<br>Scan a barcode or create a food.</div>`;
}

function pickSource(kind, id) {
  const x = nutrition[kind].find(o => o.id === id);
  if (!x) return;
  x.used = Date.now();
  closeDlg('dlg-picker');
  if (kind === 'meals') {
    x.items.forEach(i => addToCtx({...i, id:uid()}));
    toastMsg(`${x.name} added to ${pickCtx.slot}`);
    return;
  }
  const item = addToCtx(toItem(kind === 'recipes' ? recipeAsSource(x) : x));
  openAmount(item.id, true);
}

// Syncing can replace the data while a sheet is open; point it at the new copy.
function relinkOpenItems() {
  const fresh = i => (i && nutrition.log.find(x => x.id === i.id)) || i;
  if (pickCtx?.kind !== 'diary') return;
  amountRef = fresh(amountRef);
  if (foodForm?.item) foodForm.item = fresh(foodForm.item);
}

// ── Amount sheet ──────────────────────────────
function openAmount(id, justAdded=false) {
  // Rows are only tappable in the diary or, while it is open, the builder.
  if (!justAdded) pickCtx = $id('dlg-builder').open ? {kind:'draft'} : {kind:'diary'};
  amountRef = ctxItems().find(i => i.id === id);
  if (!amountRef) return;
  const i = amountRef, byWeight = isWeightBased(i);
  $id('amount-title').textContent = justAdded ? 'Added' : 'Edit amount';
  $id('amount-name').textContent  = i.name;
  $id('amount-unit').innerHTML =
    (byWeight ? '' : `<option value="serving">× ${esc(i.serving)}</option>`) +
    (i.grams ? `<option value="weight">${i.unit}</option>` : '');
  $id('amount-qty').value = byWeight ? round(i.qty*i.grams) : round(i.qty,2);
  $id('amount-unit').dataset.prev = $id('amount-unit').value;
  $id('amount-slot-field').style.display = pickCtx.kind === 'diary' ? '' : 'none';
  if (pickCtx.kind === 'diary') $id('amount-slot').value = i.slot;
  $id('amount-fix').style.display = nutrition.foods.some(f => f.id === i.srcId) ? '' : 'none';
  updateAmountPreview();
  openDlg('dlg-amount');
}

function amountQty() {
  const v = numOrNull($id('amount-qty').value);
  if (!v) return null;
  return $id('amount-unit').value === 'weight' ? v / amountRef.grams : v;
}
function changeAmountUnit() {
  const sel = $id('amount-unit'), v = numOrNull($id('amount-qty').value);
  if (v && sel.value !== sel.dataset.prev) {
    $id('amount-qty').value = sel.value === 'weight' ? round(v*amountRef.grams) : round(v/amountRef.grams,2);
  }
  sel.dataset.prev = sel.value;
  updateAmountPreview();
}
function updateAmountPreview() {
  const qty = amountQty(), t = sumItems([{...amountRef, qty:qty||0}]);
  $id('amount-preview').textContent = `${Math.round(t.kcal)} kcal · ${macroStr(t)}`;
}
function applyAmount() {
  const qty = amountQty();
  if (!qty) { toastMsg('Enter an amount', true); return false; }
  amountRef.qty = qty;
  if (pickCtx.kind === 'diary') amountRef.slot = $id('amount-slot').value;
  commitCtx();
  return true;
}
function saveAmount() { if (applyAmount()) closeDlg('dlg-amount'); }
function removeAmountItem() {
  const items = ctxItems(), at = items.indexOf(amountRef);
  if (at >= 0) items.splice(at, 1);
  closeDlg('dlg-amount'); commitCtx(); toastMsg('Removed');
}
function fixNutrition() {
  const food = nutrition.foods.find(f => f.id === amountRef.srcId);
  if (!food || !applyAmount()) return;
  openFoodForm(food, {foodId:food.id, item:amountRef});
}

// ── Food form (create / edit / label entry after a failed lookup) ──
// ctx: {foodId?} edits a food · {item?} also refreshes that item · {add?} adds the result to pickCtx
function openFoodForm(v, ctx) {
  foodForm = {...ctx, barcode:v.barcode||null};
  $id('ff-title').textContent = ctx.foodId ? 'Edit food' : 'New food';
  $id('ff-note').textContent  = ctx.note || (v.barcode ? `Barcode ${v.barcode}` : '');
  $id('ff-name').value    = v.name || '';
  $id('ff-serving').value = v.serving || '';
  $id('ff-grams').value   = v.grams ?? '';
  $id('ff-unit').value    = v.unit || 'g';
  NUTRIENTS.forEach(k => { $id('ff-'+k).value = v[k] ?? ''; });
  openDlg('dlg-food');
}

function saveFoodForm() {
  const name = $id('ff-name').value.trim();
  if (!name) { toastMsg('Enter a name', true); return; }
  const [p,c,f] = ['p','c','f'].map(k => numOrNull($id('ff-'+k).value) ?? 0);
  let kcal = numOrNull($id('ff-kcal').value);
  if (kcal === null) kcal = Math.round(p*4 + c*4 + f*9);
  if (!kcal && !p && !c && !f && !confirm('Save this food with 0 calories?')) return;
  const grams = numOrNull($id('ff-grams').value) || null, unit = $id('ff-unit').value;
  const vals = { name, serving:$id('ff-serving').value.trim() || (grams ? `${grams} ${unit}` : '1 serving'), grams, unit, kcal, p, c, f };

  let food = nutrition.foods.find(x => x.id === foodForm.foodId);
  if (food) Object.assign(food, vals);
  else {
    food = { id:uid(), ...vals };
    if (foodForm.barcode) food.barcode = foodForm.barcode;
    nutrition.foods.push(food);
  }
  const {item, add} = foodForm;
  closeDlg('dlg-food');
  saveAll();
  if (item) {
    // Without a serving weight, an amount in grams can't be carried over.
    if (item.grams && grams) item.qty = isWeightBased(item) || isWeightBased(vals) ? item.qty*item.grams/grams : item.qty;
    Object.assign(item, vals);
    commitCtx(); openAmount(item.id, true);
  } else if (add) {
    food.used = Date.now();
    closeDlg('dlg-picker');
    openAmount(addToCtx(toItem(food)).id, true);
  } else { renderFood(); toastMsg('Food saved'); }
}

// ══════════════════════════════════════════════
//  MEAL / RECIPE BUILDER
// ══════════════════════════════════════════════
function openBuilder(kind, src) {
  draft = {
    kind, id:src?.id || null, name:src?.name || '',
    servings:src?.servings || 1, notes:src?.notes || '',
    items:(src?.items || []).map(i => ({...i, id:uid()}))
  };
  $id('builder-title').textContent = `${draft.id ? 'Edit' : 'New'} ${kind}`;
  $id('builder-name').value     = draft.name;
  $id('builder-servings').value = draft.servings;
  $id('builder-notes').value    = draft.notes;
  $id('builder-recipe').style.display = kind === 'recipe' ? '' : 'none';
  draftOrig = draftState();
  renderBuilder();
  openDlg('dlg-builder');
}
function draftState() {
  return JSON.stringify([$id('builder-name').value, $id('builder-servings').value, $id('builder-notes').value, draft.items]);
}
function renderBuilder() {
  $id('builder-items').innerHTML = draft.items.length ? draft.items.map(itemRow).join('')
    : '<div class="empty" style="padding:24px 12px;">No ingredients yet.</div>';
  const isRecipe = draft.kind === 'recipe';
  const t = perServing({items:draft.items, servings:isRecipe ? numOrNull($id('builder-servings').value) || 1 : 1});
  $id('builder-total').textContent = `${isRecipe ? 'Per serving' : 'Total'}: ${Math.round(t.kcal)} kcal · ${macroStr(t)}`;
}
function saveSlotAsMeal(slot) {
  // Drop diary-only fields so the meal can be logged to any day or slot.
  const items = nutrition.log.filter(e => e.date === foodDate && e.slot === slot).map(({date,slot,ts,...i}) => i);
  openBuilder('meal', {items});
}
function saveBuilder() {
  const name = $id('builder-name').value.trim();
  const servings = numOrNull($id('builder-servings').value);
  if (!name) { toastMsg('Enter a name', true); return; }
  if (!draft.items.length) { toastMsg('Add at least one ingredient', true); return; }
  if (draft.kind === 'recipe' && !servings) { toastMsg('Enter how many servings it makes', true); return; }
  const list = draft.kind === 'recipe' ? nutrition.recipes : nutrition.meals;
  const vals = { name, items:draft.items };
  if (draft.kind === 'recipe') { vals.servings = servings; vals.notes = $id('builder-notes').value.trim(); }
  const existing = list.find(x => x.id === draft.id);
  if (existing) Object.assign(existing, vals); else list.push({id:uid(), used:Date.now(), ...vals});
  closeDlg('dlg-builder');
  saveAll(); renderFood();
  toastMsg(draft.kind === 'recipe' ? 'Recipe saved' : 'Meal saved');
}
function cancelBuilder() {
  if (draftState() !== draftOrig && !confirm('Discard your changes?')) return;
  closeDlg('dlg-builder');
}

// ══════════════════════════════════════════════
//  BARCODES
// ══════════════════════════════════════════════
function checkDigitOk(code) {
  const d = code.split('').map(Number), check = d.pop();
  const sum = d.reverse().reduce((s,n,i) => s + n*(i%2 ? 1 : 3), 0);
  return (10 - sum%10) % 10 === check;
}
// UPC-E is a squeezed UPC-A: N XXXXXX C → 12 digits
function expandUpcE(e) {
  const [n,a,b,c,d,x,k,chk] = e;
  const body = '012'.includes(k) ? a+b+k+'0000'+c+d+x
    : k === '3' ? a+b+c+'00000'+d+x
    : k === '4' ? a+b+c+d+'00000'+x
    : a+b+c+d+x+'0000'+k;
  return n + body + chk;
}
// One spelling per product (EAN-13, or EAN-8), or null if it isn't a valid code.
function normalizeBarcode(raw, isUpcE=false) {
  let code = String(raw).replace(/\D/g,'');
  if (code.length === 8 && (isUpcE || !checkDigitOk(code))) {
    if (!'01'.includes(code[0])) return null;
    code = expandUpcE(code);
  }
  if (![8,12,13].includes(code.length) || !checkDigitOk(code)) return null;
  return code.length === 12 ? '0'+code : code;
}

let zxingReady = null;
function loadZxing() {
  if (!zxingReady) {
    zxingReady = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'lib/zxing-wasm/zxing_reader.js';
      s.onload = resolve; s.onerror = () => reject(new Error('Scanner failed to load'));
      document.head.appendChild(s);
    }).then(() => ZXingWASM.prepareZXingModule({
      overrides:{ locateFile:path => 'lib/zxing-wasm/'+path }, fireImmediately:true
    }));
    zxingReady.catch(() => { zxingReady = null; });   // allow a retry
  }
  return zxingReady;
}

async function openScanner(ctx) {
  if (ctx) pickCtx = ctx;
  stopScanner();
  const session = scanSession = { stream:null };
  $id('scan-manual').value = '';
  scanMsg('Starting camera…');
  openDlg('dlg-scan');
  const video = $id('scan-video');
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('no-camera');
    const zxing = loadZxing();
    zxing.catch(() => {});                            // reported by the await below
    const stream = await navigator.mediaDevices.getUserMedia({
      audio:false, video:{ facingMode:'environment', width:{ideal:1280}, height:{ideal:720} }
    });
    if (scanSession !== session) { stream.getTracks().forEach(t => t.stop()); return; }
    session.stream = stream;
    video.srcObject = stream;
    await video.play();
    await zxing;
  } catch(e) {
    if (scanSession !== session) return;
    stopScanner();
    scanMsg(e.name === 'NotAllowedError' ? 'Camera access is blocked. Allow it in your browser settings, or type the number below.'
      : e.message === 'Scanner failed to load' ? 'Scanner failed to load. Check your connection, or type the number below.'
      : 'No camera available. Type the number below.');
    return;
  }
  if (scanSession !== session) return;
  scanMsg('Point the camera at a barcode');
  scanLoop(session, video);
}

async function scanLoop(session, video) {
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', {willReadFrequently:true});
  let last = null;
  while (scanSession === session) {
    if (video.videoWidth) {
      const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = video.videoWidth*scale; canvas.height = video.videoHeight*scale;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      let hit = null;
      try {
        [hit] = await ZXingWASM.readBarcodes(ctx.getImageData(0,0,canvas.width,canvas.height),
          { formats:['EAN13','EAN8','UPCA','UPCE'], tryHarder:true, maxNumberOfSymbols:1 });
      } catch(e) { console.error('Barcode decode failed', e); }
      if (scanSession !== session) return;
      const code = hit?.text ? normalizeBarcode(hit.text, hit.format === 'UPCE') : null;
      // Two matching reads in a row guards against misreads on blurry frames.
      if (code && code === last) { navigator.vibrate?.(60); handleBarcode(code); return; }
      if (code) last = code;
    }
    await new Promise(r => setTimeout(r, 100));
  }
}

function stopScanner() {
  scanSession?.stream?.getTracks().forEach(t => t.stop());
  scanSession = null;
  $id('scan-video').srcObject = null;
}
function scanMsg(m) { $id('scan-msg').textContent = m; }

function submitManualBarcode() {
  const code = normalizeBarcode($id('scan-manual').value);
  if (!code) { toastMsg("That isn't a valid barcode number", true); return; }
  handleBarcode(code);
}

async function handleBarcode(code) {
  stopScanner();
  let food = nutrition.foods.find(f => f.barcode === code);
  if (!food) {
    scanMsg(`Looking up ${code}…`);
    const lookup = scanSession = { stream:null };     // closing the dialog cancels
    let found;
    try { found = await lookupBarcode(code); }
    catch(e) {
      if (scanSession !== lookup) return;
      scanSession = null;
      $id('scan-manual').value = code;
      scanMsg('Lookup failed. Check your connection and press Look up to retry.');
      return;
    }
    if (scanSession !== lookup) return;
    if (!found || !found.complete) {
      closeDlg('dlg-scan');
      openFoodForm({...(found?.food || {}), barcode:code}, { add:true,
        note: found ? 'Some nutrition facts are missing. Fill them in from the label.'
                    : `Barcode ${code} isn't in the database. Enter the label once and it will scan next time.` });
      return;
    }
    food = { id:uid(), ...found.food, barcode:code };
    nutrition.foods.push(food);
  }
  food.used = Date.now();
  closeDlg('dlg-scan'); closeDlg('dlg-picker');
  openAmount(addToCtx(toItem(food)).id, true);
}

// Returns null if unknown, else { food, complete }
async function lookupBarcode(code) {
  const fields = 'product_name,product_name_en,brands,serving_size,serving_quantity,serving_quantity_unit,nutriments';
  const r = await fetch(`${OFF_URL}${code}.json?fields=${fields}`, { signal:AbortSignal.timeout?.(15000), referrerPolicy:'no-referrer' });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Open Food Facts ${r.status}`);
  const d = await r.json();
  return d.status === 0 || !d.product ? null : parseOffProduct(d.product);
}

function parseOffProduct(p) {
  const n = p.nutriments || {};
  const read = per => {
    const kj = numOrNull(n['energy-kj_'+per]) ?? numOrNull(n['energy_'+per]);
    return {
      kcal: numOrNull(n['energy-kcal_'+per]) ?? (kj === null ? null : kj/4.184),
      p: numOrNull(n['proteins_'+per]), c: numOrNull(n['carbohydrates_'+per]), f: numOrNull(n['fat_'+per])
    };
  };
  const full  = v => NUTRIENTS.every(k => v[k] !== null);
  const grams = numOrNull(p.serving_quantity) || null;
  const label = (p.serving_size || '').trim();
  const unit  = p.serving_quantity_unit === 'ml' || (!p.serving_quantity_unit && /\d\s*ml\b/i.test(label)) ? 'ml' : 'g';
  const per100 = read('100g'), perServ = read('serving');

  let v, serving, size;
  if (full(perServ) && (label || grams)) {
    v = perServ; size = grams; serving = label || `${grams} ${unit}`;
  } else if (grams && full(per100)) {
    v = {}; NUTRIENTS.forEach(k => { v[k] = per100[k]*grams/100; });
    size = grams; serving = label || `${grams} ${unit}`;
  } else {
    v = per100; size = 100; serving = `100 ${unit}`;
  }
  const name  = (p.product_name || p.product_name_en || '').trim();
  const brand = (p.brands || '').split(',')[0].trim();
  const food  = { name: name && brand && !name.toLowerCase().includes(brand.toLowerCase()) ? `${name} (${brand})` : name || brand,
    serving, grams:size, unit };
  NUTRIENTS.forEach(k => { food[k] = v[k] === null ? null : round(v[k]); });
  return { food, complete: !!food.name && full(v) };
}

// ── Wiring ────────────────────────────────────
window.addEventListener('DOMContentLoaded', () => {
  $id('amount-slot').innerHTML = MEAL_SLOTS.map(s => `<option>${s}</option>`).join('');
  $id('dlg-scan').addEventListener('close', stopScanner);
  $id('dlg-builder').addEventListener('cancel', e => { e.preventDefault(); cancelBuilder(); });
  // The toast lives inside whichever dialog is on top; rescue it on close.
  document.querySelectorAll('dialog').forEach(d => d.addEventListener('close', () => {
    const t = d.querySelector('#toast');
    if (t) document.body.appendChild(t);
  }));
  const onEnter = (id, fn) => $id(id).addEventListener('keydown', e => { if (e.key === 'Enter') fn(); });
  onEnter('scan-manual', submitManualBarcode);
  onEnter('amount-qty', saveAmount);
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if ($id('dlg-scan').open && scanSession?.stream) closeDlg('dlg-scan'); }
  else rollFoodDate();
});
