// content_script.js
// Responsibilities:
//   - Inject and toggle the sidebar iframe
//   - Relay screenshot requests between panel and background
//   - Persist panel open/close state across page loads and tabs

const PANEL_WIDTH  = '360px';
const PANEL_ID     = '__qa_test_panel_iframe__';
const TOGGLE_ID    = '__qa_test_panel_toggle__';
const STORAGE_KEY  = 'qa_panel_open';
const CAPTURE_TIMEOUT_MS = 12000;
const PANEL_MOTION_MS = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 0 : 380;
const PANEL_MOTION = `transform ${PANEL_MOTION_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;

let panelIframe  = null;
let toggleTab    = null;
let panelVisible = false;
let panelSuppressed = false; // geçici gizleme (ekran görüntüsü / alan seçimi)
let activeCapture = null;
let pendingCaptureContext = null;
let extensionContextRetired = false;
let panelStateChanged = false;
let videoUiWasVisible = null;
let photoEditorRestore = null;

function retireExtensionContext(error) {
  if (/extension context invalidated/i.test(error?.message || '')) extensionContextRetired = true;
}

function extensionContextAvailable() {
  try { return !extensionContextRetired && Boolean(globalThis.chrome?.runtime?.id); } catch { return false; }
}

// ─── Panel lifecycle ──────────────────────────────────────────────────────────

function createToggleTab() {
  const existing = document.getElementById(TOGGLE_ID);
  if (existing) existing.remove();

  const tab = document.createElement('button');
  tab.id = TOGGLE_ID;
  tab.title = 'Paneli gizle / göster';
  tab.setAttribute('aria-label', 'Paneli gizle veya göster');
  tab.innerHTML = '&#8250;'; // ›

  Object.assign(tab.style, {
    position:        'fixed',
    top:             '50%',
    right:           '0',
    transform:       `translate(-${PANEL_WIDTH}, -50%)`,
    width:           '26px',
    height:          '48px',
    background:      '#2a2520',
    color:           '#ebe8ec',
    border:          'none',
    borderRadius:    '6px 0 0 6px',
    cursor:          'pointer',
    zIndex:          '2147483646',
    fontSize:        '18px',
    lineHeight:      '1',
    display:         'flex',
    alignItems:      'center',
    justifyContent:  'center',
    boxShadow:       '-2px 0 8px rgba(0,0,0,0.18)',
    transition:      `${PANEL_MOTION}, background 150ms ease`,
    padding:         '0',
    outline:         'none',
  });

  tab.addEventListener('mouseenter', () => { tab.style.background = '#D07E47'; });
  tab.addEventListener('mouseleave', () => { tab.style.background = panelVisible ? '#2a2520' : '#3d3540'; });
  tab.addEventListener('click', () => togglePanel());

  document.documentElement.appendChild(tab);
  return tab;
}

function createPanel() {
  const existing = document.getElementById(PANEL_ID);
  if (existing) existing.remove();

  const iframe = document.createElement('iframe');
  iframe.id  = PANEL_ID;
  iframe.src = chrome.runtime.getURL('panel/panel.html');

  Object.assign(iframe.style, {
    position:   'fixed',
    top:        '0',
    right:      '0',
    width:      PANEL_WIDTH,
    height:     '100vh',
    border:     'none',
    zIndex:     '2147483647',
    boxShadow:  '-4px 0 20px rgba(42,37,32,0.18)',
    background: 'transparent',
    transform:  'translateX(100%)',
    visibility: 'hidden',
    transition: `${PANEL_MOTION}, visibility 0s`,
  });

  if (!toggleTab) toggleTab = createToggleTab();

  document.documentElement.appendChild(iframe);
  // Commit the offscreen position before starting the first slide-in.
  iframe.getBoundingClientRect();
  iframe.style.visibility = 'visible';
  iframe.style.transform = 'translateX(0)';
  applyBodyMargin(true);
  panelVisible = true;
  return iframe;
}

function showPanel() {
  panelSuppressed = false;
  panelIframe.style.display = 'block';
  panelIframe.getBoundingClientRect();
  panelIframe.style.transition = `${PANEL_MOTION}, visibility 0s`;
  panelIframe.style.visibility = 'visible';
  panelIframe.style.transform = 'translateX(0)';
  panelIframe.style.pointerEvents = 'auto';
  applyBodyMargin(true);
  panelVisible = true;
  if (toggleTab) {
    toggleTab.style.display = 'flex';
    toggleTab.style.transform = `translate(-${PANEL_WIDTH}, -50%)`;
    toggleTab.innerHTML = '&#8250;'; // ›  (close arrow)
    toggleTab.style.background = '#2a2520';
  }
}

function hidePanel() {
  panelSuppressed = false;
  panelIframe.style.display = 'block';
  panelIframe.style.transition = `${PANEL_MOTION}, visibility 0s linear ${PANEL_MOTION_MS}ms`;
  panelIframe.style.transform = 'translateX(100%)';
  panelIframe.style.visibility = 'hidden';
  panelIframe.style.pointerEvents = 'none';
  applyBodyMargin(false);
  panelVisible = false;
  if (toggleTab) {
    toggleTab.style.display = 'flex';
    toggleTab.style.transform = 'translate(0, -50%)';
    toggleTab.innerHTML = '&#8249;'; // ‹  (open arrow)
    toggleTab.style.background = '#3d3540';
  }
}

// Toggle and persist the new state for other tabs
function togglePanel() {
  if (!extensionContextAvailable()) return;
  if (!panelIframe) {
    panelIframe = createPanel();
    setPanelState(true);
  } else if (panelVisible) {
    hidePanel();
    setPanelState(false);
  } else {
    showPanel();
    setPanelState(true);
  }
}

// Open without toggling (used when auto-restoring state on a new tab)
function openPanel() {
  if (!extensionContextAvailable()) return;
  if (!toggleTab) toggleTab = createToggleTab();
  if (!panelIframe) {
    panelIframe = createPanel();
  } else if (!panelVisible) {
    showPanel();
  }
}

// Push page content left so the panel doesn't cover it
function applyBodyMargin(enable) {
  if (enable) {
    document.documentElement.style.setProperty('margin-right', PANEL_WIDTH, 'important');
  } else {
    document.documentElement.style.setProperty('margin-right', '0', 'important');
  }
}

// ─── Storage helpers ──────────────────────────────────────────────────────────

function setPanelState(isOpen) {
  if (!extensionContextAvailable()) return;
  panelStateChanged = true;
  try {
    chrome.storage.local.set({ [STORAGE_KEY]: isOpen }, () => {
      try { retireExtensionContext(chrome.runtime.lastError); } catch (error) { retireExtensionContext(error); }
    });
  } catch (error) { retireExtensionContext(error); }
}

// local storage is accessible to content scripts, unlike session storage by default.
if (chrome?.storage?.local) {
  try {
    chrome.storage.local.get(STORAGE_KEY, (result) => {
      try { if (chrome.runtime.lastError || !extensionContextAvailable() || panelStateChanged) return; }
      catch { return; }
      if (result?.[STORAGE_KEY] === true) openPanel();
    });
  } catch (error) { retireExtensionContext(error); }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (!extensionContextAvailable()) return;
    if (area !== 'local' || !(STORAGE_KEY in changes)) return;
    panelStateChanged = true;
    const shouldBeOpen = changes[STORAGE_KEY].newValue;
    if (shouldBeOpen && !panelVisible) openPanel();
    else if (!shouldBeOpen && panelVisible) hidePanel();
  });
}

// ─── Screenshot capture ───────────────────────────────────────────────────────

function ensurePanelExists() {
  if (!panelIframe) {
    panelIframe = createPanel();
    hidePanel();
    setPanelState(false);
  }
  if (!toggleTab) toggleTab = createToggleTab();
}

function hidePanelVisually() {
  panelSuppressed = true;
  if (panelIframe) {
    panelIframe.style.transition = 'none';
    panelIframe.style.display = 'none';
    panelIframe.style.transform = 'translateX(100%)';
    panelIframe.style.visibility = 'hidden';
  }
  applyBodyMargin(false);
  if (!toggleTab) toggleTab = createToggleTab();
  toggleTab.style.display = 'flex';
  toggleTab.style.transform = 'translate(0, -50%)';
  toggleTab.innerHTML = '&#8249;';
  toggleTab.style.background = '#3d3540';
}

function hideUiForCapture() {
  const wasVisible = panelVisible;
  hidePanelVisually();
  toggleTab.style.display = 'none';
  return wasVisible;
}

function restorePanelIfWasVisible(wasVisible) {
  if (!wasVisible || !panelIframe) return;
  showPanel();
}

function restoreUiAfterCancel(wasVisible) {
  if (wasVisible) {
    showPanel();
  } else {
    hidePanelVisually();
  }
}

async function captureTabImage() {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      callback(value);
    };
    const timeoutId = setTimeout(() => {
      finish(reject, new Error('Ekran görüntüsü alınamadı: yanıt bekleme süresi doldu.'));
    }, CAPTURE_TIMEOUT_MS);

    try {
      if (!extensionContextAvailable()) throw new Error('Uzantı yeniden yüklendi. Test sayfasını yenileyin.');
      chrome.runtime.sendMessage({ type: 'CAPTURE_SCREENSHOT' }, (response) => {
        try {
          const error = chrome.runtime.lastError;
          if (error) { retireExtensionContext(error); finish(reject, new Error(error.message)); }
          else if (!response?.success) finish(reject, new Error(response?.error || 'Ekran görüntüsü alınamadı.'));
          else finish(resolve, response);
        } catch (error) { retireExtensionContext(error); finish(reject, error); }
      });
    } catch (error) { retireExtensionContext(error); finish(reject, error); }
  });
}

async function cropImage(dataUrl, rect) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scaleX = img.naturalWidth / window.innerWidth;
      const scaleY = img.naturalHeight / window.innerHeight;
      const sx = Math.round(rect.x * scaleX);
      const sy = Math.round(rect.y * scaleY);
      const sw = Math.max(1, Math.round(rect.width * scaleX));
      const sh = Math.max(1, Math.round(rect.height * scaleY));

      const canvas = document.createElement('canvas');
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = () => reject(new Error('Görüntü kırpılamadı'));
    img.src = dataUrl;
  });
}

function deliverCaptureResult(dataUrl, panelWasVisible, captureTarget) {
  if (!extensionContextAvailable()) return;
  ensurePanelExists();
  if (panelWasVisible) {
    panelIframe.contentWindow.postMessage({ type: 'SCREENSHOT_DONE', dataUrl, captureTarget }, '*');
  } else {
    showCaptureOverlay(dataUrl, { captureTarget });
  }
}

function deliverCaptureError(error, panelWasVisible) {
  if (!extensionContextAvailable()) return;
  ensurePanelExists();
  if (panelWasVisible) {
    panelIframe.contentWindow.postMessage(
      { type: 'SCREENSHOT_ERROR', error: error || 'Bilinmeyen hata' },
      '*'
    );
  }
}

async function captureScreenshot(captureTarget) {
  const wasVisible = hideUiForCapture();

  try {
    await new Promise(resolve => setTimeout(resolve, 150));
    const response = await captureTabImage();
    deliverCaptureResult(response.dataUrl, wasVisible, captureTarget);
  } catch (error) {
    deliverCaptureError(error.message, wasVisible);
  } finally {
    restoreUiAfterCancel(wasVisible);
  }
}

function runCapture(task) {
  if (!extensionContextAvailable()) return Promise.resolve();
  if (activeCapture) return activeCapture;
  activeCapture = Promise.resolve()
    .then(async () => { ensurePanelExists(); return task(await requestCaptureContext({ requireStep: task === startVideoRegion })); })
    .catch((error) => {
      if (!extensionContextAvailable()) return;
      console.error('[QA capture]', error);
      if (!panelVisible) { openPanel(); setPanelState(true); }
      deliverCaptureError(error.message, true);
    })
    .finally(() => { activeCapture = null; });
  return activeCapture;
}

function requestCaptureContext({ requireStep = false } = {}) {
  return new Promise((resolve, reject) => {
    const requestId = typeof crypto.randomUUID === 'function' ? crypto.randomUUID()
      : Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    let timer = null, attempts = 0, finished = false;
    const finish = message => {
      if (finished) return;
      finished = true; clearTimeout(timer); pendingCaptureContext = null;
      if (message.error) reject(new Error(message.error)); else resolve(message.target);
    };
    pendingCaptureContext = { requestId, finish };
    const attempt = () => {
      if (!extensionContextAvailable()) { finish({ error: 'Uzantı yeniden yüklendi. Test sekmesini yenileyin.' }); return; }
      if (attempts++ >= 25) { finish({ error: 'Panel henüz hazır değil. Paneli açıp bir adım seçerek tekrar deneyin.' }); return; }
      timer = setTimeout(attempt, 100);
      try { panelIframe.contentWindow.postMessage({ type: 'CAPTURE_CONTEXT_REQUEST', requestId, requireStep }, '*'); }
      catch (error) { retireExtensionContext(error); finish({ error: 'Yakalama hedefi alınamadı. Test sekmesini yenileyin.' }); }
    };
    attempt();
  });
}

const REGION_OVERLAY_ID = '__qa_region_overlay__';

function showRegionSelector() {
  return new Promise((resolve) => {
    if (document.getElementById(REGION_OVERLAY_ID)) {
      resolve(null);
      return;
    }

    const overlay = document.createElement('div');
    overlay.id = REGION_OVERLAY_ID;
    Object.assign(overlay.style, {
      position: 'fixed', inset: '0', zIndex: '2147483644',
      cursor: 'crosshair', background: 'transparent',
      userSelect: 'none',
    });

    const selection = document.createElement('div');
    Object.assign(selection.style, {
      position: 'fixed', display: 'none', pointerEvents: 'none',
      border: '2px solid #D07E47',
      background: 'rgba(208,126,71,0.15)',
      boxShadow: '0 0 0 9999px rgba(42,37,32,0.35)',
      borderRadius: '2px',
    });

    const hint = document.createElement('div');
    hint.textContent = 'Fare ile alan seçin · Esc ile iptal';
    Object.assign(hint.style, {
      position: 'fixed', bottom: '24px', left: '50%', transform: 'translateX(-50%)',
      background: '#2a2520', color: '#ebe8ec', fontSize: '12px', fontWeight: '600',
      padding: '8px 16px', borderRadius: '20px',
      boxShadow: '0 4px 16px rgba(0,0,0,0.3)', pointerEvents: 'none',
      fontFamily: "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif",
    });

    let startX = 0, startY = 0, dragging = false;

    function updateBox(cx, cy) {
      const x = Math.min(startX, cx);
      const y = Math.min(startY, cy);
      const w = Math.abs(cx - startX);
      const h = Math.abs(cy - startY);
      selection.style.left = `${x}px`;
      selection.style.top = `${y}px`;
      selection.style.width = `${w}px`;
      selection.style.height = `${h}px`;
      selection.style.display = w > 0 && h > 0 ? 'block' : 'none';
    }

    function cleanup() {
      overlay.remove();
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.removeEventListener('keydown', onKey, true);
    }

    function onMove(e) {
      if (!dragging) return;
      updateBox(e.clientX, e.clientY);
    }

    function onUp(e) {
      if (!dragging) return;
      dragging = false;
      const x = Math.min(startX, e.clientX);
      const y = Math.min(startY, e.clientY);
      const w = Math.abs(e.clientX - startX);
      const h = Math.abs(e.clientY - startY);
      cleanup();
      if (w < 8 || h < 8) resolve(null);
      else resolve({ x, y, width: w, height: h });
    }

    function onKey(e) {
      if (e.key === 'Escape') {
        dragging = false;
        cleanup();
        resolve(null);
      }
    }

    overlay.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      updateBox(e.clientX, e.clientY);
    });

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    document.addEventListener('keydown', onKey, true);

    overlay.appendChild(selection);
    overlay.appendChild(hint);
    document.documentElement.appendChild(overlay);
  });
}

async function startRegionCapture(captureTarget) {
  if (document.getElementById(REGION_OVERLAY_ID)) return;

  ensurePanelExists();
  const wasVisible = hideUiForCapture();
  await new Promise(resolve => setTimeout(resolve, 50));

  const rect = await showRegionSelector();

  if (!rect) {
    restoreUiAfterCancel(wasVisible);
    return;
  }

  await new Promise(resolve => setTimeout(resolve, 150));

  let response;
  try {
    response = await captureTabImage();
  } catch (error) {
    restoreUiAfterCancel(wasVisible);
    if (wasVisible) {
      panelIframe.contentWindow.postMessage(
        { type: 'SCREENSHOT_ERROR', error: error.message },
        '*'
      );
    }
    return;
  }

  try {
    const cropped = await cropImage(response.dataUrl, rect);
    showCaptureOverlay(cropped, { restorePanelVisible: wasVisible, captureTarget });
  } catch (err) {
    // Kırpma başarısız olursa tam görüntüyle önizleme göster
    showCaptureOverlay(response.dataUrl, { restorePanelVisible: wasVisible, captureTarget });
  }
}

async function startVideoRegion(captureTarget) {
  const mode = await showVideoModeChooser();
  if (!mode) return;
  if (mode === 'screen') {
    videoUiWasVisible = hideUiForCapture();
    panelIframe?.contentWindow.postMessage({ type: 'VIDEO_REGION_SELECTED', mode: 'screen', captureTarget }, '*');
    return;
  }
  if (document.getElementById(REGION_OVERLAY_ID)) return;
  const rect = await showRegionSelector();
  if (!rect) return;
  panelIframe?.contentWindow.postMessage({ type: 'VIDEO_REGION_SELECTED', mode: 'region', rect,
    viewport: { width: window.innerWidth, height: window.innerHeight }, captureTarget }, '*');
}

function showVideoModeChooser() {
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    Object.assign(overlay.style, { position: 'fixed', inset: '0', zIndex: '2147483647', background: 'rgba(25,20,18,.48)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'system-ui, sans-serif' });
    const box = document.createElement('div');
    Object.assign(box.style, { background: '#fff', color: '#292421', borderRadius: '16px', padding: '24px', width: 'min(380px, calc(100vw - 48px))', boxShadow: '0 18px 60px rgba(0,0,0,.25)' });
    const title = document.createElement('div'); title.textContent = 'Video kayıt alanı';
    Object.assign(title.style, { fontSize: '18px', fontWeight: '700', marginBottom: '8px' });
    const hint = document.createElement('div'); hint.textContent = 'Tam ekran veya kayıt yapmak istediğin alanı seç.';
    Object.assign(hint.style, { fontSize: '13px', color: '#76685f', marginBottom: '18px' });
    box.appendChild(title); box.appendChild(hint);
    const finish = value => { overlay.remove(); document.removeEventListener('keydown', onKey, true); resolve(value); };
    const onKey = event => { if (event.key === 'Escape') { event.preventDefault(); finish(null); } };
    for (const [label, value] of [['Tam ekran', 'screen'], ['Alan seç', 'region'], ['İptal', null]]) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
      Object.assign(button.style, { border: '1px solid #e4d9d1', borderRadius: '9px', padding: '10px 14px', marginRight: '8px', cursor: 'pointer', fontWeight: '600', background: value === 'screen' ? '#d37d48' : '#f8f5f2', color: value === 'screen' ? '#fff' : '#55473d' });
      button.addEventListener('click', () => finish(value)); box.appendChild(button);
    }
    overlay.appendChild(box); overlay.addEventListener('click', event => { if (event.target === overlay) finish(null); });
    document.documentElement.appendChild(overlay); document.addEventListener('keydown', onKey, true);
  });
}

function restoreVideoUi() {
  if (videoUiWasVisible === null) return;
  const wasVisible = videoUiWasVisible; videoUiWasVisible = null;
  restoreUiAfterCancel(wasVisible);
}

// Panel kapalıyken çekilen görüntü → overlay modal göster
async function captureWithOverlay(captureTarget) {
  const wasVisible = hideUiForCapture();

  try {
    await new Promise(resolve => setTimeout(resolve, 150));
    const response = await captureTabImage();
    showCaptureOverlay(response.dataUrl, { restorePanelVisible: wasVisible, captureTarget });
  } catch (error) {
    restoreUiAfterCancel(wasVisible);
    deliverCaptureError(error.message, wasVisible);
  }
}

function showCaptureOverlay(dataUrl, options = {}) {
  const { restorePanelVisible = false, captureTarget } = options;
  const OVERLAY_ID = '__qa_capture_overlay__';

  // Mevcut önizleme varsa kaldır
  document.getElementById(OVERLAY_ID)?.remove();

  // Panel gizle, açma butonu (‹) görünür kalsın
  hidePanelVisually();

  const S = (obj) => Object.entries(obj).map(([k,v]) => `${k.replace(/([A-Z])/g,'-$1').toLowerCase()}:${v}`).join(';');

  const overlay = document.createElement('div');
  overlay.id = OVERLAY_ID;
  overlay.tabIndex = -1;
  Object.assign(overlay.style, {
    position: 'fixed', inset: '0',
    background: 'rgba(42,37,32,0.78)',
    zIndex: '2147483647',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    fontFamily: "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif",
  });

  overlay.innerHTML = `
    <style>
      @keyframes qaFadeIn { from{opacity:0;transform:scale(.97)} to{opacity:1;transform:scale(1)} }
      #__qa_overlay_card__ { animation:qaFadeIn .2s ease; }
      #__qa_capture_overlay__ .qa-preview-header { display:flex;align-items:center;justify-content:space-between;gap:16px;padding:15px 18px;background:#2a2520;color:#ebe8ec; }
      #__qa_capture_overlay__ .qa-preview-title { display:flex;align-items:center;gap:10px;font-size:14px;font-weight:700; }
      #__qa_capture_overlay__ .qa-preview-title svg { color:#e29662; }
      #__qa_capture_overlay__ .qa-close { display:grid;place-items:center;width:30px;height:30px;padding:0;border:0;border-radius:8px;background:transparent;color:#c6bbb4;font-size:21px;cursor:pointer; }
      #__qa_capture_overlay__ .qa-close:hover { background:rgba(255,255,255,.09);color:#fff; }
      #__qa_capture_overlay__ .qa-toolbar { display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:12px 16px;background:#fff;border-bottom:1px solid #e8e3df; }
      #__qa_capture_overlay__ .qa-tools { display:flex;gap:3px;padding:3px;border:1px solid #e8e3df;border-radius:10px;background:#f5f3f1; }
      #__qa_capture_overlay__ .qa-tool, #__qa_capture_overlay__ .qa-undo { display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;padding:6px 10px;border:1px solid transparent;border-radius:7px;background:transparent;color:#6b5d52;font:600 12px -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;cursor:pointer; }
      #__qa_capture_overlay__ .qa-tool[aria-pressed="true"] { background:#fff;color:#a54a1d;border-color:#ead8cb;box-shadow:0 1px 3px rgba(42,37,32,.08); }
      #__qa_capture_overlay__ .qa-tool:hover, #__qa_capture_overlay__ .qa-undo:not(:disabled):hover { color:#c66d34; }
      #__qa_capture_overlay__ .qa-color { display:inline-flex;align-items:center;gap:7px;padding:4px 8px;border:1px solid #e8e3df;border-radius:9px;color:#6b5d52;font-size:11px;font-weight:600; }
      #__qa_draw_color__ { width:24px;height:24px;padding:1px;border:0;border-radius:6px;background:transparent;cursor:pointer; }
      #__qa_capture_overlay__ .qa-undo { margin-left:auto;border-color:#e8e3df;background:#fff; }
      #__qa_capture_overlay__ .qa-undo:disabled { opacity:.42;cursor:default; }
      #__qa_capture_overlay__ .qa-stage { padding:14px;text-align:center;background:#f5f3f1;border-bottom:1px solid #e8e3df;line-height:0; }
      #__qa_capture_overlay__ .qa-stage-image { position:relative;display:inline-block;max-width:100%;line-height:0;overflow:hidden;border-radius:6px;box-shadow:0 2px 10px rgba(42,37,32,.12); }
      #__qa_capture_overlay__ .qa-description { padding:14px 16px;background:#fff; }
      #__qa_capture_overlay__ .qa-description label { display:block;margin-bottom:7px;color:#6b5d52;font-size:11px;font-weight:700; }
      #__qa_overlay_desc__ { display:block;width:100%;min-height:78px;resize:vertical;box-sizing:border-box;padding:10px 12px;border:1px solid #e8e3df;border-radius:9px;background:#faf9f8;color:#2a2520;font:13px/1.55 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;outline:none; }
      #__qa_overlay_desc__:focus { border-color:#D07E47;box-shadow:0 0 0 3px rgba(208,126,71,.15); }
      #__qa_capture_overlay__ .qa-actions { display:flex;justify-content:flex-end;gap:8px;padding:12px 16px;border-top:1px solid #e8e3df;background:#faf9f8; }
      #__qa_capture_overlay__ .qa-action { min-height:36px;padding:8px 15px;border:1px solid #e8e3df;border-radius:9px;background:#fff;color:#6b5d52;font:600 12px -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;cursor:pointer; }
      #__qa_capture_overlay__ .qa-action:hover { background:#f5f3f1; }
      #__qa_capture_overlay__ .qa-action-primary { border-color:#8f3d19;background:#a54a1d;color:#fff;box-shadow:0 3px 8px rgba(208,126,71,.22); }
      #__qa_capture_overlay__ .qa-action-primary:hover { background:#8f3d19; }
      #__qa_capture_overlay__ button:focus-visible, #__qa_draw_color__:focus-visible { outline:2px solid #D07E47;outline-offset:2px; }
      @media (prefers-reduced-motion:reduce) { #__qa_overlay_card__ { animation:none; } }
    </style>
    <div id="__qa_overlay_card__" style="${S({
      background: '#fff', borderRadius: '14px',
      width: 'min(1100px,96vw)', maxHeight: '94vh',
      overflowY: 'auto', display: 'flex', flexDirection: 'column',
      boxShadow: '0 24px 64px rgba(0,0,0,0.45)',
    })}">
      <div class="qa-preview-header">
        <span class="qa-preview-title"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="15" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="m3 17 5-4 4 3 3-3 6 5"/></svg>Önizleme — açıklama ekle</span>
        <button id="__qa_overlay_close__" class="qa-close" type="button" title="Kapat" aria-label="Kapat">×</button>
      </div>

      <div class="qa-toolbar">
        <div class="qa-tools" role="group" aria-label="İşaretleme aracı">
          <button type="button" class="qa-tool" id="__qa_draw_rect__" aria-pressed="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/></svg>Çerçeve</button>
          <button type="button" class="qa-tool" id="__qa_draw_brush__" aria-pressed="false"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14 5 5 5-8.5 8.5L5 19l.5-5.5L14 5ZM13 6l5 5M4 21h16"/></svg>Boya</button>
          <button type="button" class="qa-tool" id="__qa_draw_arrow__" aria-pressed="false"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20 20 4M9 4h11v11"/></svg>Ok</button>
          <button type="button" class="qa-tool" id="__qa_draw_redact__" aria-pressed="false" title="Hassas alanın üzerini kapat"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 12h10"/></svg>Gizle</button>
        </div>
        <label class="qa-color" for="__qa_draw_color__">Renk <input id="__qa_draw_color__" type="color" value="#e43d30" aria-label="İşaretleme rengi"></label>
        <button type="button" class="qa-undo" id="__qa_draw_undo__" disabled><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 5 10l4-4M5 10h9a5 5 0 0 1 0 10h-2"/></svg>Geri al</button>
      </div>
      <div class="qa-stage">
        <div class="qa-stage-image">
          <img id="__qa_draw_image__" src="${dataUrl}" style="display:block;max-width:100%;max-height:65vh;width:auto;height:auto" alt="İşaretlenecek ekran görüntüsü" />
          <canvas id="__qa_draw_canvas__" aria-label="Ekran görüntüsü işaretleme alanı" style="position:absolute;inset:0;width:100%;height:100%;cursor:crosshair;touch-action:none"></canvas>
        </div>
      </div>

      <div class="qa-description">
        <label for="__qa_overlay_desc__">Açıklama</label>
        <textarea id="__qa_overlay_desc__" placeholder="Bu adımda ne yaptınızı yazın…" rows="3"></textarea>
      </div>

      <div class="qa-actions">
        <button id="__qa_overlay_cancel__" class="qa-action" type="button">İptal</button>
        <button id="__qa_overlay_send__" class="qa-action qa-action-primary" type="button">Panele Ekle →</button>
      </div>
    </div>`;

  document.documentElement.appendChild(overlay);
  overlay.focus();

  const image = document.getElementById('__qa_draw_image__');
  const canvas = document.getElementById('__qa_draw_canvas__');
  const color = document.getElementById('__qa_draw_color__');
  const undo = document.getElementById('__qa_draw_undo__');
  const rectTool = document.getElementById('__qa_draw_rect__');
  const brushTool = document.getElementById('__qa_draw_brush__');
  const arrowTool = document.getElementById('__qa_draw_arrow__');
  const redactTool = document.getElementById('__qa_draw_redact__');
  const context = canvas.getContext?.('2d');
  const marks = [];
  let tool = 'rect', current = null, pointerId = null;
  function draw(ctx, mark) {
    ctx.save(); ctx.strokeStyle = mark.color; ctx.lineWidth = mark.width;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.globalAlpha = mark.tool === 'brush' ? 0.4 : 1;
    if (mark.tool === 'redact') {
      const [a, b] = mark.points;
      const x = Math.floor(Math.min(a.x, b.x)), y = Math.floor(Math.min(a.y, b.y));
      const width = Math.ceil(Math.max(a.x, b.x)) - x, height = Math.ceil(Math.max(a.y, b.y)) - y;
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.fillStyle = '#242424';
      if (width > 0 && height > 0) ctx.fillRect(x, y, width, height);
    } else if (mark.tool === 'rect') {
      const [a, b] = mark.points; ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
    } else if (mark.tool === 'arrow') {
      const [start, end] = mark.points;
      const dx = end.x - start.x, dy = end.y - start.y, length = Math.hypot(dx, dy);
      if (length > 0) {
        const angle = Math.atan2(dy, dx), head = Math.min(length * 0.5, Math.max(mark.width * 5, 12));
        ctx.beginPath(); ctx.moveTo(start.x, start.y); ctx.lineTo(end.x, end.y);
        ctx.moveTo(end.x - head * Math.cos(angle - Math.PI / 6), end.y - head * Math.sin(angle - Math.PI / 6));
        ctx.lineTo(end.x, end.y);
        ctx.lineTo(end.x - head * Math.cos(angle + Math.PI / 6), end.y - head * Math.sin(angle + Math.PI / 6));
        ctx.stroke();
      }
    } else {
      ctx.beginPath(); ctx.moveTo(mark.points[0].x, mark.points[0].y);
      mark.points.slice(1).forEach(p => ctx.lineTo(p.x, p.y));
      if (mark.points.length === 1) ctx.lineTo(mark.points[0].x + 0.01, mark.points[0].y);
      ctx.stroke();
    }
    ctx.restore();
  }
  function redraw() {
    if (!context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    marks.forEach(mark => draw(context, mark));
    if (current) draw(context, current);
    undo.disabled = !marks.length;
  }
  function initializeCanvas() {
    if (!context || !image.naturalWidth || !image.naturalHeight) return;
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight; redraw();
  }
  image.addEventListener('load', initializeCanvas);
  if (image.complete) initializeCanvas();
  function chooseTool(value) {
    tool = value;
    for (const [button, active] of [[rectTool, value === 'rect'], [brushTool, value === 'brush'], [arrowTool, value === 'arrow'], [redactTool, value === 'redact']]) {
      button.setAttribute('aria-pressed', String(active));
    }
  }
  rectTool.addEventListener('click', () => chooseTool('rect'));
  brushTool.addEventListener('click', () => chooseTool('brush'));
  arrowTool.addEventListener('click', () => chooseTool('arrow'));
  redactTool.addEventListener('click', () => chooseTool('redact'));
  undo.addEventListener('click', () => { marks.pop(); redraw(); });
  function point(event) {
    const box = canvas.getBoundingClientRect();
    return { x: Math.max(0, Math.min(canvas.width, (event.clientX - box.left) * canvas.width / box.width)),
      y: Math.max(0, Math.min(canvas.height, (event.clientY - box.top) * canvas.height / box.height)) };
  }
  canvas.addEventListener('pointerdown', event => {
    if (!context || !canvas.width || !canvas.height || event.button !== 0 || pointerId !== null) return;
    event.preventDefault(); pointerId = event.pointerId; canvas.setPointerCapture(pointerId);
    const p = point(event), width = Math.max(2, canvas.width / canvas.getBoundingClientRect().width * (tool === 'brush' ? 18 : 3));
    current = { tool, color: color.value, width, points: tool === 'brush' ? [p] : [p, p] }; redraw();
  });
  canvas.addEventListener('pointermove', event => {
    if (!current || event.pointerId !== pointerId) return;
    const p = point(event);
    if (current.tool !== 'brush') current.points[1] = p; else current.points.push(p);
    redraw();
  });
  function finishDrawing(event, cancel = false) {
    if (!current || event.pointerId !== pointerId) return;
    if (!cancel) {
      const p = point(event);
      if (current.tool !== 'brush') current.points[1] = p; else current.points.push(p);
      if (current.tool !== 'redact' || (Math.abs(current.points[1].x - current.points[0].x) >= 1 && Math.abs(current.points[1].y - current.points[0].y) >= 1)) marks.push(current);
    }
    current = null; pointerId = null; redraw();
  }
  canvas.addEventListener('pointerup', event => finishDrawing(event));
  canvas.addEventListener('pointercancel', event => finishDrawing(event, true));

  setTimeout(() => document.getElementById('__qa_overlay_desc__')?.focus(), 80);

  function closeOverlay(restorePanel = restorePanelVisible) {
    overlay.remove();
    if (restorePanel) {
      restorePanelIfWasVisible(true);
    } else {
      restoreUiAfterCancel(false);
    }
  }

  document.getElementById('__qa_overlay_close__').addEventListener('click', () => closeOverlay());
  document.getElementById('__qa_overlay_cancel__').addEventListener('click', () => closeOverlay());

  document.getElementById('__qa_overlay_send__').addEventListener('click', () => {
    const desc = document.getElementById('__qa_overlay_desc__')?.value || '';

    if (!panelIframe) {
      panelIframe = createPanel();
      hidePanel();
      setPanelState(false);
    }

    let result = dataUrl;
    if (marks.length && image.naturalWidth && image.naturalHeight) {
      const output = document.createElement('canvas'); output.width = image.naturalWidth; output.height = image.naturalHeight;
      const ctx = output.getContext('2d'); ctx.drawImage(image, 0, 0); marks.forEach(mark => draw(ctx, mark));
      result = output.toDataURL('image/png');
    }
    panelIframe.contentWindow.postMessage(
      { type: 'ADD_STEP_EXTERNAL', dataUrl: result, description: desc, captureTarget },
      '*'
    );
    closeOverlay(restorePanelVisible);
  });

  // Esc to close
  overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeOverlay(); });

  // Backdrop'u yalnızca basış da backdrop üzerinde başladıysa kapat.
  // Böylece textarea içinden metin seçip fareyi modal dışına taşımak
  // yanlışlıkla modalı kapatmaz.
  let backdropPressStarted = false;
  overlay.addEventListener('pointerdown', (e) => {
    backdropPressStarted = e.target === overlay;
  });
  overlay.addEventListener('pointercancel', () => {
    backdropPressStarted = false;
  });
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay && backdropPressStarted) closeOverlay();
    backdropPressStarted = false;
  });
}

// ─── Message listeners ────────────────────────────────────────────────────────

// Messages from background.js (extension icon click → toggle)
if (chrome?.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!extensionContextAvailable()) return;
    if (message.type === 'TOGGLE_PANEL') {
      togglePanel();
      sendResponse({ ok: true });
    }
    if (message.type === 'CAPTURE_SCREENSHOT') {
      runCapture(captureScreenshot);
      sendResponse({ ok: true });
    }
    if (message.type === 'CAPTURE_SHORTCUT') {
      runCapture(captureWithOverlay);
      sendResponse({ ok: true });
    }
    if (message.type === 'START_REGION_CAPTURE') {
      runCapture(startRegionCapture);
      sendResponse({ ok: true });
    }
    if (message.type === 'START_VIDEO_REGION') {
      runCapture(startVideoRegion);
      sendResponse({ ok: true });
    }
  });
}

// Messages from the panel iframe (panel.js → content_script)
window.addEventListener('message', (event) => {
  if (!extensionContextAvailable() || event.source !== panelIframe?.contentWindow) return;
  let extensionOrigin;
  try { extensionOrigin = chrome.runtime.getURL('').slice(0, -1); }
  catch (error) { retireExtensionContext(error); return; }
  if (event.origin !== extensionOrigin) return;

  if (event.data?.type === 'CAPTURE_CONTEXT_RESPONSE') {
    if (pendingCaptureContext && event.data.requestId === pendingCaptureContext.requestId) pendingCaptureContext.finish(event.data);
    return;
  }

  if (event.data?.type === 'CAPTURE_SCREENSHOT') {
    runCapture(captureScreenshot);
  }

  if (event.data?.type === 'CAPTURE_SHORTCUT') {
    runCapture(captureWithOverlay);
  }

  if (event.data?.type === 'START_REGION_CAPTURE') {
    runCapture(startRegionCapture);
  }
  if (event.data?.type === 'START_VIDEO_REGION') runCapture(startVideoRegion);
  if (event.data?.type === 'PHOTO_EDITOR_OPEN' && !photoEditorRestore) {
    photoEditorRestore = { width: panelIframe.style.width, toggleDisplay: toggleTab?.style.display };
    panelIframe.style.width = '100vw';
    if (toggleTab) toggleTab.style.display = 'none';
  }
  if (event.data?.type === 'PHOTO_EDITOR_CLOSE' && photoEditorRestore) {
    panelIframe.style.width = photoEditorRestore.width;
    if (toggleTab) toggleTab.style.display = photoEditorRestore.toggleDisplay;
    photoEditorRestore = null;
  }
  if (event.data?.type === 'VIDEO_UI_HIDE' && videoUiWasVisible === null) videoUiWasVisible = hideUiForCapture();
  if (event.data?.type === 'VIDEO_UI_RESTORE') restoreVideoUi();
});

// Global shortcuts
document.addEventListener('keydown', (e) => {
  if (!extensionContextAvailable()) return;
  const isMac = navigator.platform.toUpperCase().includes('MAC');
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (!mod || !e.shiftKey) return;

  const key = e.key.toLowerCase();

  if (key === '9' || e.code === 'Digit9') {
    e.preventDefault(); ensurePanelExists(); panelIframe?.contentWindow.postMessage({ type: 'VIDEO_SHORTCUT' }, '*'); return;
  }

  // Cmd+Shift+S — full page capture
  if (key === 's') {
    ensurePanelExists();
    e.preventDefault();
    runCapture(captureWithOverlay);
    return;
  }

  // Cmd+Shift+X — region capture
  if (key === 'x') {
    e.preventDefault();
    runCapture(startRegionCapture);
  }
}, true);

// ─── SPA / navigation resilience ─────────────────────────────────────────────

function repairPanel() {
  if (!extensionContextAvailable()) { _domObserver.disconnect(); return; }
  if (!panelIframe) return;

  // Re-attach iframe if SPA removed it from DOM
  if (!document.contains(panelIframe)) {
    document.documentElement.appendChild(panelIframe);
  }
  // Re-attach toggle tab if removed
  if (toggleTab && !document.contains(toggleTab)) {
    document.documentElement.appendChild(toggleTab);
  }
  // Margin yalnızca panel gerçekten görünürken uygulansın
  if (panelVisible && !panelSuppressed) {
    applyBodyMargin(true);
  } else if (panelSuppressed || !panelVisible) {
    applyBodyMargin(false);
  }
}

// Watch for our elements being removed by SPA framework DOM replacements
const _domObserver = new MutationObserver(repairPanel);
_domObserver.observe(document.documentElement, { childList: true, subtree: false });

// SPA history navigation (pushState / replaceState / back-forward)
function onSpaNavigate() {
  // Brief delay to let the SPA finish its DOM update before we repair
  setTimeout(repairPanel, 100);
}

window.addEventListener('popstate', onSpaNavigate);

// Intercept pushState / replaceState to catch programmatic SPA navigation
(function patchHistory() {
  const _push    = history.pushState.bind(history);
  const _replace = history.replaceState.bind(history);

  history.pushState = function (...args) {
    _push(...args);
    onSpaNavigate();
  };
  history.replaceState = function (...args) {
    _replace(...args);
    onSpaNavigate();
  };
})();
