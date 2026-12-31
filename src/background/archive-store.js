const DB_NAME = 'native-read';
const DB_VERSION = 1;
const STORE_NAME = 'archives';

export function createArchiveStore(indexedDBImpl = globalThis.indexedDB) {
  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!indexedDBImpl) {
        reject(new Error('当前环境不支持 IndexedDB。'));
        return;
      }
      const request = indexedDBImpl.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error || new Error('无法打开归档数据库。'));
      request.onblocked = () => reject(new Error('归档数据库被其他页面占用。'));
    }).catch((error) => {
      // Allow a later call to retry opening the database.
      dbPromise = null;
      throw error;
    });
    return dbPromise;
  }

  function requestResult(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('归档数据库操作失败。'));
    });
  }

  function transactionComplete(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('归档数据库操作失败。'));
      tx.onabort = () => reject(tx.error || new Error('归档数据库事务被中止。'));
    });
  }

  async function runWrite(operation) {
    const db = await openDb();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const done = transactionComplete(tx);
    try {
      const result = operation(tx.objectStore(STORE_NAME));
      await done;
      return result;
    } catch (error) {
      // Observe the transaction outcome so a synchronous request throw cannot
      // leave an orphaned unhandled rejection behind.
      await done.catch(() => {});
      throw error;
    }
  }

  return {
    async get(id) {
      const db = await openDb();
      const tx = db.transaction(STORE_NAME, 'readonly');
      const value = await requestResult(tx.objectStore(STORE_NAME).get(id));
      return value === undefined ? null : value;
    },

    async put(record) {
      await runWrite((store) => store.put(record));
      return record;
    },

    async remove(id) {
      await runWrite((store) => store.delete(id));
    },

    async list() {
      const db = await openDb();
      const tx = db.transaction(STORE_NAME, 'readonly');
      const records = await requestResult(tx.objectStore(STORE_NAME).getAll());
      return (records || [])
        .slice()
        .sort((a, b) => (Number(b?.savedAt) || 0) - (Number(a?.savedAt) || 0));
    },
  };
}

export const archiveStore = createArchiveStore();
