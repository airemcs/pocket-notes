// Unlocks the lessons and keeps them on this device. Everything on the server is encrypted.
const $ = id => document.getElementById(id);
const ROOMS = 'lessons', CURRENT = 'current.json';

const db = () => new Promise((ok, no) => {
  const r = indexedDB.open('study', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('keys');
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
const keyStore = async (mode, act) => {
  const store = (await db()).transaction('keys', mode).objectStore('keys');
  return new Promise((ok, no) => { const r = act(store); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
};
const savedKey = () => keyStore('readonly', s => s.get('key')).catch(() => undefined);

const bytes = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
const clean = t => t.toLowerCase().replace(/[^a-z0-9]/g, '');
const derive = async (pass, list) => crypto.subtle.deriveKey(
  { name: 'PBKDF2', hash: 'SHA-256', salt: bytes(list.salt), iterations: list.rounds },
  await crypto.subtle.importKey('raw', new TextEncoder().encode(clean(pass)), 'PBKDF2', false, ['deriveKey']),
  { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
const decrypt = (key, buf) => crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, key, buf.slice(12));
const hash = async buf => [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(b => b.toString(16).padStart(2, '0')).join('');

const latest = async () => {
  const r = await fetch('list.json', { cache: 'no-store' });
  if (!r.ok) throw new Error('list');
  return r.json();
};
const kept = async () => (await (await caches.open(ROOMS)).match(CURRENT))?.json();

// Files already here are skipped, so an interrupted download carries on where it stopped.
async function download(list, progress = () => {}) {
  const cache = await caches.open(ROOMS), all = list.files.reduce((t, f) => t + f.size, 0);
  let got = 0;
  for (const f of list.files) {
    if (!await cache.match(f.name)) {
      const r = await fetch(f.name, { cache: 'no-store' });
      if (!r.ok) throw new Error('file');
      const buf = await r.arrayBuffer();
      if (await hash(buf) !== f.hash) throw new Error('damaged');
      await cache.put(f.name, new Response(buf));
    }
    progress((got += f.size) / all, got, all);
  }
  await cache.put(CURRENT, new Response(JSON.stringify(list)));
}

async function openCourse(key, list) {
  const cache = await caches.open(ROOMS);
  const read = async name => decrypt(key, await (await cache.match(name)).arrayBuffer());
  const { html, sound } = JSON.parse(new TextDecoder().decode(await read(list.files[0].name)));
  const parts = [];
  for (const f of list.files.slice(1)) parts.push(new Blob([await read(f.name)]));
  // One entry per recording. The address is made when it's first played.
  window.SOUND = sound.map(l => l.at.slice(1).map((end, i) => {
    let url;
    return { length: (end - l.at[i]) * 4 / 3, url: () => url ??= URL.createObjectURL(parts[l.part].slice(l.at[i], end, 'audio/mpeg')) };
  }));
  const page = new DOMParser().parseFromString(html, 'text/html');
  $('lockstyle').remove();
  document.title = page.title;
  document.head.append(...page.head.querySelectorAll('style'));
  for (const a of page.documentElement.attributes) document.documentElement.setAttribute(a.name, a.value);
  document.body.replaceWith(page.body);
  // Parsed scripts don't run until they're made again.
  for (const old of document.body.querySelectorAll('script:not([type])')) {
    const s = document.createElement('script');
    s.textContent = old.textContent;
    old.replaceWith(s);
  }
}

// A newer copy is saved quietly, and used the next time the app opens.
async function refresh(list) {
  try {
    const next = await latest();
    if (next.version === list.version || next.salt !== list.salt) return;
    await download(next);
    const cache = await caches.open(ROOMS), keep = new Set([CURRENT, ...next.files.map(f => f.name), ...list.files.map(f => f.name)]);
    for (const r of await cache.keys()) if (!keep.has(r.url.split('/').pop())) await cache.delete(r);
  } catch { /* offline, or try again next time */ }
}

async function fetchAndOpen(key, list) {
  $('lock').hidden = true;
  $('head').textContent = 'Saving your lessons';
  $('lead').textContent = 'Keep this screen open until it finishes. After this, it works without internet.';
  $('bar').hidden = false;
  const awake = await navigator.wakeLock?.request('screen').catch(() => null);
  try {
    await navigator.storage?.persist?.().catch(() => false);
    await download(list, (part, got, all) => {
      $('bar').value = part;
      $('say').textContent = `${Math.round(got / 1e6)} of ${Math.round(all / 1e6)} MB`;
    });
    $('head').textContent = 'Opening…';
    await openCourse(key, list);
  } catch (e) {
    $('head').textContent = 'The download stopped';
    $('lead').textContent = e.name === 'QuotaExceededError' ? 'Your phone is out of space. Free about 200 MB, then try again.' : 'Check your internet, then try again. It continues where it stopped.';
    $('lock').hidden = false;
    $('pass').closest('form').dataset.retry = '1';
    $('pass').hidden = document.querySelector('label').hidden = true;
    $('pass').required = false;
    $('go').textContent = 'Try again';
    $('go').disabled = false;
  } finally { awake?.release(); }
}

function askPass() {
  $('head').textContent = 'Locked';
  const iphone = /iPhone|iPad/.test(navigator.userAgent), inApp = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  $('lead').textContent = iphone && !inApp
    ? 'First add this to your Home Screen: tap Share, then Add to Home Screen. Then open it from there, and unlock it there.'
    : 'Type your passphrase. You only need it once on this device.';
  $('lock').hidden = false;
}

$('lock').onsubmit = async e => {
  e.preventDefault();
  $('go').disabled = true;
  $('say').textContent = 'Checking…';
  try {
    if (e.target.dataset.retry) return await fetchAndOpen(await savedKey(), await latest());
    const list = await latest(), key = await derive($('pass').value, list);
    try { await decrypt(key, bytes(list.check).buffer); } catch {
      $('say').textContent = 'That isn’t the passphrase. Check it, and try again.';
      $('go').disabled = false;
      return;
    }
    await keyStore('readwrite', s => s.put(key, 'key'));
    await fetchAndOpen(key, list);
  } catch {
    $('say').textContent = 'No connection. You need internet the first time.';
    $('go').disabled = false;
  }
};

navigator.serviceWorker?.register('sw.js').catch(() => {});
const [key, list] = await Promise.all([savedKey(), kept().catch(() => undefined)]);
if (key && list) {
  try { await openCourse(key, list); refresh(list); } catch { askPass(); }
} else if (key) {
  try { await fetchAndOpen(key, await latest()); } catch { askPass(); }
} else askPass();
