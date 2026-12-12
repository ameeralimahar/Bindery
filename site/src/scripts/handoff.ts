/* Hand a picked file from one page to another without uploading it or
   making the visitor choose it twice. Files go into IndexedDB, which can
   store File objects directly, and are removed as soon as they are read.

   Carried over unchanged in behaviour from v1's app.js so an in-flight
   handoff still works if a visitor has one page cached from the old site
   and lands on a new one. */

const DB_NAME = 'bindery';
const STORE = 'h';
const KEY = 'files';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function handoffPut(files: File[]): Promise<void> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(files, KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function handoffTake(): Promise<File[]> {
  const db = await open();
  return new Promise((resolve) => {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const get = store.get(KEY);
    get.onsuccess = () => {
      // Read once: a refresh should not silently reuse a stale file.
      store.delete(KEY);
      resolve((get.result as File[]) ?? []);
    };
    get.onerror = () => resolve([]);
  });
}
