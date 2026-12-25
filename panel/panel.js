// panel.js — runs inside the extension iframe
// Manages the step list, communicates with content_script, generates the HTML report

'use strict';

// ─── State ────────────────────────────────────────────────────────────────────

let steps = [];        // { id, dataUrl, description, timestamp }
let stepCounter = 0;
let capturing = false;
let captureTimer = null;
let captureIntent = null;
const captureContexts = new Map();
let evidencePlans = [];
let selectedStepId = '';
let testStateLoaded = false;
let currentTestId = '';

const DEFAULT_TEST_TITLE = 'QA Test Steps';
const STATE_KEY = 'qa_test_state';
let testTitle = DEFAULT_TEST_TITLE;
let jiraIssueUrl = '';
let jiraCommentUrl = '';
let jiraSending = false;
let jiraSnapshot = null;
let jiraSubmissionId = null;
let jiraActualInputs = [];
let videoActive = false, videoBusy = false, videoStateRevision = 0;
let savedTests = { activeId: '', slots: [{ id: '', title: DEFAULT_TEST_TITLE }] }, testSwitching = false, savedTestsChanged = false;

// ─── DOM refs ─────────────────────────────────────────────────────────────────

const btnCapture = document.getElementById('btn-capture');
const btnFinish  = document.getElementById('btn-finish');
const btnClear   = document.getElementById('btn-clear');
const btnEditTitle = document.getElementById('btn-edit-title');
const titleTextEl  = document.getElementById('test-title-text');
const statusText = document.getElementById('status-text');
const stepsWrapper = document.getElementById('steps-wrapper');
const emptyState = document.getElementById('empty-state');
const badge = document.getElementById('step-count-badge');
const btnComment = document.getElementById('btn-comment');
const btnVideo = document.getElementById('btn-video');
const videoMode = document.getElementById('video-mode');
const jiraDialog = document.getElementById('jira-dialog');
const jiraUrlInput = document.getElementById('jira-url');
const jiraFeedback = document.getElementById('jira-feedback');
const jiraConfirm = document.getElementById('jira-confirm');
const jiraOpen = document.getElementById('jira-open');
const savedTestSelect = document.getElementById('saved-test-select');
const savedTestNew = document.getElementById('saved-test-new');
const savedTestDelete = document.getElementById('saved-test-delete');
if (/mac/i.test(navigator.platform || '')) {
  [['visible', 'S'], ['region', 'X'], ['video', '9']].forEach(([name, key]) => { document.getElementById(`shortcut-${name}`).textContent = `⌘⇧${key}`; });
}

function renderSavedTests() {
  const slots = Array.isArray(savedTests?.slots) ? savedTests.slots : [];
  savedTestSelect.replaceChildren();
  slots.forEach(slot => savedTestSelect.add(new Option(slot.id === savedTests.activeId ? testTitle : (slot.title || DEFAULT_TEST_TITLE), slot.id)));
  savedTestSelect.value = savedTests.activeId;
  document.getElementById('saved-test-count').textContent = `${slots.length}/2`;
  savedTestSelect.disabled = testSwitching || slots.length < 2;
  savedTestNew.disabled = testSwitching || slots.length >= 2;
  savedTestDelete.disabled = testSwitching || slots.length < 2;
}

async function changeSavedTest(action, targetId = '') {
  if (testSwitching) return;
  if (capturing || videoActive || videoBusy || jiraSending || globalThis.QAImageEditor?.isOpen?.() || jiraDialog.open || document.getElementById('scenario-import-dialog').open
    || globalThis.CosmicScenarios?.isImporting?.() || globalThis.CosmicScenarios?.isLoading?.()) {
    showToast('Test değiştirmeden önce devam eden işlemin bitmesini bekleyin.'); renderSavedTests(); return;
  }
  if (action === 'delete' && !confirm(`“${testTitle}” testi ve içindeki senaryolar, fotoğraflar ve videolar silinecek. Emin misiniz?`)) { renderSavedTests(); return; }
  const expectedId = currentTestId;
  testSwitching = true; renderSavedTests();
  try {
    await testStateStore.settled(); await globalThis.CosmicScenarios?.settled?.();
    if (savedTests.activeId !== expectedId) throw new Error('Açık test başka bir sekmede değişti. Tekrar deneyin.');
    const response = await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: 'SWITCH_SAVED_TEST', action, targetId, expectedId, requestId: crypto.randomUUID() }, result => {
        const error = chrome.runtime.lastError;
        if (error || !result?.success) reject(new Error(error?.message || result?.error || 'Test değiştirilemedi.'));
        else resolve(result);
      });
    });
    savedTests = response.registry;
    testStateStore.receive(response.testState);
    globalThis.CosmicScenarios?.acceptLinkedWorkspaces?.(response.workspaces);
    showToast(action === 'delete' ? 'Test silindi.' : action === 'create' ? 'Yeni test açıldı. Başlığını düzenleyebilirsin.' : 'Test açıldı.');
  } catch (error) { showToast(error.message || 'Test değiştirilemedi.'); }
  finally { testSwitching = false; renderSavedTests(); }
}

savedTestSelect.addEventListener('change', () => { void changeSavedTest('switch', savedTestSelect.value); });
savedTestNew.addEventListener('click', () => { void changeSavedTest('create'); });
savedTestDelete.addEventListener('click', () => { document.getElementById('toolbar-more').open = false; void changeSavedTest('delete'); });
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.qa_saved_tests?.newValue) { savedTestsChanged = true; savedTests = changes.qa_saved_tests.newValue; renderSavedTests(); }
});
void chrome.storage.local.get('qa_saved_tests').then(data => { if (!savedTestsChanged && data.qa_saved_tests) savedTests = data.qa_saved_tests; renderSavedTests(); }).catch(() => {});

chrome.runtime.onMessage?.addListener((message, sender) => {
  if (message.type === 'JIRA_SUBMISSION_PROGRESS' && jiraSending && message.id === jiraSubmissionId) {
    jiraFeedback.textContent = message.text;
    jiraFeedback.scrollIntoView({ block: 'nearest' });
  }
  if (message.type === 'VIDEO_RECORDING_UPDATE' && sender?.id === chrome.runtime.id && sender.url?.split('?')[0] === chrome.runtime.getURL('recorder/offscreen.html')) {
    videoStateRevision++;
    updateVideoControls(message.active, message.phase === 'saving' || message.phase === 'starting');
    if (message.message) showToast(message.message);
    if (message.videoId || message.blobUrl) void openVideoLightbox(message.videoId, message.blobUrl, true);
    if (message.phase === 'recording' && message.mode === 'screen') window.parent.postMessage({ type: 'VIDEO_UI_HIDE' }, '*');
    if (!message.active) window.parent.postMessage({ type: 'VIDEO_UI_RESTORE' }, '*');
  }
});

function updateVideoControls(active, busy = false) {
  videoActive = Boolean(active); videoBusy = Boolean(busy);
  btnVideo.disabled = videoBusy;
  videoMode.disabled = videoActive || videoBusy;
  btnVideo.textContent = videoBusy ? 'Hazırlanıyor…' : videoActive ? '■ Kaydı durdur' : '● Video kaydet';
  btnVideo.classList.toggle('is-recording', videoActive && !videoBusy);
}

function sendRecordingMessage(message) {
  return new Promise((resolve, reject) => {
    try { chrome.runtime.sendMessage(message, response => {
      try {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else if (!response?.success) reject(new Error(response?.error || 'Video işlemi tamamlanamadı.'));
        else resolve(response);
      } catch (error) { reject(error); }
    }); } catch (error) { reject(error); }
  });
}

function sendJiraMessage(payload) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Jira gönderimi henüz doğrulanamadı. Jira sekmesini kontrol edip tekrar deneyin; mevcut yorumlar korunur.')), 300000);
    try {
      chrome.runtime.sendMessage({ type: 'JIRA_SUBMIT', payload }, response => {
        clearTimeout(timer);
        try {
          const error = chrome.runtime.lastError;
          if (error) reject(new Error(`Gönderim bağlantısı kesildi: ${error.message}. Jira yorumunu kontrol edin; tekrar denemede mevcut kayıtlar kontrol edilir.`));
          else resolve(response);
        } catch { reject(new Error('Uzantı yeniden yüklendi. Jira yorumunu kontrol edip test sekmesini yenileyin.')); }
      });
    } catch { clearTimeout(timer); reject(new Error('Uzantı bağlantısı kesildi. Test sekmesini yenileyin.')); }
  });
}

async function linkCurrentJiraIssue(issueUrl, sourceUrl = jiraIssueUrl) {
  const currentIssueUrl = jiraIssueUrl;
  await testStateStore.settled();
  await globalThis.CosmicScenarios?.settled?.();
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Bağlantı kaydı doğrulanamadı. Kayıtlı testleri kontrol edip tekrar deneyin.')), 15000);
    try {
      chrome.runtime.sendMessage({ type: 'LINK_JIRA_WORKSPACE', issueUrl, sourceUrl, currentIssueUrl, requestId: crypto.randomUUID() }, response => {
        clearTimeout(timer);
        try {
          if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
          else if (!response?.success) reject(new Error(response?.error || 'Bağlantı kaydedilemedi. Testleriniz korundu.'));
          else resolve(response);
        } catch (error) { reject(error); }
      });
    } catch (error) { clearTimeout(timer); reject(error); }
  });
  globalThis.CosmicScenarios?.acceptLinkedWorkspaces?.(result.workspaces);
  testStateStore.receive(result.testState);
  await globalThis.CosmicScenarios?.issueChanged(jiraIssueUrl, { migrateLocal: false });
}

btnComment.addEventListener('click', () => openJiraDialog());
document.getElementById('jira-close').addEventListener('click', closeJiraDialog);
document.getElementById('jira-cancel').addEventListener('click', closeJiraDialog);
jiraDialog.addEventListener('cancel', e => { if (jiraSending) e.preventDefault(); });
jiraUrlInput.addEventListener('input', updateJiraOpenLink);
document.getElementById('jira-form').addEventListener('submit', submitJiraDialog);

function updateJiraOpenLink() {
  jiraUrlInput.setCustomValidity('');
  try {
    jiraOpen.href = QAJira.parseIssue(jiraUrlInput.value.trim()).url;
    jiraOpen.hidden = false;
  } catch {
    jiraOpen.hidden = true;
    jiraOpen.removeAttribute('href');
  }
}

function openJiraDialog() {
  if (jiraSending) return;
  const storedScenarios = globalThis.CosmicScenarios?.snapshot() || [];
  const issueSteps = steps.filter(s => !s.issueUrl || s.issueUrl === jiraIssueUrl);
  const scenarios = storedScenarios.map(s => ({ ...s, actual: QAJira.actualResult(s, issueSteps), actualMode: 'manual' }));
  if (!QAJira.commentGroups(issueSteps, scenarios).length) return showToast('Bir senaryo, adım açıklaması veya ekran görüntüsü ekleyin.');
  jiraSnapshot = { title: testTitle, steps: structuredClone(issueSteps), scenarios,
    generalResult: { actual: QAJira.generalActualResult(issueSteps, scenarios, jiraIssueUrl, globalThis.CosmicScenarios?.generalResult?.() || {}), actualMode: 'manual' },
    reportContext: structuredClone(globalThis.CosmicScenarios?.reportContext?.() || {}), sourceUrl: jiraIssueUrl };
  jiraUrlInput.value = jiraCommentUrl || jiraIssueUrl;
  updateJiraOpenLink();
  jiraFeedback.textContent = '';
  document.getElementById('jira-dialog-title').textContent = 'Jira’ya yorum yaz';
  jiraConfirm.textContent = 'Jira’ya gönder';
  const preview = document.getElementById('jira-preview');
  preview.replaceChildren();
  jiraActualInputs = [];
  preview.hidden = false;
  {
    const summary = document.createElement('p');
    summary.textContent = QAJira.testSummary(scenarios).heading;
    summary.className = 'jira-summary-heading';
    preview.append(summary);
    const reportTitle = document.createElement('p');
    const reportTitleText = document.createElement('strong');
    reportTitleText.textContent = jiraSnapshot.title;
    reportTitle.append(reportTitleText);
    preview.append(reportTitle);
    const appendField = (parent, label, value) => {
      const item = document.createElement('p');
      const name = document.createElement('strong'); name.textContent = `${label}:`;
      const content = document.createElement('span'); content.textContent = ` ${value}`;
      item.append(name, content); parent.append(item); return item;
    };
    [['Ortam', jiraSnapshot.reportContext.environment], ['Tarayıcı / Sistem', jiraSnapshot.reportContext.browserSystem], ['Test Verisi', jiraSnapshot.reportContext.testData]]
      .forEach(([label, value]) => appendField(preview, label, value || 'Belirtilmedi'));
    QAJira.commentGroups(jiraSnapshot.steps, scenarios).forEach(({ scenario: s }) => {
      const group = document.createElement('section');
      group.className = 'jira-scenario-group';
      const heading = document.createElement('h3');
      if (s) {
        const status = document.createElement('span');
        status.textContent = `[${QAJira.statusCodes[s.status] || QAJira.statusCodes.pending}]`;
        status.className = s.status === 'passed' ? 'jira-status-passed' : s.status === 'failed' ? 'jira-status-failed' : '';
        const title = document.createElement('span'); title.textContent = ` ${s.title}`;
        heading.append(status, title);
      } else heading.textContent = 'Genel test adımları';
      group.append(heading);
      const resultTarget = s || jiraSnapshot.generalResult;
      const fields = s ? QAJira.summaryFields(s) : [['Gerçekleşen Sonuç', resultTarget.actual || 'Girilmedi']];
      fields.forEach(([label, value]) => {
        if (label !== 'Gerçekleşen Sonuç') { appendField(group, label, value); return; }
        const field = document.createElement('label'); field.className = 'jira-actual-field';
        const name = document.createElement('strong'); name.textContent = `${label}:`;
        const input = document.createElement('textarea'); input.className = 'jira-actual-editor'; input.rows = 4;
        input.value = resultTarget.actual; input.placeholder = value;
        input.setAttribute('aria-label', `${s ? s.title : 'Genel test adımları'} — Gerçekleşen Sonuç`);
        input.addEventListener('input', () => {
          if (jiraSending) return;
          resultTarget.actual = input.value;
          if (s) globalThis.CosmicScenarios?.setActual?.(s.id, input.value, jiraSnapshot.sourceUrl);
          else globalThis.CosmicScenarios?.setGeneralActual?.(input.value, jiraSnapshot.sourceUrl);
        });
        jiraActualInputs.push(input); field.append(name, input); group.append(field);
        if (!s) {
          const useSteps = document.createElement('button'); useSteps.type = 'button'; useSteps.className = 'btn scenario-evidence';
          useSteps.textContent = 'Adım açıklamalarını kullan';
          useSteps.addEventListener('click', () => {
            if (jiraSending) return;
            input.value = QAJira.generalActualResult(jiraSnapshot.steps, scenarios, jiraSnapshot.sourceUrl);
            resultTarget.actual = input.value;
            globalThis.CosmicScenarios?.setGeneralActual?.(input.value, jiraSnapshot.sourceUrl, 'steps');
          });
          group.append(useSteps);
        }
      });
      if (s && typeof s.diagnosticsText === 'string' && s.diagnosticsText.trim()) {
        const field = document.createElement('label'); field.className = 'jira-actual-field';
        const name = document.createElement('strong'); name.textContent = 'Teknik kayıtlar:';
        const input = document.createElement('textarea'); input.className = 'jira-actual-editor'; input.rows = 4; input.value = s.diagnosticsText;
        input.setAttribute('aria-label', `${s.title} — Teknik kayıtlar`);
        input.addEventListener('input', () => { if (!jiraSending) { s.diagnosticsText = input.value; globalThis.CosmicScenarios?.setDiagnostics?.(s.id, input.value, jiraSnapshot.sourceUrl); } });
        jiraActualInputs.push(input); field.append(name, input); group.append(field);
      }
      const bug = s && QAJira.bugLink(s.bugRef, jiraIssueUrl);
      if (bug) {
        const row = appendField(group, 'İlgili Bug', bug.url ? '' : bug.text);
        if (bug.url) {
          const link = document.createElement('a'); link.href = bug.url; link.textContent = bug.text;
          link.target = '_blank'; link.rel = 'noopener noreferrer'; row.append(link);
        }
      }
      preview.append(group);
    });
    const videoCount = jiraSnapshot.steps.reduce((count, step) => count + (Array.isArray(step.videos) ? step.videos.length : 0), 0);
    appendField(preview, 'Kanıt', videoCount > 1 ? `Word raporu ve ${videoCount} video ZIP olarak gönderilecek` : videoCount === 1 ? 'Word raporu ve 1 video gönderilecek' : 'Word raporu gönderilecek');
  }
  jiraDialog.showModal();
}

function closeJiraDialog() {
  if (!jiraSending) jiraDialog.close();
}

function setImportedJiraUrl(url) {
  const issue = QAJira.parseIssue(url);
  jiraIssueUrl = issue.url;
  saveState(true);
}

function setCommentJiraUrl(url) {
  jiraCommentUrl = QAJira.parseIssue(url).url;
  saveState(true);
}

async function submitJiraDialog(event) {
  event.preventDefault();
  if (jiraSending) return;
  let issue;
  try { issue = QAJira.parseIssue(jiraUrlInput.value.trim()); }
  catch (error) { jiraFeedback.textContent = error.message; return; }
  setCommentJiraUrl(issue.url);

  jiraSending = true;
  jiraActualInputs.forEach(input => { input.disabled = true; });
  jiraUrlInput.disabled = true;
  jiraConfirm.disabled = true;
  btnComment.disabled = true;
  jiraConfirm.textContent = 'Gönderiliyor…';
  jiraFeedback.textContent = `${issue.key}: test özeti gönderiliyor. Jira sekmesini açık tutun.`;
  jiraFeedback.scrollIntoView({ block: 'nearest' });
  try {
    const snapshot = { issueUrl: issue.url, title: jiraSnapshot.title, steps: jiraSnapshot.steps, scenarios: jiraSnapshot.scenarios, reportContext: jiraSnapshot.reportContext, generalResult: jiraSnapshot.generalResult };
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(snapshot)));
    const fingerprint = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    // Stable ID survives panel reloads and lets the worker reconcile comment retries.
    const journalKey = `qa_jira_send_${fingerprint}`;
    const journal = await chrome.storage.local.get(journalKey);
    const id = journal[journalKey] || crypto.randomUUID();
    await chrome.storage.local.set({ [journalKey]: id });
    jiraSubmissionId = id;
    const result = await sendJiraMessage({ ...snapshot, id });
    if (!result?.success) throw new Error(result?.error || 'Jira yanıtı alınamadı. Tekrar denemeden önce Jira yorumunu kontrol edin.');
    jiraFeedback.textContent = result.alreadySent
      ? `${result.key}: bu sonuçlar zaten gönderilmiş. Yeni yorum oluşturulmadı.`
      : result.updated ? `${result.key}: mevcut yorum güncellendi; biçimlendirme doğrulandı.`
      : `${result.key}: test özeti gönderildi.`;
    if (result.commentCount > 1) jiraFeedback.append(document.createTextNode(` Uzun rapor ${result.commentCount} yorum olarak gönderildi.`));
    const link = document.createElement('a');
    const commentUrl = new URL(issue.url); commentUrl.searchParams.set('focusedCommentId', result.commentId); commentUrl.hash = `comment-${result.commentId}`;
    link.href = commentUrl.href; link.textContent = ' Jira yorumunu aç ↗'; link.target = '_blank'; link.rel = 'noopener noreferrer';
    jiraFeedback.append(link);
    jiraFeedback.scrollIntoView({ block: 'nearest' });
    showToast('Jira gönderimi tamamlandı.');
  } catch (error) {
    jiraFeedback.textContent = error.message;
    jiraFeedback.scrollIntoView({ block: 'nearest' });
  } finally {
    jiraSending = false;
    jiraActualInputs.forEach(input => { input.disabled = false; });
    jiraSubmissionId = null;
    jiraUrlInput.disabled = false;
    jiraConfirm.disabled = false;
    btnComment.disabled = false;
    jiraConfirm.textContent = 'Jira’ya gönder';
  }
}

// ─── Toolbar button handlers ──────────────────────────────────────────────────

btnCapture.addEventListener('click', requestCapture);
btnFinish.addEventListener('click', finishAndDownload);
btnClear.addEventListener('click', clearAllSteps);
document.addEventListener('click', event => {
  const menu = document.getElementById('toolbar-more');
  if (menu.open && !menu.contains(event.target)) menu.open = false;
  const help = document.querySelector('.evidence-help');
  if (help.open && !help.contains(event.target)) help.open = false;
});
document.getElementById('toolbar-more').addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus(); }
});
btnVideo.addEventListener('click', () => {
  if (videoBusy) return;
  if (videoActive) {
    updateVideoControls(true, true);
    void sendRecordingMessage({ type: 'STOP_AREA_RECORDING' }).then(result => updateVideoControls(result.active, result.phase === 'saving'))
      .catch(error => { updateVideoControls(true); showToast(error.message); });
    return;
  }
  if (!prepareCaptureIntent()) return;
  window.parent.postMessage({ type: 'START_VIDEO_REGION' }, '*');
});
btnEditTitle.addEventListener('click', startTitleEdit);
titleTextEl.addEventListener('dblclick', startTitleEdit);

// Keyboard shortcut: Cmd+Shift+S (Mac) / Ctrl+Shift+S (Win) — handled by content_script
// Fallback when the panel iframe itself has focus
document.addEventListener('keydown', (e) => {
  const isMac = navigator.platform.toUpperCase().includes('MAC');
  if ((isMac ? e.metaKey : e.ctrlKey) && e.shiftKey && (e.key === '9' || e.code === 'Digit9')) {
    e.preventDefault(); btnVideo.click(); return;
  }
  const triggered = isMac
    ? e.metaKey && e.shiftKey && (e.key === 's' || e.key === 'S')
    : e.ctrlKey && e.shiftKey && (e.key === 's' || e.key === 'S');

  if (triggered && !capturing) {
    e.preventDefault();
    if (!prepareCaptureIntent()) return;
    window.parent.postMessage({ type: 'CAPTURE_SHORTCUT' }, '*');
    return;
  }

  const regionTriggered = isMac
    ? e.metaKey && e.shiftKey && (e.key === 'x' || e.key === 'X')
    : e.ctrlKey && e.shiftKey && (e.key === 'x' || e.key === 'X');

  if (regionTriggered) {
    e.preventDefault();
    if (!prepareCaptureIntent()) return;
    window.parent.postMessage({ type: 'START_REGION_CAPTURE' }, '*');
  }
});

// ─── Capture ──────────────────────────────────────────────────────────────────

function requestCapture({ append = false } = {}) {
  if (capturing) return;
  if (!prepareCaptureIntent({ append })) return;

  capturing = true;
  btnCapture.disabled = true;
  btnCapture.innerHTML = '<span class="spinner"></span> Alınıyor…';
  window.parent.postMessage({ type: 'CAPTURE_SCREENSHOT' }, '*');

  clearTimeout(captureTimer);
  captureTimer = setTimeout(() => {
    if (!capturing) return;
    resetCaptureButton();
    capturing = false;
    showToast('Ekran görüntüsü alınamadı; tekrar deneyin.');
    captureIntent = null;
  }, 18000);
}

function captureTarget() {
  const visible = visibleEvidence();
  const scenarioId = globalThis.CosmicScenarios?.currentId() || '';
  const planned = evidencePlans.some(plan => plan.id === scenarioId);
  const selected = visible.find(step => String(step.id) === selectedStepId)
    || (planned ? visible.find(step => !QAJira.stepImages(step).length) || visible[0] : null);
  if (planned && !selected) throw new Error('Görüntü eklemek için önce Adımları getir ile bir kart ekleyin.');
  return { stepId: selected?.id || '', scenarioId: selected?.scenarioId || scenarioId, issueUrl: jiraIssueUrl, workspaceId: currentTestId };
}

function prepareCaptureIntent({ append = false } = {}) {
  try { captureIntent = { ...captureTarget(), ...(append ? { append: true } : {}) }; return true; }
  catch (error) { showToast(error.message); return false; }
}

// ─── Messages from content_script ────────────────────────────────────────────

window.addEventListener('message', (event) => {
  const { type, dataUrl, error } = event.data || {};

  if (type === 'VIDEO_SHORTCUT' && event.source === window.parent) { btnVideo.click(); return; }

  if (type === 'VIDEO_REGION_SELECTED') {
    if (event.source !== window.parent) return;
    const target = captureContexts.get(event.data.captureTarget?.captureToken);
    captureContexts.delete(event.data.captureTarget?.captureToken);
    if (!target?.stepId) { showToast('Önce video eklemek istediğin adımı seç.'); return; }
    const rect = event.data.rect, viewport = event.data.viewport, mode = event.data.mode === 'screen' ? 'screen' : 'region';
    if (mode === 'region' && (!rect || !viewport || ![rect.x, rect.y, rect.width, rect.height, viewport.width, viewport.height].every(Number.isFinite)
      || rect.width < 8 || rect.height < 8 || viewport.width <= 0 || viewport.height <= 0)) return;
    updateVideoControls(false, true);
    void sendRecordingMessage({ type: 'START_AREA_RECORDING', selection: { target, mode, ...(mode === 'region' ? { rect, viewport } : {}) } })
      .then(result => { updateVideoControls(result.active); showToast('Video kaydı başladı. Bitince kaydı durdur.'); })
      .catch(error => { updateVideoControls(false); window.parent.postMessage({ type: 'VIDEO_UI_RESTORE' }, '*'); showToast(error.message); });
    return;
  }

  if (type === 'CAPTURE_CONTEXT_REQUEST') {
    if (event.source !== window.parent || !testStateLoaded || globalThis.CosmicScenarios?.isLoading?.()) return;
    try {
      refreshEvidence();
      const token = event.data.requestId;
      if (typeof token !== 'string') return;
      if (!captureContexts.has(token)) captureContexts.set(token, captureIntent || captureTarget());
      if (event.data.requireStep && !captureContexts.get(token)?.stepId) {
        captureContexts.delete(token); captureIntent = null; throw new Error('Önce video eklemek istediğin adımı seç.');
      }
      captureIntent = null;
      if (captureContexts.size > 20) captureContexts.delete(captureContexts.keys().next().value);
      window.parent.postMessage({ type: 'CAPTURE_CONTEXT_RESPONSE', requestId: token, target: { captureToken: token,
        ...(event.data.requireStep ? { videoMode: videoMode.value === 'screen' ? 'screen' : 'region' } : {}) } }, '*');
    } catch (failure) {
      window.parent.postMessage({ type: 'CAPTURE_CONTEXT_RESPONSE', requestId: event.data.requestId, error: failure.message }, '*');
    }
    return;
  }

  if (type === 'TRIGGER_CAPTURE') {
    if (!capturing) requestCapture();
    return;
  }

  if (type === 'ADD_STEP_EXTERNAL') {
    addStep(event.data.dataUrl, { description: event.data.description || '', captureTarget: event.data.captureTarget });
    return;
  }

  if (type === 'SCREENSHOT_DONE') {
    addStep(dataUrl, { captureTarget: event.data.captureTarget });
    captureIntent = null;
    resetCaptureButton();
    capturing = false;
    clearTimeout(captureTimer);
  }

  if (type === 'SCREENSHOT_ERROR') {
    captureIntent = null;
    resetCaptureButton();
    capturing = false;
    clearTimeout(captureTimer);
    showToast(`Hata: ${error || 'Bilinmeyen hata'}`);
  }
});

function resetCaptureButton() {
  clearTimeout(captureTimer);
  btnCapture.innerHTML = `
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M23 19a2 2 0 01-2 2H3a2 2 0 01-2-2V8a2 2 0 012-2h4l2-3h6l2 3h4a2 2 0 012 2z"/>
      <circle cx="12" cy="13" r="4"/>
    </svg>
    Görüntü al`;
  btnCapture.disabled = false;
}

// ─── Persistence (survives URL / page changes) ────────────────────────────────

let testStateStore = null;

function stateSnapshot() {
  return {
    steps: steps.map(s => ({
      id: s.id, dataUrl: s.dataUrl, description: s.description || '',
      ...(Array.isArray(s.extraImages) ? { extraImages: structuredClone(s.extraImages) } : {}),
      ...(Array.isArray(s.videos) ? { videos: structuredClone(s.videos) } : {}),
      ...(typeof s.stepLabel === 'string' ? { stepLabel: s.stepLabel } : {}),
      ...(typeof s.actionText === 'string' ? { actionText: s.actionText } : {}),
      ...(typeof s.sourceStepKey === 'string' ? { sourceStepKey: s.sourceStepKey } : {}),
      scenarioId: s.scenarioId || '', issueUrl: s.issueUrl || '',
      timestamp: s.timestamp instanceof Date ? s.timestamp.toISOString() : s.timestamp,
    })),
    stepCounter, testTitle, jiraIssueUrl, jiraCommentUrl, evidencePlans, selectedStepId,
  };
}

function saveState(immediate = false) {
  testStateStore?.save(stateSnapshot(), immediate);
}

function applyTestState(data) {
  testStateLoaded = true;
  // An undo belongs to the test it came from.
  if (currentTestId !== (data._testWorkspaceId || '')) finalizeUndos();
  currentTestId = data._testWorkspaceId || '';
  evidencePlans = Array.isArray(data.evidencePlans) ? data.evidencePlans : [];
  selectedStepId = typeof data.selectedStepId === 'string' ? data.selectedStepId : '';
  const previousIssue = jiraIssueUrl;
  steps = (Array.isArray(data.steps) ? data.steps : []).map(s => ({
    ...s, description: s.description || '', scenarioId: s.scenarioId || '',
    issueUrl: s.issueUrl || '', timestamp: s.timestamp ? new Date(s.timestamp) : null,
  }));
  stepCounter = Number.isFinite(data.stepCounter) ? data.stepCounter : 0;
  testTitle = data.testTitle || DEFAULT_TEST_TITLE;
  try { jiraIssueUrl = data.jiraIssueUrl ? QAJira.parseIssue(data.jiraIssueUrl).url : ''; }
  catch { jiraIssueUrl = ''; }
  try { jiraCommentUrl = data.jiraCommentUrl ? QAJira.parseIssue(data.jiraCommentUrl).url : ''; }
  catch { jiraCommentUrl = ''; }
  titleTextEl.textContent = testTitle;
  renderSavedTests();
  refreshEvidence();
  if (previousIssue !== jiraIssueUrl) void globalThis.CosmicScenarios?.issueChanged(jiraIssueUrl, { migrateLocal: false });
  else globalThis.CosmicScenarios?.changed();
}

function visibleEvidence() {
  const activeId = globalThis.CosmicScenarios?.currentId() || '';
  const scenarioIds = new Set((globalThis.CosmicScenarios?.snapshot?.() || []).map(s => s.id));
  return steps.filter(step => {
    if (step.issueUrl && step.issueUrl !== jiraIssueUrl) return false;
    if (activeId) return step.scenarioId === activeId;
    // Deleted scenarios retain their evidence under general test steps.
    return !scenarioIds.has(step.scenarioId);
  });
}

function deleteScenarioEvidence(scenarioId) {
  finalizeUndos();
  const videoIds = steps.filter(step => step.scenarioId === scenarioId && (!step.issueUrl || step.issueUrl === jiraIssueUrl)).flatMap(step => (step.videos || []).map(video => video.id));
  const removed = new Set(steps.filter(step => step.scenarioId === scenarioId && (!step.issueUrl || step.issueUrl === jiraIssueUrl)).map(step => String(step.id)));
  steps = steps.filter(step => !removed.has(String(step.id)));
  evidencePlans = evidencePlans.filter(plan => plan.id !== scenarioId);
  if (removed.has(selectedStepId)) selectedStepId = '';
  saveState(true);
  void testStateStore.settled().then(() => Promise.all(videoIds.map(id => globalThis.QAVideoStore?.remove(id)))).catch(() => {});
  refreshEvidence();
}

function refreshEvidence({ addedId = null } = {}) {
  if (globalThis.CosmicScenarios?.workspaceMismatch?.()) return;
  const generated = ensureScenarioEvidence();
  const visible = visibleEvidence();
  const activeId = globalThis.CosmicScenarios?.currentId() || '';
  badge.textContent = String(visible.length);

  // Reconcile cards in place so synchronization does not interrupt text selection.
  const cards = new Map([...stepsWrapper.querySelectorAll('.step-card')].map(card => [card.dataset.stepId, card]));
  const ids = new Set(visible.map(s => String(s.id)));
  for (const [id, card] of cards) if (!ids.has(id)) card.remove();
  if (visible.length) emptyState.remove();
  visible.forEach((step, index) => {
    const key = String(step.id);
    let card = cards.get(key);
    if (!card) card = renderStepCard(step, index + 1, { silent: step.id !== addedId });
    const textarea = card.querySelector('textarea');
    if (textarea.value !== step.description && document.activeElement !== textarea) textarea.value = step.description;
    const img = card.querySelector('img');
    img.hidden = !step.dataUrl;
    if (step.dataUrl && img.getAttribute('src') !== step.dataUrl) img.src = step.dataUrl;
    const placeholder = card.querySelector('.step-photo-placeholder');
    if (placeholder) placeholder.hidden = Boolean(QAJira.stepImages(step).length);
    const videoList = card.querySelector('.step-videos');
    if (videoList) {
      const videos = Array.isArray(step.videos) ? step.videos : [];
      const ids = videos.map(video => video.id).join(',');
      if (videoList.dataset.ids !== ids) {
        videoList.dataset.ids = ids; videoList.replaceChildren();
        videos.forEach((video, i) => {
          const row = document.createElement('div'); row.className = 'step-video';
          const play = document.createElement('button'); play.type = 'button'; play.className = 'btn step-video-play'; play.textContent = `▶ Video ${i + 1} · İzle / indir`;
          play.addEventListener('click', () => { void openVideoLightbox(video.id); });
          const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'btn-delete'; remove.textContent = '×'; remove.title = 'Videoyu sil'; remove.setAttribute('aria-label', `Video ${i + 1} sil`);
          remove.addEventListener('click', () => {
            if (!confirm('Bu video silinsin mi?')) return;
            const current = steps.find(s => String(s.id) === String(step.id)); if (!current) return;
            current.videos = (current.videos || []).filter(item => item.id !== video.id); saveState(true); refreshEvidence();
            void testStateStore.settled().then(() => globalThis.QAVideoStore?.remove(video.id)).catch(() => {});
          });
          row.append(play, remove); videoList.append(row);
        });
      }
    }
    card.querySelector('.step-remove-primary').hidden = !step.dataUrl;
    const gallery = card.querySelector('.step-extra-images');
    const allPhotos = QAJira.stepImages(step);
    const primaryActions = card.querySelector('.step-primary-actions');
    const actionsKey = JSON.stringify([allPhotos.map(photo => String(photo.id)), visible.map(item => [String(item.id), item.scenarioId || '', item.stepLabel || ''])]);
    if (primaryActions && primaryActions._qaActionsKey !== actionsKey) {
      primaryActions._qaActionsKey = actionsKey; primaryActions.replaceChildren();
      if (step.dataUrl) primaryActions.append(createPhotoActions(step, 'primary', visible));
    }
    const photos = allPhotos.filter(image => image.id !== 'primary');
    const shown = gallery._qaImages || [];
    if (gallery._qaActionsKey !== actionsKey || shown.length !== photos.length || photos.some((photo, i) => photo.id !== shown[i]?.id || photo.dataUrl !== shown[i]?.dataUrl)) {
      gallery._qaImages = photos;
      gallery._qaActionsKey = actionsKey;
      gallery.replaceChildren();
      photos.forEach((photo, photoIndex) => {
        const wrap = document.createElement('div'); wrap.className = 'step-extra-photo';
        const image = document.createElement('img'); image.src = photo.dataUrl; image.alt = `${QAJira.stepLabel(step, index)} — Ek fotoğraf ${photoIndex + 1}`;
        setupPhotoEditorTrigger(image, step.id, photo.id);
        setupImageDrag(image, step.id, photo.id);
        setupImageReorderTarget(wrap, step.id, photo.id, image);
        const remove = document.createElement('button'); remove.className = 'step-remove-photo'; remove.type = 'button';
        remove.textContent = '×'; remove.title = 'Bu fotoğrafı sil'; remove.setAttribute('aria-label', `Ek fotoğraf ${photoIndex + 1} sil`);
        remove.addEventListener('click', () => removeStepImage(step.id, photo.id));
        wrap.append(image, remove, createPhotoActions(step, photo.id, visible)); gallery.append(wrap);
      });
    }
    const action = card.querySelector('.step-action-text');
    if (action) { action.textContent = step.actionText || ''; action.hidden = !step.actionText; }
    const atIndex = stepsWrapper.querySelectorAll('.step-card')[index];
    if (atIndex !== card) stepsWrapper.insertBefore(card, atIndex || null);
  });
  const emptyMessage = activeId ? 'Bu senaryoya henüz ekran görüntüsü eklenmedi.' : 'Henüz genel test görüntüsü yok.';
  const emptyText = emptyState.querySelector('p');
  if (emptyText) emptyText.textContent = emptyMessage;
  if (!visible.length && !emptyState.parentNode) stepsWrapper.appendChild(emptyState);
  updateStepNumbers();
  let target = '';
  try { target = String(captureTarget().stepId); } catch { /* all planned cards were removed */ }
  stepsWrapper.querySelectorAll('.step-card').forEach(card => {
    const selected = card.dataset.stepId === target;
    card.classList.toggle('is-selected', selected);
    const select = card.querySelector('.step-select-target');
    if (select) { select.textContent = selected ? '✓ Seçili adım' : 'Bu adıma görüntü ekle'; select.setAttribute('aria-pressed', String(selected)); }
  });
  const restore = document.getElementById('btn-restore-evidence');
  if (restore) restore.disabled = !activeId;
  setStatus(visible.length ? `${visible.length} adım · ${visible.reduce((count, step) => count + QAJira.stepImages(step).length, 0)} ekran görüntüsü.` : emptyMessage, Boolean(visible.length));
  if (generated) saveState(true);
}

function ensureScenarioEvidence(restore = false) {
  if (!testStateLoaded || (!restore && stepsWrapper.hidden)) return false;
  const id = globalThis.CosmicScenarios?.currentId() || '';
  const scenario = (globalThis.CosmicScenarios?.snapshot?.() || []).find(s => s.id === id);
  if (!scenario || (!restore && evidencePlans.some(plan => plan.id === id))) return false;
  const actions = QAScenarioData.actionSteps(scenario.actions);
  if (!actions.length) return false;
  const existing = steps.filter(step => step.scenarioId === id && (!step.issueUrl || step.issueUrl === jiraIssueUrl));
  const used = new Set();
  const ordered = actions.map(action => {
    const key = `${id}:${action.index}`;
    let step = existing.find(s => s.sourceStepKey === key);
    if (!step && !restore) step = existing.find((s, index) => !s.sourceStepKey && !used.has(s.id)
      && (s.stepLabel ? /^Adım\s+(\d+)(?:\s|$)/i.exec(s.stepLabel)?.[1] === String(action.number) : index + 1 === action.number));
    if (!step) step = { id: `qa-evidence-${id}-${action.index}`, dataUrl: '', description: '', timestamp: null, scenarioId: id, issueUrl: jiraIssueUrl, stepLabel: `Adım ${action.number}` };
    step.sourceStepKey = key; step.actionText = action.text;
    step.stepLabel ||= `Adım ${action.number}`;
    used.add(step.id); return step;
  });
  ordered.push(...existing.filter(step => !used.has(step.id)));
  const previousIds = new Set(existing.map(step => step.id));
  steps = [...steps.filter(step => !previousIds.has(step.id)), ...ordered];
  if (!evidencePlans.some(plan => plan.id === id)) evidencePlans.push({ id });
  return true;
}

document.getElementById('btn-restore-evidence').addEventListener('click', () => {
  if (ensureScenarioEvidence(true)) { refreshEvidence(); saveState(true); showToast('Senaryodaki adımlar getirildi.'); }
});

function selectEvidenceStep(id) {
  selectedStepId = String(id); refreshEvidence(); saveState(true);
}

function loadState() {
  testStateStore = QASharedState.connect(STATE_KEY,
    { steps: [], stepCounter: 0, testTitle: DEFAULT_TEST_TITLE, jiraIssueUrl: '', evidencePlans: [], selectedStepId: '' },
    applyTestState,
    error => showToast('Kayıt hatası: ' + error));
  void testStateStore.ready.catch(() => {});
}

// ─── Step management ──────────────────────────────────────────────────────────

function renderStepCard(step, displayNumber, { silent = false } = {}) {
  const card = document.createElement('div');
  card.className = 'step-card';
  card.dataset.stepId = step.id;

  card.innerHTML = `
    <div class="step-header" draggable="true">
      <span class="drag-handle" title="Sürükleyerek sırala">⠿</span>
      <input class="step-number" type="text" maxlength="200" draggable="false"
        aria-label="Adım adı" title="Adım adını düzenle (ör. Adım 4 — Giriş yap)" />
      <button class="step-add-photo" type="button" draggable="false" title="Bu adıma ek ekran görüntüsü al" aria-label="Bu adıma ek ekran görüntüsü al">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M14 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-8M18 2v6M15 5h6M3 16l5-5 5 5 3-3 5 5"/></svg>
      </button>
      <button class="btn-delete" type="button" title="Bu adımı sil" aria-label="Bu adımı sil" data-id="${step.id}">×</button>
    </div>
    <p class="step-action-text" hidden></p>
    <button class="btn step-select-target" type="button">Bu adıma görüntü ekle</button>
    <button class="btn step-import-photo" type="button">Bilgisayardan fotoğraf seç</button>
    <input class="step-file-picker" type="file" accept="image/*" multiple hidden aria-label="Adıma fotoğraf seç" />
    <div class="step-description">
      <textarea
        placeholder="Bu adımda ne yaptınızı yazın…"
        rows="3"
        data-id="${step.id}"
      >${escapeHtml(step.description || '')}</textarea>
    </div>
    <div class="step-img-wrap">
      <img alt="Adım ${displayNumber} ekran görüntüsü" hidden />
      <button class="step-remove-photo step-remove-primary" type="button" title="Bu fotoğrafı sil" aria-label="İlk fotoğrafı sil" hidden>×</button>
      <div class="step-primary-actions"></div>
      <div class="step-extra-images"></div>
      <button class="step-photo-placeholder" type="button">Bu adım için henüz ekran görüntüsü yok. Adımı seçip görüntü alın.</button>
    </div>
    <div class="step-videos"></div>
  `;

  card.querySelector('.btn-delete').addEventListener('click', () => deleteStep(step.id, card));
  card.querySelector('.step-add-photo').addEventListener('click', () => {
    if (capturing) return;
    selectEvidenceStep(step.id); requestCapture({ append: true });
  });
  card.querySelector('.step-remove-primary').addEventListener('click', () => removeStepImage(step.id, 'primary'));
  card.querySelector('.step-select-target').addEventListener('click', () => selectEvidenceStep(step.id));
  card.querySelector('.step-photo-placeholder').addEventListener('click', () => selectEvidenceStep(step.id));
  const filePicker = card.querySelector('.step-file-picker');
  card.querySelector('.step-import-photo').addEventListener('click', () => filePicker.click());
  filePicker.addEventListener('change', event => {
    const files = Array.from(event.target.files || []), current = steps.find(item => String(item.id) === String(step.id));
    if (files.length && current) void addLocalImages(files, { targetId: String(current.id), scenarioId: current.scenarioId || '', issueUrl: jiraIssueUrl, workspaceId: currentTestId });
    event.target.value = '';
  });

  const nameInput = card.querySelector('.step-number');
  nameInput.value = QAJira.stepLabel(step, displayNumber - 1);
  nameInput.placeholder = `Adım ${displayNumber}`;
  nameInput.addEventListener('input', () => {
    const found = steps.find(s => s.id === step.id);
    if (found) {
      found.stepLabel = nameInput.value;
      saveState();
    }
  });
  nameInput.addEventListener('change', () => saveState(true));
  nameInput.addEventListener('blur', updateStepNumbers);
  nameInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); nameInput.blur(); }
  });

  card.querySelector('textarea').addEventListener('input', (e) => {
    const found = steps.find(s => s.id === step.id);
    if (found) {
      found.description = e.target.value;
      saveState();
    }
  });

  setupPhotoEditorTrigger(card.querySelector('img'), step.id, 'primary');
  setupImageDrag(card.querySelector('img'), step.id, 'primary');
  setupImageReorderTarget(card.querySelector('.step-primary-actions'), step.id, 'primary', card.querySelector('img'));
  setupImageDrop(card);

  setupCardDrag(card);
  stepsWrapper.appendChild(card);

  if (!silent) {
    const flash = document.createElement('div');
    flash.className = 'capture-flash';
    document.body.appendChild(flash);
    setTimeout(() => flash.remove(), 400);
    card.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }

  return card;
}

function addStep(dataUrl, { description = '', captureTarget: target } = {}) {
  if (target?.captureToken) {
    const token = target.captureToken; target = captureContexts.get(token); captureContexts.delete(token);
    if (!target) { showToast('Yakalama hedefi yenilenmiş. Adımı seçip tekrar görüntü alın.'); return; }
  }
  if (!target) {
    try { target = captureTarget(); } catch (error) { showToast(error.message); return; }
  }
  if (typeof target.workspaceId === 'string' && target.workspaceId !== currentTestId) {
    void saveImagesToStep([dataUrl], { targetId: String(target.stepId || ''), createStep: !target.stepId, scenarioId: target.scenarioId || '', issueUrl: target.issueUrl || '', workspaceId: target.workspaceId }, description, true);
    return;
  }
  let step = target.stepId ? steps.find(s => String(s.id) === String(target.stepId)
    && s.scenarioId === target.scenarioId && (!s.issueUrl || s.issueUrl === target.issueUrl)) : null;
  if (target.stepId && !step) { showToast('Seçilen adım artık mevcut değil. Görüntü başka bir adıma eklenmedi.'); return; }
  const timestamp = new Date();
  if (step) {
    if (step.dataUrl) {
      step.extraImages ||= [];
      step.extraImages.push({ id: crypto.randomUUID(), dataUrl });
    } else step.dataUrl = dataUrl;
    step.timestamp = timestamp; step.issueUrl ||= target.issueUrl;
    if (description.trim() && description.trim() !== step.description.trim()) step.description = step.description.trim() ? `${step.description}\n${description}` : description;
  } else {
    stepCounter++;
    step = { id: crypto.randomUUID(), dataUrl, description, timestamp, scenarioId: target.scenarioId || '', issueUrl: target.issueUrl || '' };
    steps.push(step);
  }
  refreshEvidence({ addedId: step.id });
  showToast(target.stepId ? 'Görüntü seçili adıma eklendi.' : 'Ekran görüntüsü eklendi.');
  saveState(true);
  globalThis.CosmicScenarios?.changed();
}

function removeStepImage(stepId, imageId) {
  const step = steps.find(s => s.id === stepId);
  if (!step) return;
  const extras = step.extraImages || [];
  const index = extras.findIndex(image => image.id === imageId);
  const removed = imageId === 'primary' ? { dataUrl: step.dataUrl } : structuredClone(extras[index]);
  if (!removed?.dataUrl) return;
  if (imageId === 'primary') step.dataUrl = '';
  else step.extraImages = extras.filter(image => image.id !== imageId);
  refreshEvidence(); saveState(true); globalThis.CosmicScenarios?.changed();
  showUndoToast('Fotoğraf silindi.', () => {
    const current = steps.find(s => s.id === stepId);
    if (!current) { showToast('Önce silinen adımı geri alın.'); return false; }
    if (imageId === 'primary' && !current.dataUrl) current.dataUrl = removed.dataUrl;
    else {
      const images = [...(current.extraImages || [])];
      // The primary slot may have been filled again; keep both photos.
      const image = imageId === 'primary' ? { id: crypto.randomUUID(), dataUrl: removed.dataUrl } : removed;
      images.splice(imageId === 'primary' ? 0 : index, 0, image);
      current.extraImages = images;
    }
    refreshEvidence(); saveState(true); globalThis.CosmicScenarios?.changed();
  });
}

// ─── Drag & drop reorder ──────────────────────────────────────────────────────

let draggedCard = null;
let draggedImage = null;
let photoDropIndicator = null;

function setupPhotoEditorTrigger(image, stepId, imageId) {
  image.tabIndex = 0; image.setAttribute('role', 'button');
  image.addEventListener('click', () => openPhotoEditor(stepId, imageId));
  image.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openPhotoEditor(stepId, imageId); }
  });
}

function createPhotoActions(step, imageId, visible) {
  const details = document.createElement('details'); details.className = 'photo-actions';
  const summary = document.createElement('summary'); summary.textContent = 'Fotoğraf seçenekleri';
  const row = document.createElement('div'); row.className = 'photo-actions-row';
  const photos = QAJira.stepImages(step), index = photos.findIndex(photo => String(photo.id) === String(imageId));
  const sourceFor = () => {
    const current = steps.find(item => String(item.id) === String(step.id));
    const image = current && QAJira.stepImages(current).find(item => String(item.id) === String(imageId));
    return image ? { sourceId: String(current.id), imageId: String(imageId), dataUrl: image.dataUrl, issueUrl: jiraIssueUrl, workspaceId: currentTestId } : null;
  };
  const moveBy = delta => {
    const source = sourceFor(); if (!source) { showToast('Fotoğraf artık bulunamıyor.'); return; }
    const current = steps.find(item => String(item.id) === source.sourceId), images = QAJira.stepImages(current);
    const currentIndex = images.findIndex(item => String(item.id) === source.imageId), target = images[currentIndex + delta];
    if (target) void reorderEvidenceImage(source, String(target.id), target.dataUrl, delta < 0 ? 'before' : 'after');
  };
  const up = document.createElement('button'); up.type = 'button'; up.textContent = '↑ Yukarı taşı'; up.disabled = index <= 0;
  up.addEventListener('click', () => moveBy(-1));
  const down = document.createElement('button'); down.type = 'button'; down.textContent = '↓ Aşağı taşı'; down.disabled = index < 0 || index >= photos.length - 1;
  down.addEventListener('click', () => moveBy(1));
  row.append(up, down);
  const targets = visible.filter(item => String(item.id) !== String(step.id) && (item.scenarioId || '') === (step.scenarioId || ''));
  details.append(summary, row);
  if (targets.length) {
    const label = document.createElement('label'); label.textContent = 'Başka adıma taşı';
    const select = document.createElement('select'); select.setAttribute('aria-label', 'Fotoğrafın taşınacağı adım');
    targets.forEach(item => select.add(new Option(QAJira.stepLabel(item, visible.indexOf(item)), String(item.id))));
    select.value = String(targets[0].id); label.append(select);
    const move = document.createElement('button'); move.type = 'button'; move.textContent = 'Seçili adıma taşı';
    move.addEventListener('click', () => {
      const source = sourceFor();
      if (!source || !select.value) { showToast('Fotoğraf veya hedef adım bulunamadı.'); return; }
      void moveEvidenceImage(source, select.value);
    });
    const moveRow = document.createElement('div'); moveRow.className = 'photo-actions-row'; moveRow.append(move);
    details.append(label, moveRow);
  }
  return details;
}

function clearPhotoDropIndicator() {
  if (photoDropIndicator) photoDropIndicator.classList.remove('photo-drop-before', 'photo-drop-after');
  photoDropIndicator = null;
}

function imageDropPosition(stepId, imageId, image, clientY) {
  const box = image.getBoundingClientRect();
  let position = clientY < box.top + box.height / 2 ? 'before' : 'after';
  const step = steps.find(item => String(item.id) === String(stepId));
  const images = step ? QAJira.stepImages(step) : [];
  const sourceIndex = images.findIndex(item => String(item.id) === draggedImage?.imageId);
  const targetIndex = images.findIndex(item => String(item.id) === String(imageId));
  // Dropping an adjacent photo on its current side should still move it.
  if (sourceIndex === targetIndex + 1 && position === 'after') position = 'before';
  if (sourceIndex + 1 === targetIndex && position === 'before') position = 'after';
  return position;
}

function setupImageDrag(image, stepId, imageId) {
  image.draggable = true;
  image.title = 'Düzenlemek için tıkla, taşımak veya sıralamak için sürükle';
  image.addEventListener('dragstart', event => {
    const source = steps.find(step => String(step.id) === String(stepId));
    const photo = source && QAJira.stepImages(source).find(item => String(item.id) === String(imageId));
    if (!photo) { event.preventDefault(); return; }
    event.stopPropagation();
    draggedImage = { sourceId: String(stepId), imageId: String(imageId), dataUrl: photo.dataUrl, issueUrl: jiraIssueUrl, workspaceId: currentTestId };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-qa-step-image', 'image');
    image.classList.add('is-photo-dragging');
  });
  image.addEventListener('dragend', () => {
    image.classList.remove('is-photo-dragging'); draggedImage = null; clearPhotoDropIndicator();
    stepsWrapper.querySelectorAll('.step-card').forEach(card => card.classList.remove('photo-drop-target'));
  });
  setupImageReorderTarget(image, stepId, imageId, image);
}

function setupImageReorderTarget(element, stepId, imageId, image) {
  element.addEventListener('dragover', event => {
    if (!draggedImage || draggedImage.sourceId !== String(stepId) || draggedImage.imageId === String(imageId)) return;
    event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move';
    clearPhotoDropIndicator();
    photoDropIndicator = image;
    image.classList.add(imageDropPosition(stepId, imageId, image, event.clientY) === 'before' ? 'photo-drop-before' : 'photo-drop-after');
  });
  element.addEventListener('dragleave', () => { if (photoDropIndicator === image) clearPhotoDropIndicator(); });
  element.addEventListener('drop', event => {
    if (!draggedImage || draggedImage.sourceId !== String(stepId) || draggedImage.imageId === String(imageId)) return;
    event.preventDefault(); event.stopPropagation();
    const source = draggedImage, step = steps.find(item => String(item.id) === String(stepId));
    const target = step && QAJira.stepImages(step).find(item => String(item.id) === String(imageId));
    const position = imageDropPosition(stepId, imageId, image, event.clientY);
    draggedImage = null; clearPhotoDropIndicator();
    if (target) void reorderEvidenceImage(source, String(imageId), target.dataUrl, position);
  });
}

async function reorderEvidenceImage(image, targetImageId, targetDataUrl, position) {
  try {
    await testStateStore.settled();
    const response = await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: 'REORDER_STEP_IMAGE', stepId: image.sourceId, imageId: image.imageId, dataUrl: image.dataUrl,
        targetImageId, targetDataUrl, position, issueUrl: image.issueUrl, workspaceId: image.workspaceId, requestId: crypto.randomUUID() }, result => {
        const error = chrome.runtime.lastError;
        if (error || !result?.success) reject(new Error(error?.message || result?.error || 'Fotoğraflar sıralanamadı.'));
        else resolve(result);
      });
    });
    testStateStore.receive(response.state);
    showToast('Fotoğraf sırası güncellendi.');
  } catch (error) { showToast(error.message || 'Fotoğraflar sıralanamadı.'); }
}

function setupImageDrop(card) {
  card.addEventListener('dragover', event => {
    const fileDrop = !draggedImage && Array.from(event.dataTransfer?.types || []).includes('Files');
    if (!fileDrop && (!draggedImage || draggedImage.sourceId === String(card.dataset.stepId))) return;
    event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = fileDrop ? 'copy' : 'move';
    card.classList.add('photo-drop-target');
  });
  card.addEventListener('dragleave', event => {
    if (!card.contains(event.relatedTarget)) card.classList.remove('photo-drop-target');
  });
  card.addEventListener('drop', event => {
    const files = Array.from(event.dataTransfer?.files || []);
    if (!draggedImage && files.length) {
      event.preventDefault(); event.stopPropagation(); card.classList.remove('photo-drop-target');
      const step = steps.find(item => String(item.id) === String(card.dataset.stepId));
      if (step) void addLocalImages(files, { targetId: String(step.id), scenarioId: step.scenarioId || '', issueUrl: jiraIssueUrl, workspaceId: currentTestId });
      return;
    }
    if (!draggedImage || draggedImage.sourceId === String(card.dataset.stepId)) return;
    event.preventDefault(); event.stopPropagation(); card.classList.remove('photo-drop-target');
    const image = draggedImage; draggedImage = null;
    void moveEvidenceImage(image, String(card.dataset.stepId));
  });
}

async function readLocalImage(file) {
  if (!file.type?.startsWith('image/') || file.type === 'image/svg+xml') throw new Error('Lütfen PNG, JPEG veya tarayıcının desteklediği bir görüntü dosyası seçin.');
  let bitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error(`“${file.name}” görüntüsü açılamadı. PNG veya JPEG deneyin.`); }
  try {
    if (file.type === 'image/png' || file.type === 'image/jpeg') {
      return await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error(`“${file.name}” okunamadı.`));
        reader.readAsDataURL(file);
      });
    }
    const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Görüntü dönüştürülemedi.');
    context.drawImage(bitmap, 0, 0);
    return canvas.toDataURL('image/png');
  } finally { bitmap.close(); }
}

async function addLocalImages(files, target) {
  try {
    const images = [];
    for (const file of files) images.push(await readLocalImage(file));
    await saveImagesToStep(images, target);
  } catch (error) { showToast(error.message || 'Fotoğraflar eklenemedi.'); }
}

async function saveImagesToStep(images, target, description = '', originalTest = false) {
  try {
    await testStateStore.settled();
    const response = await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: 'ADD_STEP_IMAGES', ...target, images, description, requestId: crypto.randomUUID() }, result => {
        const error = chrome.runtime.lastError;
        if (error || !result?.success) reject(new Error(error?.message || result?.error || 'Fotoğraflar eklenemedi.'));
        else resolve(result);
      });
    });
    testStateStore.receive(response.state);
    globalThis.CosmicScenarios?.changed();
    showToast(originalTest ? 'Fotoğraf önceki testteki seçili adıma eklendi.' : images.length === 1 ? 'Fotoğraf seçilen adıma eklendi.' : `${images.length} fotoğraf seçilen adıma eklendi.`);
  } catch (error) { showToast(error.message || 'Fotoğraflar eklenemedi.'); }
}

async function moveEvidenceImage(image, targetId) {
  try {
    await testStateStore.settled();
    const response = await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: 'MOVE_STEP_IMAGE', ...image, targetId, requestId: crypto.randomUUID() }, result => {
        const error = chrome.runtime.lastError;
        if (error || !result?.success) reject(new Error(error?.message || result?.error || 'Fotoğraf taşınamadı.'));
        else resolve(result);
      });
    });
    testStateStore.receive(response.state);
    globalThis.CosmicScenarios?.changed();
    showToast('Fotoğraf seçilen adıma taşındı.');
  } catch (error) { showToast(error.message || 'Fotoğraf taşınamadı.'); }
}

stepsWrapper.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (!draggedCard) return;

  const after = getDragAfterElement(e.clientY);
  if (after == null) {
    stepsWrapper.appendChild(draggedCard);
  } else if (after !== draggedCard) {
    stepsWrapper.insertBefore(draggedCard, after);
  }
});

function setupCardDrag(card) {
  const header = card.querySelector('.step-header');

  header.addEventListener('dragstart', (e) => {
    if (e.target.closest('button, .step-number')) {
      e.preventDefault();
      return;
    }
    draggedCard = card;
    card.classList.add('is-dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', card.dataset.stepId);
  });

  header.addEventListener('dragend', () => {
    card.classList.remove('is-dragging');
    stepsWrapper.querySelectorAll('.step-card').forEach(c => c.classList.remove('drag-over'));
    if (draggedCard) {
      syncStepsFromDom();
      updateStepNumbers();
      draggedCard = null;
      saveState(true);
    }
  });
}

function getDragAfterElement(y) {
  const cards = [...stepsWrapper.querySelectorAll('.step-card:not(.is-dragging)')];
  return cards.reduce((closest, child) => {
    const box = child.getBoundingClientRect();
    const offset = y - box.top - box.height / 2;
    if (offset < 0 && offset > closest.offset) {
      return { offset, element: child };
    }
    return closest;
  }, { offset: Number.NEGATIVE_INFINITY }).element;
}

function syncStepsFromDom() {
  const cards = [...stepsWrapper.querySelectorAll('.step-card')];
  const ordered = cards
    .map(card => steps.find(s => String(s.id) === card.dataset.stepId))
    .filter(Boolean);
  const visibleIds = new Set(ordered.map(step => step.id));
  let index = 0;
  // Reorder only the displayed subset; keep other scenarios' records intact.
  steps = steps.map(step => visibleIds.has(step.id) ? ordered[index++] : step);
}

function updateStepNumbers() {
  stepsWrapper.querySelectorAll('.step-card').forEach((card, index) => {
    const step = steps.find(s => String(s.id) === card.dataset.stepId);
    if (!step) return;
    const name = QAJira.stepLabel(step, index);
    const label = card.querySelector('.step-number');
    if (label) {
      label.placeholder = `Adım ${index + 1}`;
      if (document.activeElement !== label && label.value !== name) label.value = name;
    }
    const img = card.querySelector('img');
    if (img) img.alt = `${name} ekran görüntüsü`;
  });
}

function deleteStep(id, cardEl) {
  const index = steps.findIndex(s => s.id === id);
  if (index < 0) return;
  const removed = structuredClone(steps[index]);
  const precedingIds = steps.slice(0, index).map(s => s.id).reverse();
  const videoIds = (removed.videos || []).map(video => video.id);
  const wasSelected = selectedStepId === String(id);
  steps = steps.filter(s => s.id !== id);
  if (wasSelected) selectedStepId = '';
  cardEl.remove();
  refreshEvidence();
  saveState(true);
  globalThis.CosmicScenarios?.changed();
  showUndoToast('Adım silindi.', () => {
    const existing = steps.find(s => s.id === id);
    if (existing) {
      // "Adımları getir" may have recreated this card while undo was available.
      const blank = !QAJira.stepImages(existing).length && !existing.description && !(existing.videos || []).length;
      if (blank) steps = steps.filter(s => s.id !== id);
      else { removed.id = crypto.randomUUID(); delete removed.sourceStepKey; }
    }
    const previous = precedingIds.find(key => steps.some(s => s.id === key));
    steps.splice(previous === undefined ? 0 : steps.findIndex(s => s.id === previous) + 1, 0, removed);
    if (wasSelected) selectedStepId = String(removed.id);
    refreshEvidence(); saveState(true); globalThis.CosmicScenarios?.changed();
  }, () => {
    // Videos live outside the step record, so remove them only once undo is no longer possible.
    void testStateStore.settled().then(() => Promise.all(videoIds.map(videoId => globalThis.QAVideoStore?.remove(videoId)))).catch(() => {});
  });
}

// ─── Lightbox ─────────────────────────────────────────────────────────────────

function openPhotoEditor(stepId, imageId) {
  const step = steps.find(item => String(item.id) === String(stepId));
  const image = step && QAJira.stepImages(step).find(item => String(item.id) === String(imageId));
  if (!image) { showToast('Fotoğraf artık bulunamıyor.'); return; }
  const target = { stepId: String(step.id), imageId: String(imageId), originalDataUrl: image.dataUrl,
    scenarioId: step.scenarioId || '', issueUrl: jiraIssueUrl, workspaceId: currentTestId };
  const opened = globalThis.QAImageEditor?.open({ dataUrl: image.dataUrl,
    onClose: () => window.parent.postMessage({ type: 'PHOTO_EDITOR_CLOSE' }, '*'),
    onSave: async dataUrl => {
      await testStateStore.settled();
      const response = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ type: 'REPLACE_STEP_IMAGE', ...target, dataUrl, requestId: crypto.randomUUID() }, result => {
          const error = chrome.runtime.lastError;
          if (error || !result?.success) reject(new Error(error?.message || result?.error || 'Fotoğraf kaydedilemedi.'));
          else resolve(result);
        });
      });
      testStateStore.receive(response.state);
      showToast(target.workspaceId === currentTestId ? 'Fotoğraf güncellendi.' : 'Fotoğraf önceki testte güncellendi.');
    },
  });
  if (opened) window.parent.postMessage({ type: 'PHOTO_EDITOR_OPEN' }, '*');
  else if (!globalThis.QAImageEditor) showToast('Fotoğraf düzenleyici açılamadı. Test sekmesini yenileyin.');
}

async function openVideoLightbox(id, fallbackUrl = '', isFallback = false) {
  try {
    const blob = fallbackUrl ? null : await QAVideoStore.get(id);
    if (!fallbackUrl && !blob) throw new Error('Video bulunamadı.');
    const url = fallbackUrl || URL.createObjectURL(blob), box = document.createElement('div');
    box.className = 'lightbox video-lightbox'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Adım videosu');
    const content = document.createElement('div'); content.className = 'video-lightbox-content';
    const video = document.createElement('video'); video.controls = true; video.src = url;
    const actions = document.createElement('div'); actions.className = 'video-lightbox-actions';
    const download = document.createElement('a'); download.href = url; download.download = 'test-adimi.webm'; download.textContent = 'Videoyu indir';
    const close = document.createElement('button'); close.type = 'button'; close.textContent = 'Kapat';
    if (isFallback) download.addEventListener('click', () => {
      void sendRecordingMessage({ type: 'ACK_VIDEO_FALLBACK' }).catch(() => {});
      if (fallbackUrl) setTimeout(() => URL.revokeObjectURL(url), 60000);
    });
    const dismiss = () => { video.pause(); box.remove(); if (!fallbackUrl) URL.revokeObjectURL(url); };
    close.addEventListener('click', dismiss);
    box.addEventListener('click', event => { if (event.target === box) dismiss(); });
    box.addEventListener('keydown', event => { if (event.key === 'Escape') dismiss(); });
    actions.append(download, close); content.append(video, actions); box.append(content); document.body.appendChild(box); close.focus();
  } catch (error) { showToast(error.message || 'Video açılamadı.'); }
}

// ─── Finish & download ────────────────────────────────────────────────────────

async function finishAndDownload() {
  document.getElementById('toolbar-more').open = false;
  const scenarioCount = globalThis.CosmicScenarios?.snapshot?.().length || 0;
  if (!steps.some(s => !s.issueUrl || s.issueUrl === jiraIssueUrl) && !scenarioCount) {
    showToast('İndirilecek adım veya senaryo yok!');
    return;
  }

  btnFinish.disabled = true;
  try {
    const issueSteps = structuredClone(steps.filter(s => !s.issueUrl || s.issueUrl === jiraIssueUrl));
    const scenarios = structuredClone(globalThis.CosmicScenarios?.snapshot?.() || []);
    const context = structuredClone(globalThis.CosmicScenarios?.reportContext?.() || {});
    const blob = await QADocxReport.create({ title: testTitle, issueSteps, scenarios, context, issueUrl: jiraIssueUrl });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url; a.download = `${sanitizeFileName(testTitle)}.docx`; a.click();
    } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
    showToast('Rapor indirildi!');
  } catch (error) { showToast(error.message || 'Word raporu oluşturulamadı.'); }
  finally { btnFinish.disabled = false; }
}

function clearAllSteps() {
  document.getElementById('toolbar-more').open = false;
  if (globalThis.CosmicScenarios?.isImporting()) { showToast('Önce içe aktarımın bitmesini bekleyin.'); return; }
  const scenarioCount = globalThis.CosmicScenarios?.snapshot().length || 0;
  if (steps.length === 0 && !scenarioCount && testTitle === DEFAULT_TEST_TITLE) {
    showToast('Zaten temiz!');
    return;
  }
  if (!confirm(`${steps.length} adım kartı (${steps.reduce((count, step) => count + QAJira.stepImages(step).length, 0)} ekran görüntüsü) ve bu işe ait ${scenarioCount} senaryo silinecek. Test başlığı da sıfırlanacak. Emin misiniz?`)) return;

  finalizeUndos();
  const videoIds = steps.flatMap(step => (step.videos || []).map(video => video.id));
  steps = [];
  selectedStepId = '';
  stepCounter = 0;
  testTitle = DEFAULT_TEST_TITLE;
  titleTextEl.textContent = testTitle;
  badge.textContent = '0';

  // Remove all cards from DOM
  stepsWrapper.innerHTML = '';
  stepsWrapper.appendChild(emptyState);

  setStatus('Tüm adımlar temizlendi.');
  showToast('Tüm adımlar silindi.');
  saveState(true);
  void testStateStore.settled().then(() => Promise.all(videoIds.map(videoId => globalThis.QAVideoStore?.remove(videoId)))).catch(() => {});
  globalThis.CosmicScenarios?.clear();
}

// ─── HTML Report generator ────────────────────────────────────────────────────

function generateReport() {
  const now = new Date();
  const issueSteps = steps.filter(s => !s.issueUrl || s.issueUrl === jiraIssueUrl);
  const scenarios = globalThis.CosmicScenarios?.snapshot?.() || [];
  const context = globalThis.CosmicScenarios?.reportContext?.() || {};
  const summary = QAJira.testSummary(scenarios);
  const field = (label, value) => `<p class="report-field"><strong>${escapeHtml(label)}:</strong> ${escapeHtml(String(value || 'Girilmedi'))}</p>`;
  const renderEvidence = ({ step }, index) => {
    const label = escapeHtml(QAJira.stepLabel(step, index));
    // Word can split a div even with page-break-inside:avoid. A single, non-splitting
    // table row keeps the whole evidence card together; text paragraphs also stay
    // with the following paragraph, ending at the image (not the next card).
    return `
    <table class="step" width="100%" cellpadding="0" cellspacing="0" style="page-break-inside:avoid;break-inside:avoid;">
      <tbody><tr style="page-break-inside:avoid;break-inside:avoid;"><td class="step-cell">
        <p class="step-head" style="page-break-after:avoid;page-break-inside:avoid;"><span class="step-num">${label}</span></p>
        ${step.description?.trim() ? `<p class="step-desc" style="page-break-after:avoid;page-break-inside:avoid;">${escapeHtml(step.description)}</p>` : ''}
        ${step.actionText ? `<p class="report-field step-action" style="page-break-after:avoid;page-break-inside:avoid;"><strong>Test adımı:</strong> ${escapeHtml(step.actionText)}</p>` : ''}
        <p class="step-image" style="page-break-after:auto;page-break-inside:avoid;">${QAJira.stepImages(step).length ? QAJira.stepImages(step).map(photo => `<img src="${photo.dataUrl}" alt="${label}" width="520" style="display:block;width:520px;max-width:100%;height:auto;" />`).join('<br/>') : 'Bu adıma ekran görüntüsü eklenmedi.'}</p>
      </td></tr></tbody>
    </table>
    <p class="step-gap" style="page-break-after:auto;">&nbsp;</p>`;
  };
  const stepCards = QAJira.evidenceGroups(issueSteps, scenarios).map(({ scenario: s, index, evidence }) => {
    const bug = s && QAJira.bugLink(s.bugRef, jiraIssueUrl);
    return `<section class="report-section">
      <h2>${s ? `Senaryo ${index + 1}: ${escapeHtml(s.title)}` : 'Genel test adımları'}</h2>
      ${s ? [field('Durum', QAScenarioData.statuses[s.status] || 'Çalıştırılmadı'), field('Test adımları', s.actions), field('Beklenen sonuç', s.expected), field('Gerçekleşen sonuç', QAJira.actualResult(s, issueSteps)),
        bug ? field('İlgili Bug', bug.text) : ''].join('\n') : ''}
      ${evidence.length ? evidence.map(renderEvidence).join('\n') : '<p class="report-field">Bu senaryoya ekran görüntüsü eklenmedi.</p>'}
    </section>`;
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="tr" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<!--[if gte mso 9]>
<xml>
  <w:WordDocument>
    <w:View>Print</w:View>
  </w:WordDocument>
</xml>
<![endif]-->
<title>${escapeHtml(testTitle)}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  @page { size: A4; margin: 1.5cm; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f5f3f1; color: #2a2520; padding: 20px 16px; }
  .report-header { max-width: 600px; margin: 0 auto 20px; background: #2a2520; color: #fff; border-radius: 8px; padding: 18px 22px; page-break-after: avoid; }
  .report-header h1 { font-size: 17px; font-weight: 700; margin-bottom: 8px; }
  .meta { display: flex; gap: 16px; flex-wrap: wrap; font-size: 11px; color: rgba(255,255,255,0.6); }
  .meta span strong { color: rgba(255,255,255,0.9); }
  .steps { max-width: 600px; margin: 0 auto; }
  .report-section { margin-bottom: 24px; }
  .report-section h2 { margin: 16px 0 10px; color: #2a2520; font-size: 15px; page-break-after: avoid; }
  .report-field { margin: 7px 0 12px; font-size: 12px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
  .step { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid #e8e3df; page-break-inside: avoid; break-inside: avoid; }
  .step-cell { padding: 0; vertical-align: top; }
  .step-head { margin: 0; padding: 8px 14px; background: #faf9f8; border-bottom: 1px solid #e8e3df; }
  .step-num { font-size: 12px; font-weight: 700; color: #D07E47; }
  .step img { display: block; width: 100%; max-width: 520px; height: auto; border-bottom: 1px solid #e8e3df; }
  .step-desc { margin: 0; padding: 8px 14px; font-size: 12px; line-height: 1.5; color: #2a2520; white-space: pre-wrap; min-height: 28px; border-bottom: 1px solid #e8e3df; }
  .step-action { padding: 0 14px; }
  .step-image { margin: 0; font-size: 12px; line-height: 1.5; }
  .step-gap { margin: 0; height: 14px; font-size: 1px; line-height: 14px; }
  .footer { max-width: 600px; margin: 16px auto 0; text-align: center; font-size: 10px; color: #9a8a7d; page-break-before: avoid; }
  @media print {
    body { background: #fff; padding: 0; }
    .steps, .report-header, .footer { max-width: 100%; }
    .step { border: 1px solid #d4ccc4; page-break-inside: avoid; break-inside: avoid; }
    img { max-width: 100% !important; width: 100% !important; height: auto !important; }
    .report-header { background: #2a2520 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
</style>
</head>
<body>

<div class="report-header">
  <h1>${escapeHtml(testTitle)}</h1>
  <div class="meta">
    <span><strong>Tarih:</strong> ${now.toLocaleDateString('tr-TR', { day:'2-digit', month:'2-digit', year:'numeric' })}</span>
    <span><strong>Senaryo:</strong> ${scenarios.length}</span>
    <span><strong>Ekran görüntüsü:</strong> ${issueSteps.reduce((count, step) => count + QAJira.stepImages(step).length, 0)}</span>
  </div>
</div>

<div class="steps">
${field('QA Test Sonucu', summary.heading)}
${field('Ortam', context.environment || 'Belirtilmedi')}
${field('Tarayıcı / Sistem', context.browserSystem || 'Belirtilmedi')}
${field('Test Verisi', context.testData || 'Belirtilmedi')}
${jiraIssueUrl ? field('Jira işi', jiraIssueUrl) : ''}
${stepCards}
</div>

<div class="footer">CosmicTestSteps tarafından oluşturuldu.</div>

</body>
</html>`;
}

// ─── Title editing ────────────────────────────────────────────────────────────

function startTitleEdit() {
  if (document.getElementById('title-edit-input')) return;

  const input = document.createElement('input');
  input.id = 'title-edit-input';
  input.className = 'title-edit-input';
  input.type = 'text';
  input.value = testTitle;
  input.maxLength = 80;
  input.setAttribute('aria-label', 'Test adı');

  titleTextEl.style.display = 'none';
  btnEditTitle.style.display = 'none';
  titleTextEl.parentNode.insertBefore(input, titleTextEl.nextSibling);
  input.focus();
  input.select();
  let finished = false;

  function saveTitle() {
    if (finished) return;
    finished = true;
    const next = input.value.trim() || DEFAULT_TEST_TITLE;
    testTitle = next;
    renderSavedTests();
    titleTextEl.textContent = testTitle;
    titleTextEl.style.display = '';
    btnEditTitle.style.display = '';
    input.remove();
    showToast('Test adı güncellendi');
    saveState(true);
  }

  function cancelTitle() {
    if (finished) return;
    finished = true;
    titleTextEl.style.display = '';
    btnEditTitle.style.display = '';
    input.remove();
  }

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveTitle();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelTitle();
    }
  });

  input.addEventListener('blur', saveTitle);
}

function sanitizeFileName(name) {
  return name
    .replace(/[/\\?%*:|"<>]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'test-report';
}

// ─── Utility helpers ──────────────────────────────────────────────────────────

function setStatus(msg, active = false) {
  statusText.textContent = msg;
  statusText.className = 'header-status' + (active ? ' active' : '');
}

const UNDO_MS = 8000;
const undoEntries = new Set();

function finalizeUndos() { [...undoEntries].forEach(entry => entry.finish()); }

// `undo` may return false to keep the offer open; `onExpire` runs only if it was not undone.
function showUndoToast(message, undo, onExpire = () => {}) {
  document.querySelector('.toast')?.remove();
  const row = document.createElement('div'); row.className = 'undo-toast';
  const text = document.createElement('span'); text.textContent = message;
  const button = document.createElement('button'); button.type = 'button'; button.textContent = 'Geri al';
  row.append(text, button);
  let timer = null;
  const close = () => { clearTimeout(timer); undoEntries.delete(entry); row.remove(); };
  const entry = { finish: () => { close(); onExpire(); } };
  const start = () => { clearTimeout(timer); timer = setTimeout(entry.finish, UNDO_MS); };
  const pause = () => clearTimeout(timer);
  button.addEventListener('click', () => { if (undo() !== false) { close(); showToast('Geri alındı.'); } });
  row.addEventListener('mouseenter', pause); row.addEventListener('mouseleave', start);
  row.addEventListener('focusin', pause); row.addEventListener('focusout', start);
  undoEntries.add(entry);
  document.getElementById('undo-stack').append(row);
  start();
}
window.addEventListener('pagehide', finalizeUndos);

function showToast(msg) {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = msg;
  const undoHeight = document.getElementById('undo-stack').offsetHeight;
  if (undoHeight) toast.style.bottom = `${undoHeight + 26}px`;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 2600);
}

function formatTime(date) {
  return date.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Restore steps after URL / page navigation
loadState();
const initialVideoRevision = videoStateRevision;
void sendRecordingMessage({ type: 'GET_AREA_RECORDING' }).then(result => {
  if (videoStateRevision !== initialVideoRevision) return;
  updateVideoControls(result.active, result.phase === 'saving' || result.phase === 'starting');
  if (result.phase === 'recording' && result.mode === 'screen') window.parent.postMessage({ type: 'VIDEO_UI_HIDE' }, '*');
  if (result.message) showToast(result.message);
  if (result.videoId || result.blobUrl) void openVideoLightbox(result.videoId, result.blobUrl, true);
}).catch(() => {});

