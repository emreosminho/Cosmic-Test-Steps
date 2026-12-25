'use strict';
// Capture only after an explicit start. Request bodies, headers and URL queries are never collected.
const QA_DIAGNOSTICS_PREFIX = 'qa_diagnostics_';
const qaDiagnosticQueues = new Map();
function qaDiagnosticUpdate(tabId, change) {
  const previous = qaDiagnosticQueues.get(tabId) || Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    const key = QA_DIAGNOSTICS_PREFIX + tabId;
    const saved = (await chrome.storage.session.get(key))[key] || { active: false, entries: [] };
    const result = change(saved);
    if (result) await chrome.storage.session.set({ [key]: result });
    return result || saved;
  });
  qaDiagnosticQueues.set(tabId, next);
  next.finally(() => { if (qaDiagnosticQueues.get(tabId) === next) qaDiagnosticQueues.delete(tabId); }).catch(() => {});
  return next;
}
function qaDiagnosticAppend(tabId, entry) {
  return qaDiagnosticUpdate(tabId, state => {
    if (!state.active) return null;
    state.entries.push({ ...entry, id: crypto.randomUUID(), time: new Date().toISOString() });
    state.entries = state.entries.slice(-100);
    return state;
  });
}
function qaSafeUrl(value) {
  try { const url = new URL(value); return `${url.origin}${url.pathname}`.slice(0, 500); }
  catch { return '[adres alınamadı]'; }
}
function qaSanitizeConsole(value) {
  return value.replace(/https?:\/\/[^\s"'<>]+/gi, url => qaSafeUrl(url))
    .replace(/\b(bearer\s+)[A-Za-z0-9._~+\/-]+/gi, '$1[gizlendi]')
    .replace(/\b(password|passwd|token|secret|authorization|cookie|şifre)\b\s*[:=]\s*[^\s,;]+/gi, '$1=[gizlendi]')
    .slice(0, 1000);
}
chrome.webRequest?.onCompleted.addListener(details => {
  if (details.tabId < 0 || details.statusCode < 400) return;
  void qaDiagnosticAppend(details.tabId, { kind: 'network', text: `${details.method} ${qaSafeUrl(details.url)} — HTTP ${details.statusCode}` }).catch(() => {});
}, { urls: ['<all_urls>'] });
chrome.webRequest?.onErrorOccurred.addListener(details => {
  if (details.tabId < 0) return;
  void qaDiagnosticAppend(details.tabId, { kind: 'network', text: `${details.method} ${qaSafeUrl(details.url)} — ${String(details.error).slice(0, 120)}` }).catch(() => {});
}, { urls: ['<all_urls>'] });
chrome.tabs?.onRemoved?.addListener(tabId => { void chrome.storage.session.remove(QA_DIAGNOSTICS_PREFIX + tabId).catch(() => {}); });
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!['QA_DIAGNOSTICS_START', 'QA_DIAGNOSTICS_GET', 'QA_DIAGNOSTICS_STOP', 'QA_DIAGNOSTICS_CONSOLE'].includes(message.type)) return;
  if (sender.id !== chrome.runtime.id || !sender.tab?.id) { sendResponse({ success: false, error: 'Test sekmesi bulunamadı.' }); return false; }
  const tabId = sender.tab.id;
  if (message.type !== 'QA_DIAGNOSTICS_CONSOLE' && sender.url !== chrome.runtime.getURL('panel/panel.html')) {
    sendResponse({ success: false, error: 'Geçersiz kayıt kaynağı.' }); return false;
  }
  const run = async () => {
    if (message.type === 'QA_DIAGNOSTICS_CONSOLE') {
      if (sender.frameId !== 0 || typeof message.text !== 'string') return { success: false };
      await qaDiagnosticAppend(tabId, { kind: 'console', text: qaSanitizeConsole(message.text) });
      return { success: true };
    }
    if (message.type === 'QA_DIAGNOSTICS_START') {
      if (typeof message.scenarioId !== 'string' || !message.scenarioId || typeof message.workspaceId !== 'string') throw new Error('Senaryo seçilemedi.');
      const existing = await qaDiagnosticUpdate(tabId, () => null);
      if (existing.active) throw new Error('Bu sekmede bir teknik kayıt devam ediyor. Önce onu inceleyip durdurun.');
      await qaDiagnosticUpdate(tabId, () => ({ active: true, entries: [], scenarioId: message.scenarioId, workspaceId: message.workspaceId }));
      try {
        await chrome.scripting.executeScript({ target: { tabId }, world: 'ISOLATED', func: () => {
          if (window.__qaDiagnosticsBridge) return;
          window.__qaDiagnosticsBridge = true;
          window.addEventListener('message', event => {
            if (event.source !== window || event.data?.type !== '__QA_DIAGNOSTICS_CONSOLE__' || typeof event.data.text !== 'string') return;
            try { chrome.runtime.sendMessage({ type: 'QA_DIAGNOSTICS_CONSOLE', text: event.data.text.slice(0, 1000) }).catch(() => {}); } catch {}
          });
        } });
        await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: () => {
          if (window.__qaDiagnosticsHook) return;
          window.__qaDiagnosticsHook = true;
          const emit = value => {
            let text;
            try { text = value instanceof Error ? value.message : typeof value === 'string' ? value : '[nesne ayrıntısı gizlendi]'; } catch { text = '[hata ayrıntısı alınamadı]'; }
            window.postMessage({ type: '__QA_DIAGNOSTICS_CONSOLE__', text: String(text).slice(0, 1000) }, '*');
          };
          const original = console.error;
          console.error = function(...args) { try { emit(args.map(a => typeof a === 'string' ? a : a instanceof Error ? a.message : '[nesne gizlendi]').join(' ')); } catch {} return original.apply(this, args); };
          window.addEventListener('error', event => emit(event.message || 'Sayfa hatası'));
          window.addEventListener('unhandledrejection', event => emit(event.reason));
        } });
      } catch (error) { await qaDiagnosticUpdate(tabId, state => ({ ...state, active: false })); throw error; }
    }
    if (message.type === 'QA_DIAGNOSTICS_STOP') await qaDiagnosticUpdate(tabId, state => ({ ...state, active: false }));
    const state = await qaDiagnosticUpdate(tabId, () => null);
    return { success: true, ...state };
  };
  run().then(sendResponse).catch(error => sendResponse({ success: false, error: error.message }));
  return true;
});
