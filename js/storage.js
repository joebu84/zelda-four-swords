const DB_NAME = "zelda-lttp-fs";
const DB_VERSION = 1;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("vault")) db.createObjectStore("vault");
      if (!db.objectStoreNames.contains("saves")) db.createObjectStore("saves");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function withStore(store, mode, fn) {
  const db = await openDb();
  try {
    const tx = db.transaction(store, mode);
    const result = await fn(tx.objectStore(store));
    await txDone(tx);
    return result;
  } finally {
    db.close();
  }
}

function reqAsPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadVault() {
  return withStore("vault", "readonly", (store) => reqAsPromise(store.get("rom")));
}

export async function saveVault(record) {
  return withStore("vault", "readwrite", (store) => reqAsPromise(store.put(record, "rom")));
}

export async function clearVault() {
  return withStore("vault", "readwrite", (store) => reqAsPromise(store.delete("rom")));
}

export async function loadBattery(slot = "p1") {
  return withStore("saves", "readonly", (store) => reqAsPromise(store.get(slot)));
}

export async function saveBattery(bytes, slot = "p1") {
  const copy = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes);
  return withStore("saves", "readwrite", (store) => reqAsPromise(store.put(copy, slot)));
}

export async function clearSaves() {
  return withStore("saves", "readwrite", (store) => reqAsPromise(store.clear()));
}

export async function hasVault() {
  const record = await loadVault();
  return !!(record && record.ciphertext);
}
