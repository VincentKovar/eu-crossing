// Encrypted vault for details that are reused across forms.
// AES-256-GCM, key derived from the passphrase with PBKDF2-SHA-256 (600k rounds).
// Only ciphertext is written to localStorage; the key and plaintext live in memory until lock or reload.
const KEY = 'crossing.vault.v1';
const ITER = 600000;
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), ch => ch.charCodeAt(0));

let key = null, salt = null, data = null, timer = null, onLock = () => {};

async function derive(pass, saltBytes, iterations) {
  const material = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function persist() {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(data)));
  localStorage.setItem(KEY, JSON.stringify({ v: 1, iter: ITER, salt: b64(salt), iv: b64(iv), ct: b64(ct) }));
}
function touch() { clearTimeout(timer); timer = setTimeout(() => vault.lock(), 15 * 60000); }

export const vault = {
  supported: !!(globalThis.crypto && crypto.subtle),
  exists: () => !!localStorage.getItem(KEY),
  unlocked: () => !!key,
  data: () => data,
  onLock(fn) { onLock = fn; },
  async create(pass) {
    salt = crypto.getRandomValues(new Uint8Array(16));
    key = await derive(pass, salt, ITER);
    data = {};
    await persist(); touch();
  },
  async unlock(pass) {
    const box = JSON.parse(localStorage.getItem(KEY));
    const k = await derive(pass, unb64(box.salt), box.iter);
    try {
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, k, unb64(box.ct));
      data = JSON.parse(dec.decode(plain)); key = k; salt = unb64(box.salt); touch();
      return true;
    } catch { return false; }
  },
  async set(field, value) {
    if (!key) return;
    if (value) data[field] = value; else delete data[field];
    await persist(); touch();
  },
  lock() { key = null; data = null; salt = null; clearTimeout(timer); onLock(); },
  exportBlob: () => new Blob([localStorage.getItem(KEY)], { type: 'application/json' }),
  importText(text) {
    const box = JSON.parse(text);
    if (box.v !== 1 || !box.salt || !box.iv || !box.ct) throw new Error('Not a Crossing vault backup');
    localStorage.setItem(KEY, JSON.stringify(box)); this.lock();
  },
  destroy() { localStorage.removeItem(KEY); this.lock(); },
};
