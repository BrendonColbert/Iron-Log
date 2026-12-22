// ══════════════════════════════════════════════
//  SYNC — sign-in, saving to the server, merging edits from several devices,
//  and the one-time import from the old GitHub gist.
// ══════════════════════════════════════════════
const PENDING_KEY = 'il_pending';   // unsaved edits, kept in case the server can't be reached
const RETRY_MS    = 15000;

let signedIn   = false;
let serverRev  = 0;
let lastSaved  = '';                // JSON of the data as the server last had it
let saveTimer  = null;
let retryTimer = null;
let saving     = null;              // promise of the save in progress

class SignedOutError extends Error {}

async function api(method, path, body) {
  const r = await fetch('/api/'+path, {
    method, credentials:'same-origin',
    headers: body === undefined ? {} : {'Content-Type':'application/json'},
    body, signal:AbortSignal.timeout?.(30000)
  });
  const json = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== 'login') { showLogin(); throw new SignedOutError('Sign in again'); }
  return { status:r.status, ok:r.ok, json };
}

// ── The data document ─────────────────────────
function snapshot() { return JSON.stringify({ exercises, entries, nutrition }); }
function isDirty()  { return signedIn && snapshot() !== lastSaved; }

function applyData(d) {
  exercises = d?.exercises || [];
  entries   = d?.entries   || [];
  nutrition = normalizeNutrition(d?.nutrition);
  relinkOpenItems();
}

// Three-way merge by record id. `base` is what both sides started from.
// A side that changed a record wins; if both did, mine does. An edit beats a delete.
function mergeRecord(base, mine, theirs) {
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  return same(mine, base) ? theirs : (mine === undefined && !same(theirs, base)) ? theirs : mine;
}
function mergeList(base=[], mine=[], theirs=[], newFirst=false) {
  const map = l => new Map(l.map(x => [x.id, x]));
  const b = map(base), m = map(mine), t = map(theirs);
  const keep = theirs.map(x => mergeRecord(b.get(x.id), m.get(x.id), x)).filter(Boolean);
  const onlyMine = mine.filter(x => !t.has(x.id)).map(x => mergeRecord(b.get(x.id), x, undefined)).filter(Boolean);
  return newFirst ? [...onlyMine, ...keep] : [...keep, ...onlyMine];
}
function mergeData(base, mine, theirs) {
  const nb = normalizeNutrition(base?.nutrition), nm = normalizeNutrition(mine?.nutrition), nt = normalizeNutrition(theirs?.nutrition);
  const out = {
    exercises: mergeList(base?.exercises, mine?.exercises, theirs?.exercises),
    entries:   mergeList(base?.entries, mine?.entries, theirs?.entries, true),
    nutrition: { goals: mergeRecord(nb.goals, nm.goals, nt.goals) }
  };
  ['foods','log','meals','recipes'].forEach(k => { out.nutrition[k] = mergeList(nb[k], nm[k], nt[k]); });
  return out;
}

// ── Saving ────────────────────────────────────
function saveAll() {
  storePending();
  setSyncStatus('pending');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => sync(), 600);
}

function storePending() {
  try {
    if (isDirty()) localStorage.setItem(PENDING_KEY, JSON.stringify({ base:lastSaved, mine:snapshot() }));
    else localStorage.removeItem(PENDING_KEY);
  } catch(e) { console.warn('Could not keep unsaved edits on this device', e); }
}

// Pushes local edits, or fetches newer data when there are none.
// Resolves to true when this device and the server agree.
function sync(showFeedback=false) {
  if (!signedIn) return Promise.resolve(false);
  clearTimeout(saveTimer); clearTimeout(retryTimer);
  if (!saving) saving = runSync().finally(() => { saving = null; });
  return saving.then(ok => {
    if (showFeedback) toastMsg(ok ? 'Up to date' : "Can't reach the server", !ok);
    return ok;
  });
}

async function runSync() {
  setSyncStatus('syncing');
  try {
    if (!isDirty()) {
      const r = await api('GET', `data?rev=${serverRev}`);
      if (!r.ok) throw new Error(`Server ${r.status}`);
      if (!r.json.unchanged && !isDirty()) { adoptServer(r.json); refreshView(); }
    }
    while (isDirty()) {
      const mine = snapshot();
      const r = await api('PUT', 'data', `{"rev":${serverRev},"data":${mine}}`);
      if (r.status === 409) {
        const merged = mergeData(JSON.parse(lastSaved), JSON.parse(snapshot()), r.json.data);
        adoptServer(r.json);
        applyData(merged);
        refreshView();
      } else if (r.ok) {
        serverRev = r.json.rev; lastSaved = mine;
      } else throw new Error(`Server ${r.status}`);
      storePending();
    }
    setSyncStatus('ok');
    return true;
  } catch(e) {
    if (!(e instanceof SignedOutError)) {
      setSyncStatus('err');
      retryTimer = setTimeout(() => sync(), RETRY_MS);
    }
    return false;
  }
}

function adoptServer(doc) {
  applyData(doc.data);
  serverRev = doc.rev;
  lastSaved = snapshot();
}

function setSyncStatus(state) {
  const text = { ok:'Up to date', pending:'Saving…', syncing:'Saving…', err:'Not saved. Retrying…' }[state];
  document.getElementById('sync-dot').className = 'sync-dot ' + state;
  document.getElementById('sync-text').textContent = text;
  document.getElementById('settings-btn').setAttribute('aria-label', `Settings. ${text}`);
}

window.addEventListener('beforeunload', e => { if (isDirty()) e.preventDefault(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
window.addEventListener('online', () => sync());

// ── Sign in / out ─────────────────────────────
function showLogin(message='') {
  signedIn = false;
  clearTimeout(saveTimer); clearTimeout(retryTimer);
  document.querySelectorAll('dialog[open]').forEach(d => d.close());
  document.getElementById('app').hidden = true;
  document.getElementById('login-screen').hidden = false;
  document.getElementById('login-err').textContent = message;
}

async function startApp() {
  let r;
  try {
    r = await api('GET', 'data');
    if (!r.ok) throw new Error();
  } catch(e) {
    if (!(e instanceof SignedOutError)) showLogin("Can't reach the server. Check your connection and try again.");
    return;
  }
  adoptServer(r.json);
  if (r.json.data === null) {
    lastSaved = 'null';                                  // nothing on the server yet
    exercises = DEFAULT_EXERCISES.map(e => ({...e, id:uid()}));
  }
  signedIn = true;
  restorePending(r.json.data);
  document.getElementById('login-screen').hidden = true;
  document.getElementById('app').hidden = false;
  showView('log');
  sync();
}

function restorePending(serverData) {
  let pending;
  try { pending = JSON.parse(localStorage.getItem(PENDING_KEY)); } catch(e) { return; }
  if (!pending) return;
  applyData(mergeData(JSON.parse(pending.base), JSON.parse(pending.mine), serverData));
}

async function doLogin(ev) {
  ev.preventDefault();
  const inp = document.getElementById('inp-pass'), btn = document.getElementById('login-btn'), err = document.getElementById('login-err');
  err.textContent = '';
  btn.disabled = true;
  try {
    const r = await api('POST', 'login', JSON.stringify({ password:inp.value }));
    if (!r.ok) { err.textContent = r.json.error || 'Sign in failed.'; return; }
    inp.value = '';
    await startApp();
  } catch(e) {
    err.textContent = "Can't reach the server. Check your connection and try again.";
  } finally { btn.disabled = false; }
}

async function signOut() {
  if (isDirty() && !await sync() && !confirm("Some changes haven't been saved to the server. Sign out and lose them?")) return;
  try { await api('POST', 'logout', '{}'); }
  catch(e) {
    if (!(e instanceof SignedOutError)) { toastMsg("Can't reach the server, so you're still signed in", true); return; }
  }
  localStorage.removeItem(PENDING_KEY);
  signedIn = false;
  applyData(null); pendingSets = []; renderSetList();
  showLogin();
}

window.addEventListener('DOMContentLoaded', startApp);

// ══════════════════════════════════════════════
//  IMPORT FROM THE OLD GITHUB GIST
//  Everything is decrypted in the browser; the token and passphrase are not kept.
// ══════════════════════════════════════════════
const GIST_FILENAME = 'iron-log-data.enc';

async function importFromGithub(ev) {
  ev.preventDefault();
  const tokenEl = document.getElementById('imp-token'), passEl = document.getElementById('imp-pass');
  const btn = document.getElementById('imp-btn'), msg = document.getElementById('imp-msg');
  btn.disabled = true; msg.textContent = 'Importing…';
  try {
    const old = await readOldGist(tokenEl.value.trim(), passEl.value);
    const before = [entries.length, nutrition.log.length];
    adoptExerciseIds(old.exercises || []);
    // Records already here win, so importing twice is harmless.
    applyData(mergeData(null, JSON.parse(snapshot()), old));
    entries.sort((a,b) => (b.ts||0) - (a.ts||0));
    saveAll(); refreshView();
    tokenEl.value = passEl.value = msg.textContent = '';
    closeDlg('dlg-import');
    toastMsg(`Imported ${entries.length-before[0]} workouts, ${nutrition.log.length-before[1]} foods`);
  } catch(e) { msg.textContent = e.message; }
  finally { btn.disabled = false; }
}

// The same exercise has a different id here and in the gist; use the gist's.
function adoptExerciseIds(old) {
  old.forEach(o => {
    const here = exercises.find(e => e.id !== o.id && e.name.toLowerCase() === o.name.toLowerCase());
    if (!here || exercises.some(e => e.id === o.id)) return;
    entries.forEach(e => { if (e.exId === here.id) e.exId = o.id; });
    here.id = o.id;
  });
}

async function readOldGist(token, passphrase) {
  const gh = async path => {
    const r = await fetch('https://api.github.com/'+path, { headers:{ Authorization:`Bearer ${token}`, Accept:'application/vnd.github+json' } });
    if (r.status === 401) throw new Error('GitHub rejected that token.');
    if (!r.ok) throw new Error(`GitHub error ${r.status}.`);
    return r.json();
  };
  let found, page = 1, list;
  do {
    list  = await gh(`gists?per_page=100&page=${page++}`);
    found = list.find(g => g.files?.[GIST_FILENAME]);
  } while (!found && list.length === 100);
  if (!found) throw new Error('No Iron Log gist found on that account.');

  const file = (await gh('gists/'+found.id)).files[GIST_FILENAME];
  // The API cuts files off at about 1 MB; the full text is at raw_url.
  const raw = file.truncated ? await (await fetch(file.raw_url)).text() : file.content;
  const m = raw.match(/^SALT:([0-9a-f]{64})\nDATA:([0-9a-f]+)\s*$/);
  if (!m) throw new Error("That gist isn't in the expected format.");

  const bytes = hex => Uint8Array.from(hex.match(/../g), h => parseInt(h, 16));
  const pw  = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name:'PBKDF2', salt:bytes(m[1]), iterations:310000, hash:'SHA-256' },
    pw, { name:'AES-GCM', length:256 }, false, ['decrypt']);
  const buf = bytes(m[2]);
  let plain;
  try { plain = await crypto.subtle.decrypt({ name:'AES-GCM', iv:buf.slice(0,12) }, key, buf.slice(12)); }
  catch(e) { throw new Error('Wrong passphrase.'); }
  return JSON.parse(new TextDecoder().decode(plain));
}
