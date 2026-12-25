// Shared storage updates are serialized in the worker; panels send only their edits.
globalThis.QASharedState = (() => {
  const clone = value => structuredClone(value);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  const safe = key => !['__proto__', 'constructor', 'prototype'].includes(key);
  const id = value => String(value.id);
  const records = value => Array.isArray(value) && value.every(item => object(item) && item.id !== undefined);

  function diff(before, after, path = []) {
    if (same(before, after)) return [];
    if (Array.isArray(after)) {
      const previous = Array.isArray(before) ? before : [];
      if (records(previous) && records(after)) {
        const old = new Map(previous.map(item => [id(item), item]));
        const next = new Map(after.map(item => [id(item), item]));
        const commonBefore = previous.map(id).filter(key => next.has(key));
        const appended = [...commonBefore, ...after.filter(item => !old.has(id(item))).map(id)];
        return [{ kind: 'records', path, add: after.filter(item => !old.has(id(item))),
          remove: previous.filter(item => !next.has(id(item))).map(id),
          update: after.filter(item => old.has(id(item))).map(item => ({ id: id(item), edits: diff(old.get(id(item)), item) })).filter(item => item.edits.length),
          order: same(appended, after.map(id)) ? null : after.map(id) }];
      }
      return [{ kind: 'values', path, add: after.filter(item => !previous.some(old => same(old, item))),
        remove: previous.filter(item => !after.some(next => same(next, item))) }];
    }
    if (object(after)) {
      const previous = object(before) ? before : {};
      return [...new Set([...Object.keys(previous), ...Object.keys(after)])].filter(safe).flatMap(key =>
        Object.hasOwn(after, key) ? diff(previous[key], after[key], [...path, key]) : [{ kind: 'delete', path: [...path, key] }]);
    }
    return [{ kind: 'set', path, value: after }];
  }

  function apply(value, edits) {
    let result = clone(value || {});
    for (const edit of edits) {
      if (!Array.isArray(edit.path) || edit.path.some(key => typeof key !== 'string' || !safe(key))) throw new Error('Geçersiz kayıt alanı.');
      if (!edit.path.length) { if (edit.kind === 'set') result = clone(edit.value); continue; }
      let parent = result;
      for (const key of edit.path.slice(0, -1)) {
        if (!object(parent[key])) parent[key] = {};
        parent = parent[key];
      }
      const key = edit.path.at(-1);
      if (edit.kind === 'delete') { delete parent[key]; continue; }
      if (edit.kind === 'set') { parent[key] = clone(edit.value); continue; }
      let list = Array.isArray(parent[key]) ? parent[key] : [];
      if (edit.kind === 'records') {
        list = list.filter(item => !edit.remove.includes(id(item)));
        for (const item of edit.add) if (!list.some(existing => id(existing) === id(item))) list.push(clone(item));
        for (const change of edit.update) {
          const index = list.findIndex(item => id(item) === change.id);
          if (index !== -1) list[index] = apply(list[index], change.edits);
        }
        if (edit.order) {
          const rank = new Map(edit.order.map((entry, index) => [entry, index]));
          list.sort((a, b) => (rank.get(id(a)) ?? Infinity) - (rank.get(id(b)) ?? Infinity));
        }
      } else if (edit.kind === 'values') {
        list = list.filter(item => !edit.remove.some(entry => same(entry, item)));
        for (const item of edit.add) if (!list.some(entry => same(entry, item))) list.push(clone(item));
      } else throw new Error('Geçersiz kayıt işlemi.');
      parent[key] = list;
    }
    return result;
  }

  function connect(key, defaults, onChange, onError) {
    const reloadMessage = 'Uzantı yeniden yüklendi. Bu test sekmesini yenileyip paneli tekrar açın. Kayıtlı verileriniz korunur.';
    const contextValid = () => {
      try { return Boolean(globalThis.chrome?.runtime?.id); } catch { return false; }
    };
    const invalidated = error => /extension context invalidated/i.test(error?.message || String(error));
    let remote = clone(defaults), view = clone(defaults), revision = -1;
    let pending = [], writing = false, timer = null, initialized = false, stopped = false;
    let rejectReady, cancelInFlight = null;
    const waiters = [];
    function deactivate() {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer); timer = null;
      try { chrome.storage.onChanged.removeListener?.(storageChanged); } catch { /* old extension context */ }
      globalThis.document?.removeEventListener?.('visibilitychange', visibilityChanged);
      const error = new Error(reloadMessage);
      cancelInFlight?.(error);
      rejectReady?.(error);
      waiters.splice(0).forEach(waiter => waiter.reject(error));
      onError(reloadMessage);
    }
    const reconcile = () => {
      view = pending.filter(batch => batch.workspaceId === (remote._testWorkspaceId || '')).reduce((state, batch) => apply(state, batch.edits), clone(remote));
      onChange(clone(view));
    };
    const receive = state => {
      if (stopped) return;
      const incoming = state || clone(defaults);
      const nextRevision = incoming._revision || 0;
      if (nextRevision < revision) { reconcile(); return; }
      revision = nextRevision; remote = clone(incoming); reconcile();
    };
    function storageChanged(changes, area) {
      if (stopped) return;
      if (!contextValid()) { deactivate(); return; }
      if (area === 'local' && changes[key]) receive(changes[key].newValue);
    }
    function readCurrent(onRead, onFailure = () => {}) {
      if (stopped || !contextValid()) { deactivate(); return; }
      try {
        chrome.storage.local.get(key, result => {
          let error;
          try { error = chrome.runtime.lastError; } catch (failure) { error = failure; }
          if (stopped) return;
          if (!contextValid() || invalidated(error)) { deactivate(); return; }
          if (error) { onError(error.message); onFailure(new Error(error.message)); return; }
          onRead(result?.[key]);
        });
      } catch (error) {
        if (!contextValid() || invalidated(error)) deactivate();
        else { onError(error.message); onFailure(error); }
      }
    }
    const ready = new Promise((resolve, reject) => {
      rejectReady = reject;
      if (!contextValid()) { deactivate(); return; }
      try {
        chrome.storage.onChanged.addListener(storageChanged);
        readCurrent(state => {
          receive(state); initialized = true; resolve(); void flush();
        }, reject);
      } catch (error) {
        if (!contextValid() || invalidated(error)) deactivate();
        else { onError(error.message); reject(error); }
      }
    });
    // Callers still receive the rejection, without an unhandled rejection before they attach.
    void ready.catch(() => {});
    async function flush() {
      clearTimeout(timer); timer = null;
      if (stopped) return;
      if (!contextValid()) { deactivate(); return; }
      if (!initialized || writing) return;
      writing = true;
      try {
        while (pending.length && !stopped) {
          const batch = pending[0];
          const response = await new Promise((resolve, reject) => {
            let finished = false;
            const finish = (error, state) => {
              if (finished) return;
              finished = true; clearTimeout(deadline); cancelInFlight = null;
              if (error) reject(error); else resolve(state);
            };
            const deadline = setTimeout(() => finish(new Error('Kayıt servisi yanıt vermedi. Sayfayı yenilemeden tekrar kaydedin.')), 15000);
            cancelInFlight = error => finish(error);
            try {
              chrome.runtime.sendMessage({ type: 'UPDATE_SHARED_STATE', key, edits: batch.edits, requestId: batch.id, workspaceId: batch.workspaceId }, reply => {
                let error;
                try { error = chrome.runtime.lastError; } catch (failure) { error = failure; }
                if (stopped || !contextValid() || invalidated(error)) { deactivate(); return; }
                if (error || !reply?.success) finish(new Error(error?.message || reply?.error || 'Kayıt yapılamadı.'));
                else finish(null, reply.state);
              });
            } catch (error) { finish(error); }
          });
          if (stopped) break;
          pending.shift();
          receive(response);
        }
        waiters.splice(0).forEach(waiter => waiter.resolve());
      } catch (error) {
        if (!contextValid() || invalidated(error)) deactivate();
        else if (!stopped) onError(error.message);
        waiters.splice(0).forEach(waiter => waiter.reject(error));
      } finally { writing = false; }
    }
    function save(snapshot, immediate = false) {
      const edits = diff(view, snapshot).filter(edit => !['_revision', '_testWorkspaceId'].includes(edit.path[0]));
      if (edits.length) {
        const workspaceId = view._testWorkspaceId || '';
        pending.push({ id: crypto.randomUUID(), edits: clone(edits), workspaceId });
        view = { ...clone(snapshot), _testWorkspaceId: workspaceId };
      }
      if (stopped || !contextValid()) { deactivate(); return; }
      if (immediate) void flush();
      else { clearTimeout(timer); timer = setTimeout(flush, 200); }
    }
    async function settled() {
      await ready;
      if (stopped || !contextValid()) { deactivate(); throw new Error(reloadMessage); }
      if (!pending.length && !writing) return;
      return new Promise((resolve, reject) => { waiters.push({ resolve, reject }); void flush(); });
    }
    function visibilityChanged() {
      if (stopped) return;
      if (!contextValid()) { deactivate(); return; }
      if (!document.hidden) readCurrent(receive);
      void flush();
    }
    if (!stopped) globalThis.document?.addEventListener?.('visibilitychange', visibilityChanged);
    return { ready, save, settled, receive, get: () => clone(view) };
  }
  return { diff, apply, connect };
})();
