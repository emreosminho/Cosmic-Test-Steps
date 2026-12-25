'use strict';
globalThis.QAVideoStore = (() => {
  function database() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('qa_test_videos', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('videos');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Video depolama alanı açılamadı.'));
    });
  }
  async function run(mode, operation) {
    const db = await database();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('videos', mode), request = operation(tx.objectStore('videos'));
        tx.oncomplete = () => resolve(request.result);
        tx.onerror = tx.onabort = () => reject(tx.error || new Error('Video kaydedilemedi.'));
      });
    } finally { db.close(); }
  }
  return { put: (id, blob) => run('readwrite', store => store.put(blob, id)),
    get: id => run('readonly', store => store.get(id)), remove: id => run('readwrite', store => store.delete(id)) };
})();
