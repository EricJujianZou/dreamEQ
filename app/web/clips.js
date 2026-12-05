// Recorded clips live in IndexedDB on the phone, because localStorage is too
// small for audio. A clip is saved here before it goes anywhere else.
const DB = 'dream-clips';
const STORE = 'clips';
let opening = null;

function open() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { opening = null; reject(req.error); };
    });
  }
  return opening;
}

function run(mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    let out;
    if (req) req.onsuccess = () => { out = req.result; };
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('aborted'));
  }));
}

// Some browsers store a Blob in IndexedDB only as raw bytes, so keep both.
export async function putClip({ id, blob, mime, sec, at }) {
  const bytes = await blob.arrayBuffer();
  await run('readwrite', (s) => s.put({ id, bytes, mime, sec, at }));
  return id;
}

export async function getClip(id) {
  const row = await run('readonly', (s) => s.get(id));
  if (!row) return null;
  return { ...row, blob: new Blob([row.bytes], { type: row.mime }) };
}

export function deleteClip(id) {
  return run('readwrite', (s) => s.delete(id));
}
