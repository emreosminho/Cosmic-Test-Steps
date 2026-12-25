// background.js — Service Worker
// Handles panel toggling, reliable screenshot capture, and keyboard commands.

const CAPTURE_TIMEOUT_MS = 10000;
importScripts('jira.js', 'scenarios.js', 'shared-state.js', 'video-store.js', 'video-attachment.js', 'panel/docx-report.js', 'diagnostics.js');
const jiraSubmissions = new Set();
let sharedStateQueue = Promise.resolve();
const sharedRequests = new Map();
const recorderUrl = 'recorder/offscreen.html';
let recorderSetup = null;
let videoStarting = false;

async function hasRecorder() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [chrome.runtime.getURL(recorderUrl)] });
  return contexts.length > 0;
}
async function ensureRecorder() {
  if (await hasRecorder()) return;
  if (!recorderSetup) recorderSetup = chrome.offscreen.createDocument({ url: recorderUrl, reasons: ['USER_MEDIA', 'BLOBS'], justification: 'Seçili sekme alanının video kaydını sayfa gezinirken sürdürmek ve yerel olarak saklamak.' }).finally(() => { recorderSetup = null; });
  await recorderSetup;
}
async function recorderMessage(message) {
  return chrome.runtime.sendMessage({ ...message, destination: 'qa-offscreen-recorder' });
}
async function startAreaRecording(message, sender) {
  if (videoStarting) throw new Error('Bir video kaydı zaten başlatılıyor.');
  videoStarting = true;
  try {
    if (!sender.tab?.id) throw new Error('Kayıt yapılacak test sekmesi bulunamadı.');
    await ensureRecorder();
    const status = await recorderMessage({ type: 'OFFSCREEN_VIDEO_STATUS' });
    if (status?.active) throw new Error('Önce devam eden video kaydını durdurun.');
    let streamId, source = 'display';
    if (message.selection?.mode !== 'screen') {
      try {
        streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: sender.tab.id });
        source = 'tab';
      } catch { /* The recorder will ask the user to share the test tab. */ }
    }
    const result = await recorderMessage({ type: 'OFFSCREEN_VIDEO_START', streamId, source, selection: message.selection });
    if (!result?.success) throw new Error(result?.error || 'Video kaydı başlatılamadı.');
    return result;
  } finally { videoStarting = false; }
}

function updateSharedState(message) {
  if (!['qa_test_state', 'qa_scenario_workspaces'].includes(message.key)
    || !Array.isArray(message.edits) || typeof message.requestId !== 'string') throw new Error('Geçersiz kayıt isteği.');
  if (sharedRequests.has(message.requestId)) return sharedRequests.get(message.requestId);
  const update = sharedStateQueue.catch(() => {}).then(async () => {
    const stored = await chrome.storage.local.get([message.key, 'qa_saved_tests']);
    const registry = stored.qa_saved_tests;
    const activeId = registry?.activeId || '';
    const workspaceId = typeof message.workspaceId === 'string' ? message.workspaceId : activeId;
    if (workspaceId !== activeId) {
      const slot = registry?.slots?.find(item => item.id === workspaceId);
      if (!slot || !slot[message.key]) throw new Error('Düzenlenen test artık mevcut değil. Değişiklik başka bir teste uygulanmadı.');
      const archived = QASharedState.apply(slot[message.key], message.edits);
      archived._revision = (slot[message.key]._revision || 0) + 1;
      archived._testWorkspaceId = workspaceId;
      slot[message.key] = archived;
      if (message.key === 'qa_test_state') slot.title = archived.testTitle || 'QA Test Steps';
      await chrome.storage.local.set({ qa_saved_tests: registry });
      return stored[message.key] || {};
    }
    const current = stored[message.key] || {};
    const state = QASharedState.apply(current, message.edits);
    state._revision = (current._revision || 0) + 1;
    await chrome.storage.local.set({ [message.key]: state });
    return state;
  });
  sharedStateQueue = update;
  sharedRequests.set(message.requestId, update);
  update.catch(() => sharedRequests.delete(message.requestId));
  if (sharedRequests.size > 200) sharedRequests.delete(sharedRequests.keys().next().value);
  return update;
}

async function switchSavedTest({ action, targetId, expectedId, requestId }) {
  if (!['create', 'switch', 'delete'].includes(action) || typeof expectedId !== 'string' || typeof requestId !== 'string' || !requestId) throw new Error('Geçersiz test işlemi.');
  if (action === 'switch' && typeof targetId !== 'string') throw new Error('Test seçilemedi.');
  const key = `test-switch:${requestId}`;
  if (sharedRequests.has(key)) return sharedRequests.get(key);
  const operation = sharedStateQueue.catch(() => {}).then(async () => {
    if (chrome.runtime.getContexts && await hasRecorder()) {
      const status = await recorderMessage({ type: 'OFFSCREEN_VIDEO_STATUS' });
      if (status?.active) throw new Error('Test değiştirmeden önce video kaydını durdurun ve kaydedilmesini bekleyin.');
    }
    const stored = await chrome.storage.local.get(['qa_saved_tests', 'qa_test_state', 'qa_scenario_workspaces']);
    const test = stored.qa_test_state || {}, workspaces = stored.qa_scenario_workspaces || {};
    const registry = stored.qa_saved_tests || { activeId: '', slots: [{ id: '', title: test.testTitle || 'QA Test Steps' }] };
    if (registry.activeId !== expectedId) throw new Error('Açık test başka bir sekmede değişti. Listeyi yenileyip tekrar deneyin.');
    const active = registry.slots.find(slot => slot.id === registry.activeId);
    if (!active || !Array.isArray(registry.slots) || registry.slots.length > 2) throw new Error('Kayıtlı testler okunamadı. Mevcut test korundu.');
    let target;
    if (action === 'create') {
      if (registry.slots.length >= 2) throw new Error('En fazla iki test kaydedilebilir. Yeni test için bir testi silin.');
      target = { id: crypto.randomUUID(), title: 'Yeni test', qa_test_state: {}, qa_scenario_workspaces: {} };
      registry.slots.push(target);
    } else if (action === 'delete') {
      if (registry.slots.length < 2) throw new Error('Son test silinemez. İçeriğini temizlemek için Temizle düğmesini kullanın.');
      target = registry.slots.find(slot => slot.id !== registry.activeId);
      registry.slots = registry.slots.filter(slot => slot.id !== registry.activeId);
    } else {
      target = registry.slots.find(slot => slot.id === targetId);
      if (!target) throw new Error('Seçilen test artık mevcut değil.');
      if (target.id === registry.activeId) return { registry, testState: test, workspaces };
    }
    if (action !== 'delete') {
      active.title = test.testTitle || 'QA Test Steps';
      active.qa_test_state = structuredClone(test); active.qa_scenario_workspaces = structuredClone(workspaces);
    }
    const nextTest = structuredClone(target.qa_test_state || {}), nextWorkspaces = structuredClone(target.qa_scenario_workspaces || {});
    delete target.qa_test_state; delete target.qa_scenario_workspaces;
    if (action === 'create') nextTest.testTitle = 'Yeni test';
    nextTest._revision = (test._revision || 0) + 1; nextTest._testWorkspaceId = target.id;
    nextWorkspaces._revision = (workspaces._revision || 0) + 1; nextWorkspaces._testWorkspaceId = target.id;
    registry.activeId = target.id;
    await chrome.storage.local.set({ qa_saved_tests: registry, qa_test_state: nextTest, qa_scenario_workspaces: nextWorkspaces });
    if (action === 'delete') {
      const keep = new Set((nextTest.steps || []).flatMap(step => (step.videos || []).map(video => video.id)));
      const removed = new Set((test.steps || []).flatMap(step => (step.videos || []).map(video => video.id)).filter(id => !keep.has(id)));
      for (const id of removed) void QAVideoStore.remove(id).catch(() => {});
    }
    return { registry, testState: nextTest, workspaces: nextWorkspaces };
  });
  sharedStateQueue = operation; sharedRequests.set(key, operation);
  operation.catch(() => sharedRequests.delete(key));
  if (sharedRequests.size > 200) sharedRequests.delete(sharedRequests.keys().next().value);
  return operation;
}

function moveStepImage(message) {
  const { sourceId, targetId, imageId, dataUrl, issueUrl, requestId } = message;
  if (![sourceId, targetId, imageId, requestId].every(value => typeof value === 'string' && value.trim())
    || sourceId === targetId || typeof dataUrl !== 'string' || !dataUrl || typeof issueUrl !== 'string') throw new Error('Geçersiz fotoğraf taşıma isteği.');
  const requestKey = `move-image:${requestId}`;
  if (sharedRequests.has(requestKey)) return sharedRequests.get(requestKey);
  const update = sharedStateQueue.catch(() => {}).then(async () => {
    const stored = await chrome.storage.local.get('qa_test_state');
    const state = structuredClone(stored.qa_test_state || {});
    if (typeof message.workspaceId === 'string' && message.workspaceId !== (state._testWorkspaceId || '')) throw new Error('Açık test değişti. Fotoğraf taşınmadı.');
    const source = (state.steps || []).find(step => String(step.id) === sourceId);
    const target = (state.steps || []).find(step => String(step.id) === targetId);
    if (!source || !target || (source.scenarioId || '') !== (target.scenarioId || '')
      || (source.issueUrl && source.issueUrl !== issueUrl) || (target.issueUrl && target.issueUrl !== issueUrl)) throw new Error('Hedef adım artık aynı senaryoda değil. Fotoğraf taşınmadı.');
    const image = imageId === 'primary' ? { dataUrl: source.dataUrl }
      : (source.extraImages || []).find(item => String(item.id) === imageId);
    if (!image?.dataUrl || image.dataUrl !== dataUrl) throw new Error('Fotoğraf değişmiş veya silinmiş. Fotoğraf taşınmadı.');
    if (imageId === 'primary') source.dataUrl = '';
    else source.extraImages = source.extraImages.filter(item => String(item.id) !== imageId);
    if (!target.dataUrl) target.dataUrl = image.dataUrl;
    else {
      target.extraImages ||= [];
      const id = imageId !== 'primary' && !target.extraImages.some(item => String(item.id) === imageId) ? imageId : crypto.randomUUID();
      target.extraImages.push({ ...image, id });
    }
    state._revision = (state._revision || 0) + 1;
    await chrome.storage.local.set({ qa_test_state: state });
    return state;
  });
  sharedStateQueue = update; sharedRequests.set(requestKey, update);
  update.catch(() => sharedRequests.delete(requestKey));
  if (sharedRequests.size > 200) sharedRequests.delete(sharedRequests.keys().next().value);
  return update;
}

function addStepImages(message) {
  const { targetId, scenarioId, issueUrl, images, requestId, description = '', createStep = false } = message;
  if (typeof targetId !== 'string' || (!targetId.trim() && createStep !== true) || (targetId.trim() && createStep)
    || typeof scenarioId !== 'string' || typeof issueUrl !== 'string'
    || typeof requestId !== 'string' || !requestId.trim() || typeof description !== 'string' || !Array.isArray(images) || !images.length
    || images.some(image => typeof image !== 'string' || !/^data:image\/(?:png|jpeg);base64,[a-z0-9+/=]+$/i.test(image))) throw new Error('Geçersiz fotoğraf ekleme isteği.');
  const requestKey = `add-images:${requestId}`;
  if (sharedRequests.has(requestKey)) return sharedRequests.get(requestKey);
  const update = sharedStateQueue.catch(() => {}).then(async () => {
    const stored = await chrome.storage.local.get(['qa_test_state', 'qa_saved_tests']);
    const active = stored.qa_test_state || {}, registry = stored.qa_saved_tests;
    const archived = typeof message.workspaceId === 'string' && message.workspaceId !== (active._testWorkspaceId || '');
    const slot = archived && registry?.slots?.find(item => item.id === message.workspaceId);
    if (archived && !slot?.qa_test_state) throw new Error('Seçilen test artık mevcut değil. Fotoğraflar eklenmedi.');
    const state = structuredClone(archived ? slot.qa_test_state : active);
    let target = (state.steps || []).find(step => String(step.id) === targetId
      && (step.scenarioId || '') === scenarioId && (!step.issueUrl || step.issueUrl === issueUrl));
    if (!target && createStep) {
      target = { id: crypto.randomUUID(), scenarioId, issueUrl, dataUrl: '', description: '' };
      state.steps ||= []; state.steps.push(target); state.stepCounter = (state.stepCounter || 0) + 1;
    }
    if (!target) throw new Error('Seçilen adım artık mevcut değil. Fotoğraflar eklenmedi.');
    for (const dataUrl of images) {
      if (!target.dataUrl) target.dataUrl = dataUrl;
      else { target.extraImages ||= []; target.extraImages.push({ id: crypto.randomUUID(), dataUrl }); }
    }
    if (description.trim() && description.trim() !== (target.description || '').trim()) target.description = (target.description || '').trim() ? `${target.description}\n${description}` : description;
    target.timestamp = new Date().toISOString();
    state._revision = (state._revision || 0) + 1;
    if (archived) { slot.qa_test_state = state; await chrome.storage.local.set({ qa_saved_tests: registry }); return active; }
    await chrome.storage.local.set({ qa_test_state: state }); return state;
  });
  sharedStateQueue = update; sharedRequests.set(requestKey, update);
  update.catch(() => sharedRequests.delete(requestKey));
  if (sharedRequests.size > 200) sharedRequests.delete(sharedRequests.keys().next().value);
  return update;
}

function replaceStepImage(message) {
  const { stepId, imageId, originalDataUrl, dataUrl, scenarioId, issueUrl, workspaceId, requestId } = message;
  if (![stepId, imageId, originalDataUrl, dataUrl, requestId].every(value => typeof value === 'string' && value.trim())
    || typeof scenarioId !== 'string' || typeof issueUrl !== 'string' || typeof workspaceId !== 'string'
    || !/^data:image\/(?:png|jpeg);base64,[a-z0-9+/=]+$/i.test(dataUrl)) throw new Error('Geçersiz fotoğraf düzenleme isteği.');
  const requestKey = `edit-image:${requestId}`;
  if (sharedRequests.has(requestKey)) return sharedRequests.get(requestKey);
  const update = sharedStateQueue.catch(() => {}).then(async () => {
    const stored = await chrome.storage.local.get(['qa_test_state', 'qa_saved_tests']);
    const active = stored.qa_test_state || {}, registry = stored.qa_saved_tests;
    const archived = workspaceId !== (active._testWorkspaceId || '');
    const slot = archived && registry?.slots?.find(item => item.id === workspaceId);
    if (archived && !slot?.qa_test_state) throw new Error('Fotoğrafın bulunduğu test artık mevcut değil.');
    const state = structuredClone(archived ? slot.qa_test_state : active);
    const step = (state.steps || []).find(item => String(item.id) === stepId && (item.scenarioId || '') === scenarioId && (!item.issueUrl || item.issueUrl === issueUrl));
    if (!step) throw new Error('Fotoğrafın bulunduğu adım artık mevcut değil.');
    if (imageId === 'primary') {
      if (step.dataUrl !== originalDataUrl) throw new Error('Fotoğraf başka bir yerde değişmiş. Düzenlemek için tekrar açın.');
      step.dataUrl = dataUrl;
    } else {
      const image = (step.extraImages || []).find(item => String(item.id) === imageId);
      if (!image || image.dataUrl !== originalDataUrl) throw new Error('Fotoğraf başka bir yerde değişmiş veya silinmiş.');
      image.dataUrl = dataUrl;
    }
    state._revision = (state._revision || 0) + 1;
    if (archived) { slot.qa_test_state = state; await chrome.storage.local.set({ qa_saved_tests: registry }); return active; }
    await chrome.storage.local.set({ qa_test_state: state }); return state;
  });
  sharedStateQueue = update; sharedRequests.set(requestKey, update);
  update.catch(() => sharedRequests.delete(requestKey));
  if (sharedRequests.size > 200) sharedRequests.delete(sharedRequests.keys().next().value);
  return update;
}

function reorderStepImage(message) {
  const { stepId, imageId, dataUrl, targetImageId, targetDataUrl, position, issueUrl, requestId } = message;
  if (![stepId, imageId, dataUrl, targetImageId, targetDataUrl, requestId].every(value => typeof value === 'string' && value.trim())
    || imageId === targetImageId || !['before', 'after'].includes(position) || typeof issueUrl !== 'string') throw new Error('Geçersiz fotoğraf sıralama isteği.');
  const requestKey = `reorder-image:${requestId}`;
  if (sharedRequests.has(requestKey)) return sharedRequests.get(requestKey);
  const update = sharedStateQueue.catch(() => {}).then(async () => {
    const stored = await chrome.storage.local.get('qa_test_state');
    const state = structuredClone(stored.qa_test_state || {});
    if (typeof message.workspaceId === 'string' && message.workspaceId !== (state._testWorkspaceId || '')) throw new Error('Açık test değişti. Fotoğraflar sıralanmadı.');
    const step = (state.steps || []).find(item => String(item.id) === stepId && (!item.issueUrl || item.issueUrl === issueUrl));
    if (!step) throw new Error('Adım artık mevcut değil. Fotoğraflar sıralanmadı.');
    const images = QAJira.stepImages(step);
    const sourceIndex = images.findIndex(item => String(item.id) === imageId && item.dataUrl === dataUrl);
    const targetIndex = images.findIndex(item => String(item.id) === targetImageId && item.dataUrl === targetDataUrl);
    if (sourceIndex < 0 || targetIndex < 0) throw new Error('Fotoğraflar değişmiş veya silinmiş. Lütfen tekrar deneyin.');
    const [image] = images.splice(sourceIndex, 1);
    const index = images.findIndex(item => String(item.id) === targetImageId && item.dataUrl === targetDataUrl);
    images.splice(index + (position === 'after' ? 1 : 0), 0, image);
    step.dataUrl = images[0].dataUrl;
    step.extraImages = images.slice(1).map(item => item.id === 'primary' ? { ...item, id: crypto.randomUUID() } : item);
    state._revision = (state._revision || 0) + 1;
    await chrome.storage.local.set({ qa_test_state: state });
    return state;
  });
  sharedStateQueue = update; sharedRequests.set(requestKey, update);
  update.catch(() => sharedRequests.delete(requestKey));
  if (sharedRequests.size > 200) sharedRequests.delete(sharedRequests.keys().next().value);
  return update;
}

function attachStepVideo(message) {
  if (typeof message.video?.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(message.video.id)
    || !['string', 'number'].includes(typeof message.target?.stepId) || !String(message.target.stepId).trim()) throw new Error('Geçersiz video kaydı.');
  const update = sharedStateQueue.catch(() => {}).then(async () => {
    const stored = await chrome.storage.local.get('qa_test_state');
    const state = structuredClone(stored.qa_test_state || {});
    if (typeof message.target.workspaceId === 'string' && message.target.workspaceId !== (state._testWorkspaceId || '')) throw new Error('Açık test değişti. Videoyu indirin ve ilgili testi açın.');
    const step = (state.steps || []).find(s => String(s.id) === String(message.target.stepId) && (s.scenarioId || '') === message.target.scenarioId && (!s.issueUrl || s.issueUrl === message.target.issueUrl));
    if (!step) throw new Error('Seçili adım artık mevcut değil. Videoyu indirdikten sonra yeni bir kayıt başlatın.');
    step.videos ||= [];
    if (!step.videos.some(video => video.id === message.video.id)) step.videos.push(message.video);
    state._revision = (state._revision || 0) + 1;
    await chrome.storage.local.set({ qa_test_state: state });
    return state;
  });
  sharedStateQueue = update;
  return update;
}

function linkJiraWorkspace(message) {
  const targetUrl = QAJira.parseIssue(message.issueUrl).url;
  const fromUrl = message.sourceUrl ? QAJira.parseIssue(message.sourceUrl).url : '';
  const expectedUrl = message.currentIssueUrl ? QAJira.parseIssue(message.currentIssueUrl).url : '';
  if (typeof message.requestId !== 'string') throw new Error('Geçersiz bağlantı isteği.');
  const requestKey = `link:${message.requestId}`;
  if (sharedRequests.has(requestKey)) return sharedRequests.get(requestKey);
  const update = sharedStateQueue.catch(() => {}).then(async () => {
    const stored = await chrome.storage.local.get(['qa_test_state', 'qa_scenario_workspaces']);
    const test = structuredClone(stored.qa_test_state || {});
    const workspaces = structuredClone(stored.qa_scenario_workspaces || {});
    const currentUrl = test.jiraIssueUrl ? QAJira.parseIssue(test.jiraIssueUrl).url : '';
    if (currentUrl !== expectedUrl) throw new Error('Jira bağlantısı başka bir panelde değişti. Bağlantı ekranını yeniden açın; kayıtlarınız korundu.');
    const source = workspaces[fromUrl || '__local__'];
    const target = workspaces[targetUrl] ||= { scenarios: [], questions: [], activeId: '' };
    const sourceIds = new Set((source?.scenarios || []).map(s => s.id));
    if (source && source !== target) {
      const byId = new Map((target.scenarios || []).map(s => [s.id, s]));
      (source.scenarios || []).forEach(s => byId.set(s.id, s));
      target.scenarios = [...byId.values()];
      target.questions = [...new Set([...(target.questions || []), ...(source.questions || [])])];
      target.activeId = source.activeId || target.activeId || '';
      target.reportContext ||= {};
      Object.entries(source.reportContext || {}).forEach(([key, value]) => { if (value) target.reportContext[key] = value; });
      if (source.generalResult) target.generalResult = source.generalResult;
      // Retain the source workspace as a recovery copy. Images are kept by ID.
    }
    test.steps = (test.steps || []).map(step => {
      const belongs = step.issueUrl === fromUrl || (!step.issueUrl
        && (fromUrl === currentUrl || !fromUrl || sourceIds.has(step.scenarioId)));
      return belongs ? { ...step, issueUrl: targetUrl } : step;
    });
    test.jiraIssueUrl = targetUrl;
    test._revision = (test._revision || 0) + 1;
    workspaces._revision = (workspaces._revision || 0) + 1;
    // Both stores change together, after any queued edits or captures.
    await chrome.storage.local.set({ qa_scenario_workspaces: workspaces, qa_test_state: test });
    return { testState: test, workspaces };
  });
  sharedStateQueue = update;
  sharedRequests.set(requestKey, update);
  update.catch(() => sharedRequests.delete(requestKey));
  if (sharedRequests.size > 200) sharedRequests.delete(sharedRequests.keys().next().value);
  return update;
}

// Remove retired connection settings; test scenarios and screenshots are untouched.
void chrome.storage.local.remove(['qa_ai_model', 'qa_ai_job']).catch(() => {});
void chrome.storage.session.remove('qa_companion_pair').catch(() => {});

async function postJiraResults(payload) {
  const issue = QAJira.parseIssue(payload.issueUrl);
  if (jiraSubmissions.has(issue.url)) throw new Error('Bu işe gönderim zaten sürüyor.');
  jiraSubmissions.add(issue.url);
  try {
    const tabs = await chrome.tabs.query({ url: `${issue.origin}/*` });
    const tab = tabs.find(t => t.active) || tabs[0];
    if (!tab) throw new Error('Önce Jira bağlantısını bir sekmede açıp Jira hesabınıza giriş yapın.');
    const request = async (path, method, data) => {
      const [execution] = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, world: 'MAIN',
        func: QAJira.requestInTab, args: [issue.origin, path, method, data ?? null],
      });
      if (!execution?.result?.ok) throw new Error(execution?.result?.error || 'Jira sekmesine ulaşılamadı. Sekmeyi açık tutup tekrar deneyin.');
      return execution.result.data;
    };
    const progress = text => {
      try {
        chrome.runtime.sendMessage({ type: 'JIRA_SUBMISSION_PROGRESS', id: payload.id, text }, () => {
          void chrome.runtime.lastError;
        });
      } catch { /* the originating panel may have closed */ }
    };
    progress('Word raporu hazırlanıyor…');
    const report = await QADocxReport.create({ title: payload.title, issueSteps: payload.steps, scenarios: payload.scenarios || [], context: payload.reportContext || {}, issueUrl: issue.url });
    const document = await QAVideoAttachment.fromBlob(report, `${QAVideoAttachment.safeName(payload.title)} - ${payload.id}.docx`);
    progress('Videolar hazırlanıyor…');
    const video = await QAVideoAttachment.prepare(payload, QAVideoStore);
    return await QAJira.submit({ ...payload, attachments: [document, ...(video ? [video] : [])] }, request, progress);
  } catch (error) {
    throw new Error(`${error.message} Tekrar denemeden önce Jira yorumunu kontrol edin.`);
  } finally {
    jiraSubmissions.delete(issue.url);
  }
}

function isRestrictedUrl(url = '') {
  return !url || /^(chrome|edge|about|brave|opera):\/\//.test(url) || url.startsWith('chrome-extension://');
}

function captureVisibleTab(windowId) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      callback(value);
    };
    const timeoutId = setTimeout(() => finish(reject, new Error('Ekran görüntüsü zaman aşımına uğradı.')), CAPTURE_TIMEOUT_MS);

    chrome.tabs.captureVisibleTab(windowId, { format: 'png' }, (dataUrl) => {
      const error = chrome.runtime.lastError;
      if (error) finish(reject, new Error(error.message));
      else if (!dataUrl) finish(reject, new Error('Ekran görüntüsü verisi alınamadı.'));
      else finish(resolve, dataUrl);
    });
  });
}

function sendToTab(tabId, message) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      resolve({ response, error: chrome.runtime.lastError });
    });
  });
}

async function dispatchCaptureCommand(command) {
  if (command === 'record-region' && await hasRecorder()) {
    const status = await recorderMessage({ type: 'OFFSCREEN_VIDEO_STATUS' });
    if (status?.active) {
      if (status.phase === 'recording') await recorderMessage({ type: 'OFFSCREEN_VIDEO_STOP' });
      return;
    }
  }
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id || isRestrictedUrl(tab.url)) return;

  const message = command === 'record-region' ? { type: 'START_VIDEO_REGION' }
    : command === 'capture-region' ? { type: 'START_REGION_CAPTURE' } : { type: 'CAPTURE_SHORTCUT' };
  const firstAttempt = await sendToTab(tab.id, message);
  if (!firstAttempt.error) return;

  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content_script.js'] });
    await sendToTab(tab.id, message);
  } catch (error) {
    console.warn('[QA bg] capture command could not reach tab:', error.message);
  }
}

chrome.action.onClicked.addListener((tab) => {
  console.log('[QA bg] action clicked — tabId:', tab.id, '| url:', tab.url);

  if (!tab.id) return;

  if (isRestrictedUrl(tab.url)) {
    console.warn('[QA bg] Blocked: cannot run on this page type.');
    return;
  }

  function doToggle(tabId) {
    chrome.tabs.sendMessage(tabId, { type: 'TOGGLE_PANEL' }, () => {
      void chrome.runtime.lastError; // consume silently
    });
  }

  // Try sending directly first; if content script isn't there yet, inject it.
  chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_PANEL' }, () => {
    const err = chrome.runtime.lastError;
    if (!err) {
      console.log('[QA bg] TOGGLE_PANEL delivered OK');
      return;
    }

    console.log('[QA bg] sendMessage error:', err.message, '— injecting script…');

    chrome.scripting.executeScript(
      { target: { tabId: tab.id }, files: ['content_script.js'] },
      () => {
        if (chrome.runtime.lastError) {
          console.error('[QA bg] inject failed:', chrome.runtime.lastError.message);
          return;
        }
        console.log('[QA bg] inject OK — sending TOGGLE_PANEL');
        setTimeout(() => doToggle(tab.id), 150);
      }
    );
  });
});

chrome.commands.onCommand.addListener((command) => {
  void dispatchCaptureCommand(command);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'REPLACE_STEP_IMAGE') {
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('panel/panel.html')) {
      sendResponse({ success: false, error: 'Geçersiz düzenleme kaynağı.' }); return false;
    }
    try { replaceStepImage(message).then(state => sendResponse({ success: true, state })).catch(error => sendResponse({ success: false, error: error.message })); }
    catch (error) { sendResponse({ success: false, error: error.message }); }
    return true;
  }
  if (message.type === 'SWITCH_SAVED_TEST') {
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('panel/panel.html')) {
      sendResponse({ success: false, error: 'Geçersiz test kaynağı.' }); return false;
    }
    switchSavedTest(message).then(result => sendResponse({ success: true, ...result })).catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }
  if (message.type === 'REORDER_STEP_IMAGE') {
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('panel/panel.html')) {
      sendResponse({ success: false, error: 'Geçersiz sıralama kaynağı.' }); return false;
    }
    try { reorderStepImage(message).then(state => sendResponse({ success: true, state })).catch(error => sendResponse({ success: false, error: error.message })); }
    catch (error) { sendResponse({ success: false, error: error.message }); }
    return true;
  }
  if (message.type === 'ADD_STEP_IMAGES') {
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('panel/panel.html')) {
      sendResponse({ success: false, error: 'Geçersiz fotoğraf kaynağı.' }); return false;
    }
    try { addStepImages(message).then(state => sendResponse({ success: true, state })).catch(error => sendResponse({ success: false, error: error.message })); }
    catch (error) { sendResponse({ success: false, error: error.message }); }
    return true;
  }
  if (message.type === 'MOVE_STEP_IMAGE') {
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('panel/panel.html')) {
      sendResponse({ success: false, error: 'Geçersiz taşıma kaynağı.' }); return false;
    }
    try { moveStepImage(message).then(state => sendResponse({ success: true, state })).catch(error => sendResponse({ success: false, error: error.message })); }
    catch (error) { sendResponse({ success: false, error: error.message }); }
    return true;
  }
  if (['START_AREA_RECORDING', 'STOP_AREA_RECORDING', 'GET_AREA_RECORDING', 'ACK_VIDEO_FALLBACK'].includes(message.type)) {
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('panel/panel.html')) {
      sendResponse({ success: false, error: 'Geçersiz kayıt kaynağı.' }); return false;
    }
    const operation = message.type === 'START_AREA_RECORDING' ? startAreaRecording(message, sender)
      : hasRecorder().then(exists => exists ? recorderMessage({ type: message.type === 'STOP_AREA_RECORDING' ? 'OFFSCREEN_VIDEO_STOP' : message.type === 'ACK_VIDEO_FALLBACK' ? 'OFFSCREEN_VIDEO_ACK' : 'OFFSCREEN_VIDEO_STATUS' }) : { success: true, active: false });
    operation.then(result => sendResponse(result)).catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }
  if (message.type === 'ATTACH_STEP_VIDEO') {
    if (sender.id !== chrome.runtime.id || ![chrome.runtime.getURL('recorder/recorder.html'), chrome.runtime.getURL(recorderUrl)].includes(sender.url?.split('?')[0])) {
      sendResponse({ success: false, error: 'Geçersiz kayıt kaynağı.' }); return false;
    }
    try { attachStepVideo(message).then(() => sendResponse({ success: true })).catch(error => sendResponse({ success: false, error: error.message })); }
    catch (error) { sendResponse({ success: false, error: error.message }); }
    return true;
  }
  if (message.type === 'LINK_JIRA_WORKSPACE') {
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('panel/panel.html')) {
      sendResponse({ success: false, error: 'Geçersiz kayıt kaynağı.' }); return false;
    }
    try {
      linkJiraWorkspace(message).then(result => sendResponse({ success: true, ...result }))
        .catch(error => sendResponse({ success: false, error: error.message }));
    } catch (error) { sendResponse({ success: false, error: error.message }); }
    return true;
  }
  if (message.type === 'UPDATE_SHARED_STATE') {
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('panel/panel.html')) {
      sendResponse({ success: false, error: 'Geçersiz kayıt kaynağı.' }); return false;
    }
    try {
      updateSharedState(message).then(state => sendResponse({ success: true, state }))
        .catch(error => sendResponse({ success: false, error: error.message }));
    } catch (error) { sendResponse({ success: false, error: error.message }); }
    return true;
  }
  if (message.type === 'JIRA_SUBMIT') {
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('panel/panel.html')) {
      sendResponse({ success: false, error: 'Geçersiz gönderim kaynağı.' });
      return false;
    }
    postJiraResults(message.payload)
      .then(result => sendResponse({ success: true, ...result }))
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }
  if (message.type === 'CAPTURE_SCREENSHOT') {
    const tabId = sender.tab?.id;
    if (!tabId) {
      sendResponse({ success: false, error: 'No tab ID found' });
      return false;
    }

    captureVisibleTab(sender.tab.windowId)
      .then((dataUrl) => sendResponse({ success: true, dataUrl }))
      .catch((err) => sendResponse({ success: false, error: err.message }));

    // Return true to keep the message channel open for the async response
    return true;
  }
});
