'use strict';

globalThis.CosmicScenarios = (() => {
  const KEY = 'qa_scenario_workspaces';
  const el = id => document.getElementById(id);
  const LOCAL = '__local__';
  const workspaceKey = url => url || LOCAL;
  let workspaces = {}, source = LOCAL, pendingImport = null;
  let loading = true, importing = false, saving = Promise.resolve();
  let scenarioStore = null, renderPending = false, displayedScenarioId = '', displayedScope = '';
  const activeTestId = () => typeof currentTestId === 'undefined' ? '' : currentTestId;
  const workspaceMismatch = () => (workspaces._testWorkspaceId || '') !== activeTestId();
  const state = () => workspaces[source] || { scenarios: [], questions: [], activeId: '' };
  const status = message => { el('scenario-status').textContent = message; };
  // Getting-started text is only useful while the list is empty.
  const hint = message => status(state().scenarios.length ? '' : message);
  const contextInputs = { environment: 'report-environment', browserSystem: 'report-browser', testData: 'report-test-data' };
  function reportContext() {
    const saved = source === workspaceKey(jiraIssueUrl) ? state().reportContext || {} : {};
    const platform = globalThis.navigator?.platform || '';
    const system = /mac/i.test(platform) ? 'macOS' : /win/i.test(platform) ? 'Windows' : /linux/i.test(platform) ? 'Linux' : '';
    return { environment: saved.environment || '', browserSystem: saved.browserSystem ?? (system ? `Chrome / ${system}` : ''), testData: saved.testData || '' };
  }
  function mergeContext(target, values = {}) {
    target.reportContext ||= {};
    Object.keys(contextInputs).forEach(key => { if (!target.reportContext[key] && values[key]) target.reportContext[key] = values[key]; });
  }
  Object.entries(contextInputs).forEach(([key, id]) => {
    el(id).addEventListener('input', () => {
      const workspace = workspaces[source] ||= { scenarios: [], questions: [], activeId: '' };
      workspace.reportContext = { ...(workspace.reportContext || {}), [key]: el(id).value };
      persist();
    });
  });
  function persist() {
    const snapshot = structuredClone(workspaces);
    scenarioStore.save(snapshot, true);
    saving = scenarioStore.settled();
    saving.catch(() => status('Senaryolar kaydedilemedi. Depolama alanını kontrol edin.'));
    return saving;
  }
  async function issueChanged(url, { migrateLocal = true } = {}) {
    const nextSource = workspaceKey(url);
    if (loading) { source = nextSource; return; }
    if (importing) return;
    if (migrateLocal && source === LOCAL && nextSource !== LOCAL && workspaces[LOCAL]) {
      const next = structuredClone(workspaces);
      const local = next[LOCAL];
      const target = next[nextSource] ||= { scenarios: [], questions: [], activeId: '' };
      target.scenarios.push(...local.scenarios);
      target.questions = [...new Set([...target.questions, ...local.questions])];
      target.activeId ||= local.activeId;
      mergeContext(target, local.reportContext);
      if (!target.generalResult && local.generalResult) target.generalResult = local.generalResult;
      delete next[LOCAL];
      try { await saving; scenarioStore.save(next, true); await scenarioStore.settled(); workspaces = scenarioStore.get(); }
      catch { status('Yerel senaryolar Jira işine bağlanamadı. Senaryolarınız korundu; tekrar deneyin.'); return; }
    }
    source = nextSource;
    render();
    hint(source === LOCAL ? 'Yerel test: Markdown içeri aktarın. Jira bağlantısını daha sonra ekleyebilirsiniz.' : 'Bu Jira işine ait Markdown senaryolarını içeri aktarabilirsiniz.');
  }

  async function readImport(file) {
    if (!file || loading || importing) return;
    const testId = activeTestId();
    importing = true; render(); status('Markdown dosyası okunuyor…');
    try {
      if (!/\.(md|markdown)$/i.test(file.name)) throw new Error('Bir .md veya .markdown dosyası seçin.');
      if (file.size > 1000000) throw new Error('Markdown dosyası en fazla 1 MB olabilir.');
      const parsed = QAScenarioData.parseMarkdown(await file.text());
      if (testId !== activeTestId() || workspaceMismatch()) throw new Error('Açık test değişti. Dosyayı yeniden seçin.');
      const issue = parsed.jiraUrl ? QAJira.parseIssue(parsed.jiraUrl) : null;
      if (issue && jiraIssueUrl && issue.url !== jiraIssueUrl) throw new Error('Dosyanın Jira bağlantısı seçili işle farklı. MD dosyasındaki Jira satırını kaldırıp tekrar içeri aktarın; yorum hedefini Yorum yaz ekranında seçebilirsiniz.');
      const target = issue?.url || workspaceKey(jiraIssueUrl);
      const existing = [...(workspaces[target]?.scenarios || []),
        ...(source === LOCAL && target !== LOCAL ? workspaces[LOCAL]?.scenarios || [] : [])];
      const merged = QAScenarioData.merge(existing, parsed.scenarios, () => crypto.randomUUID());
      pendingImport = { parsed, target, originalSource: workspaceKey(jiraIssueUrl), fileName: file.name, testId };
      const preview = el('scenario-import-preview'); preview.replaceChildren();
      const summary = document.createElement('p');
      summary.textContent = `${file.name}: ${parsed.scenarios.length} senaryo bulundu. ${merged.added} yeni senaryo eklenecek; ${merged.skipped} aynı senaryo atlanacak. Hedef: ${issue?.key || (jiraIssueUrl ? QAJira.parseIssue(jiraIssueUrl).key : 'Yerel test')}. Mevcut sonuçlar ve görseller korunur.`;
      preview.append(summary);
      [['Ortam', parsed.reportContext.environment], ['Tarayıcı / Sistem', parsed.reportContext.browserSystem], ['Test Verisi', parsed.reportContext.testData]].forEach(([label, value]) => {
        if (!value) return;
        const text = document.createElement('p'); text.textContent = `${label}: ${value} (Test bilgilerindeki boş alanlara aktarılır.)`; preview.append(text);
      });
      parsed.scenarios.forEach((s, i) => {
        const card = document.createElement('div');
        const text = document.createElement('p');
        text.textContent = `${i + 1}. ${s.title}\nTest adımları:\n${s.actions}\nBeklenen sonuç:\n${s.expected}${s.bugRef ? `\nİlgili Bug: ${s.bugRef}` : ''}`;
        card.append(text); preview.append(card);
      });
      if (parsed.questions.length) {
        const text = document.createElement('p'); text.textContent = `Netleştirilecek bilgiler:\n${parsed.questions.join('\n')}`; preview.append(text);
      }
      el('scenario-import-feedback').textContent = '';
      el('scenario-import-confirm').disabled = false;
      el('scenario-import-dialog').showModal();
      status('Önizlemeyi kontrol edip içeri aktarmayı onaylayın.');
    } catch (error) { pendingImport = null; status(error.message); }
    finally { importing = false; el('scenario-import-file').value = ''; render(); }
  }

  async function commitImport() {
    if (!pendingImport || importing) return;
    const pending = pendingImport;
    const button = el('scenario-import-confirm');
    importing = true; button.disabled = true; button.textContent = 'İçe aktarılıyor…'; render();
    try {
      if (pending.originalSource !== workspaceKey(jiraIssueUrl)) throw new Error('Seçili Jira işi değişti. Dosyayı yeniden seçip önizleyin.');
      await saving;
      if (pending.testId !== activeTestId() || workspaceMismatch()) throw new Error('Açık test değişti. Dosyayı yeniden seçin.');
      const next = structuredClone(workspaces);
      // Preserve local draft IDs and their screenshot associations when assigning a Jira issue.
      if (pending.originalSource === LOCAL && pending.target !== LOCAL && next[LOCAL]) {
        const local = next[LOCAL];
        const target = next[pending.target] ||= { scenarios: [], questions: [], activeId: '' };
        target.scenarios.push(...local.scenarios);
        target.questions = [...new Set([...target.questions, ...local.questions])];
        target.activeId ||= local.activeId; delete next[LOCAL];
        mergeContext(target, local.reportContext);
        if (!target.generalResult && local.generalResult) target.generalResult = local.generalResult;
      }
      const target = next[pending.target] ||= { scenarios: [], questions: [], activeId: '' };
      const merged = QAScenarioData.merge(target.scenarios, pending.parsed.scenarios, () => crypto.randomUUID());
      target.scenarios = merged.scenarios;
      target.activeId ||= merged.scenarios[0]?.id || '';
      target.questions = [...new Set([...target.questions, ...pending.parsed.questions])];
      mergeContext(target, pending.parsed.reportContext);
      scenarioStore.save(next, true); await scenarioStore.settled();
      if (pending.testId !== activeTestId() || workspaceMismatch()) throw new Error('Test değişti. Senaryolar önceki testte korundu; o testi açıp tekrar deneyin.');
      workspaces = scenarioStore.get(); source = pending.target;
      if (pending.target !== LOCAL && !jiraIssueUrl) setImportedJiraUrl(pending.target);
      pendingImport = null; el('scenario-import-dialog').close(); tab(true);
      status(`${merged.added} senaryo eklendi${merged.skipped ? `, ${merged.skipped} aynı senaryo atlandı` : ''}. Testleri gerçekleştirip görsellerini ekleyebilirsiniz.`);
      showToast('Markdown içe aktarımı tamamlandı.');
    } catch (error) { el('scenario-import-feedback').textContent = error.message; }
    finally { importing = false; button.disabled = false; button.textContent = 'İçeri aktar'; render(); }
  }

  function cancelImport() { if (!importing) { pendingImport = null; el('scenario-import-dialog').close(); } }
  el('tab-evidence').addEventListener('click', () => tab(false));
  el('tab-scenarios').addEventListener('click', () => tab(true));
  el('btn-import-scenarios').addEventListener('click', () => el('scenario-import-file').click());
  el('scenario-import-file').addEventListener('change', event => { void readImport(event.target.files?.[0]); });
  el('scenario-import-confirm').addEventListener('click', commitImport);
  el('scenario-import-cancel').addEventListener('click', cancelImport);
  el('scenario-import-close').addEventListener('click', cancelImport);
  el('scenario-import-dialog').addEventListener('cancel', event => { if (importing) event.preventDefault(); else pendingImport = null; });
  el('btn-scenario-template').addEventListener('click', () => {
    try {
      if (!globalThis.chrome?.runtime?.id) throw new Error('Uzantı yeniden yüklendi.');
      const a = document.createElement('a'); a.href = chrome.runtime.getURL('templates/test-scenarios.md');
      a.download = 'test-senaryolari-sablon.md'; document.body.append(a); a.click(); a.remove();
    } catch { status('Uzantı yeniden yüklendi. Şablonu indirmek için test sekmesini yenileyin.'); }
  });
  // Both tabs share activeId; an empty value is the evidence tab's general steps.
  function renderPicker() {
    const scenarios = state().scenarios, onScenarios = !el('scenario-workspace').hidden, picker = el('scenario-picker');
    picker.replaceChildren(...(onScenarios ? [] : [new Option('Genel test adımı', '')]),
      ...scenarios.map((scenario, i) => new Option(`${i + 1}. ${scenario.title || 'Yeni senaryo'}`, scenario.id)));
    const activeId = state().activeId || '';
    picker.value = onScenarios ? displayedScenarioId : scenarios.some(s => s.id === activeId) ? activeId : '';
    el('scenario-navigation').hidden = !scenarios.length;
    el('evidence-target-wrap').hidden = onScenarios || !scenarios.length;
    el('scenario-previous').disabled = picker.selectedIndex <= 0;
    el('scenario-next').disabled = picker.selectedIndex >= picker.options.length - 1;
  }
  function selectScenario(id) {
    displayedScenarioId = id;
    if (state().activeId !== id) { state().activeId = id; persist(); }
  }
  function tab(scenarios) {
    // Scenarios has no general entry, so switching either way settles on the scenario shown there.
    const switching = scenarios === el('scenario-workspace').hidden;
    if (switching && !loading && !importing && !workspaceMismatch() && state().scenarios.some(s => s.id === displayedScenarioId)) {
      selectScenario(displayedScenarioId);
    }
    el('scenario-workspace').hidden = !scenarios;
    el('steps-wrapper').hidden = scenarios;
    renderPicker();
    el('tab-evidence').setAttribute('aria-pressed', String(!scenarios));
    el('tab-scenarios').setAttribute('aria-pressed', String(scenarios));
    globalThis.refreshEvidence?.();
  }
  function field(card, label, value, onChange) {
    const wrap = document.createElement('label'); wrap.className = 'scenario-field';
    wrap.append(document.createTextNode(label));
    const input = document.createElement('textarea'); input.value = value; input.rows = 2;
    input.addEventListener('input', () => { onChange(input.value); persist(); });
    wrap.append(input); card.append(wrap);
  }
  function updateScenario(id, key, value) {
    const current = state().scenarios.find(s => s.id === id);
    if (current) current[key] = value;
  }
  function setActual(id, value, issueUrl = jiraIssueUrl) {
    const scenario = workspaces[workspaceKey(issueUrl)]?.scenarios.find(s => s.id === id);
    if (!scenario) return false;
    scenario.actual = value; scenario.actualMode = 'manual';
    persist(); return true;
  }
  function generalResult() {
    return source === workspaceKey(jiraIssueUrl) ? structuredClone(state().generalResult || {}) : {};
  }
  function setGeneralActual(value, issueUrl = jiraIssueUrl, actualMode = 'manual') {
    const workspace = workspaces[workspaceKey(issueUrl)] ||= { scenarios: [], questions: [], activeId: '' };
    workspace.generalResult = { actual: value, actualMode };
    persist();
  }
  function render(force = false) {
    if (workspaceMismatch()) return;
    globalThis.refreshEvidence?.();
    const context = reportContext();
    Object.entries(contextInputs).forEach(([key, id]) => {
      const input = el(id); input.disabled = loading || importing;
      if (document.activeElement !== input) input.value = context[key];
    });
    const list = el('scenario-list');
    const active = document.activeElement;
    const editing = active && list.contains(active)
      && (['TEXTAREA', 'INPUT', 'SELECT'].includes(active.tagName) || active.isContentEditable);
    if (!force && editing) { renderPending = true; return; }
    renderPending = false;
    const current = state();
    const scope = `${activeTestId()}\u0000${source}`;
    if (displayedScope !== scope) { displayedScope = scope; displayedScenarioId = ''; }
    if (current.scenarios.some(s => s.id === current.activeId)) displayedScenarioId = current.activeId;
    if (!current.scenarios.some(s => s.id === displayedScenarioId)) displayedScenarioId = current.scenarios[0]?.id || '';
    renderPicker();
    list.replaceChildren();
    el('btn-import-scenarios').disabled = importing || loading;
    el('btn-add-scenario').disabled = importing || loading;
    el('tab-scenarios').textContent = `Senaryolar${current.scenarios.length ? ` (${current.scenarios.length})` : ''}`;
    current.scenarios.forEach((scenario, i) => {
      if (scenario.id !== displayedScenarioId) return;
      const card = document.createElement('article'); card.className = 'scenario-card';
      const header = document.createElement('div'); header.className = 'scenario-card-header';
      const number = document.createElement('strong'); number.textContent = `Senaryo ${i + 1}`;
      const remove = document.createElement('button'); remove.className = 'btn-delete'; remove.textContent = '×'; remove.type = 'button'; remove.setAttribute('aria-label', `Senaryo ${i + 1} sil`);
      remove.addEventListener('click', () => {
        if (!confirm('Senaryo ve bu senaryoya ait adımlar ile ekran görüntüleri silinsin mi?')) return;
        const remaining = state().scenarios.filter(s => s.id !== scenario.id);
        state().scenarios = remaining;
        if (state().activeId === scenario.id) state().activeId = remaining[Math.min(i, remaining.length - 1)]?.id || '';
        void persist().then(() => globalThis.deleteScenarioEvidence?.(scenario.id)).catch(() => {});
        render(true);
      });
      const select = document.createElement('select'); select.className = 'scenario-status-select'; select.setAttribute('aria-label', 'Test sonucu'); select.title = 'Test sonucu';
      Object.entries(QAScenarioData.statuses).forEach(([key, text]) => select.add(new Option(text, key)));
      select.value = scenario.status; select.dataset.status = select.value;
      select.addEventListener('change', () => { select.dataset.status = select.value; updateScenario(scenario.id, 'status', select.value); persist(); });
      header.append(number, select, remove); card.append(header);
      field(card, 'Başlık', scenario.title, v => { updateScenario(scenario.id, 'title', v); const option = [...el('scenario-picker').options].find(item => item.value === scenario.id); if (option) option.text = `${i + 1}. ${v || 'Yeni senaryo'}`; });
      field(card, 'Test adımları', scenario.actions, v => { updateScenario(scenario.id, 'actions', v); });
      field(card, 'Beklenen sonuç', scenario.expected, v => { updateScenario(scenario.id, 'expected', v); });
      field(card, 'Gerçekleşen sonuç / notlar', QAJira.actualResult(scenario, steps, jiraIssueUrl), v => {
        updateScenario(scenario.id, 'actual', v); updateScenario(scenario.id, 'actualMode', 'manual');
      });
      const useSteps = document.createElement('button'); useSteps.className = 'btn scenario-evidence'; useSteps.type = 'button';
      useSteps.textContent = 'Adım açıklamalarını kullan';
      useSteps.addEventListener('click', () => { updateScenario(scenario.id, 'actualMode', 'steps'); persist(); render(true); });
      card.append(useSteps);
      const diagnosticHelp = document.createElement('p'); diagnosticHelp.className = 'scenario-hint';
      diagnosticHelp.textContent = 'Teknik kayıt için önce kaydı başlatın, hatayı tekrarlayın; sonra kayıtları inceleyip seçin. Sayfa yenilenirse konsol kaydını yeniden başlatın.';
      card.append(diagnosticHelp);
      const diagnosticStart = document.createElement('button'); diagnosticStart.type = 'button'; diagnosticStart.className = 'btn scenario-evidence'; diagnosticStart.textContent = 'Teknik kaydı başlat';
      const diagnosticReview = document.createElement('button'); diagnosticReview.type = 'button'; diagnosticReview.className = 'btn scenario-evidence'; diagnosticReview.textContent = 'Teknik kayıtları incele ve durdur';
      const diagnosticList = document.createElement('div'); diagnosticList.className = 'scenario-diagnostics';
      const diagnosticRequest = async type => {
        const result = await chrome.runtime.sendMessage({ type, scenarioId: scenario.id, workspaceId: activeTestId() });
        if (!result?.success) throw new Error(result?.error || 'Teknik kayıtlara erişilemedi.');
        return result;
      };
      diagnosticStart.addEventListener('click', async () => {
        diagnosticStart.disabled = true;
        try { await diagnosticRequest('QA_DIAGNOSTICS_START'); diagnosticList.replaceChildren(); showToast('Teknik kayıt başladı. Hatayı tekrarlayın.'); }
        catch (error) { showToast(error.message); }
        finally { diagnosticStart.disabled = false; }
      });
      diagnosticReview.addEventListener('click', async () => {
        diagnosticReview.disabled = true;
        try {
          const current = await diagnosticRequest('QA_DIAGNOSTICS_GET');
          if (current.scenarioId !== scenario.id || current.workspaceId !== activeTestId()) throw new Error('Bu sekmedeki teknik kayıt başka bir senaryoya ait. Kaydı başladığınız senaryodan inceleyin.');
          const result = await diagnosticRequest('QA_DIAGNOSTICS_STOP');
          diagnosticList.replaceChildren();
          if (!result.entries.length) { diagnosticList.textContent = 'Kayıt bulunamadı. Hatayı tekrarlayıp yeniden deneyin.'; return; }
          const hint = document.createElement('p'); hint.className = 'scenario-hint'; hint.textContent = 'Eklemek istediklerinizi seçin ve hassas bilgileri düzenleyin. İstek gövdeleri ve başlıkları toplanmaz.'; diagnosticList.append(hint);
          const rows = result.entries.map(entry => {
            const row = document.createElement('label'); row.className = 'scenario-field';
            const checkbox = document.createElement('input'); checkbox.type = 'checkbox';
            row.append(checkbox, document.createTextNode(` ${entry.kind === 'network' ? 'Ağ' : 'Konsol'} · ${new Date(entry.time).toLocaleTimeString('tr-TR')}`));
            const input = document.createElement('textarea'); input.rows = 2; input.value = entry.text; row.append(input); diagnosticList.append(row);
            return { checkbox, input, entry };
          });
          const add = document.createElement('button'); add.type = 'button'; add.className = 'btn scenario-evidence'; add.textContent = 'Seçilenleri senaryoya ekle';
          add.addEventListener('click', () => {
            const selected = rows.filter(row => row.checkbox.checked && row.input.value.trim()).map(row => ({ id: row.entry.id, kind: row.entry.kind, text: row.input.value.trim() }));
            if (!selected.length) return showToast('En az bir kayıt seçin.');
            const currentScenario = state().scenarios.find(s => s.id === scenario.id);
            if (!currentScenario || workspaceMismatch()) return showToast('Senaryo veya test değişti.');
            const existing = Array.isArray(currentScenario.diagnostics) ? currentScenario.diagnostics : [];
            currentScenario.diagnostics = [...existing.filter(item => !selected.some(entry => entry.id === item.id)), ...selected];
            const extra = selected.filter(item => !existing.some(old => old.id === item.id)).map(item => `${item.kind === 'network' ? 'Ağ' : 'Konsol'}: ${item.text}`).join('\n');
            const oldText = typeof currentScenario.diagnosticsText === 'string' ? currentScenario.diagnosticsText : existing.map(item => `${item.kind === 'network' ? 'Ağ' : 'Konsol'}: ${item.text}`).join('\n');
            currentScenario.diagnosticsText = [oldText, extra].filter(Boolean).join('\n');
            persist(); render(true); showToast('Seçilen teknik kayıtlar senaryoya eklendi.');
          });
          diagnosticList.append(add);
        } catch (error) { showToast(error.message); }
        finally { diagnosticReview.disabled = false; }
      });
      card.append(diagnosticStart, diagnosticReview, diagnosticList);
      if (scenario.diagnostics?.length) {
        field(card, 'Seçilen teknik kayıtlar (düzenlenebilir)', scenario.diagnostics.map(item => `${item.kind === 'network' ? 'Ağ' : 'Konsol'}: ${item.text}`).join('\n'), value => {
          updateScenario(scenario.id, 'diagnosticsText', value);
        });
        const input = card.lastChild?.children?.[0];
        if (input && typeof scenario.diagnosticsText === 'string') input.value = scenario.diagnosticsText;
      }
      const capture = document.createElement('button'); capture.className = 'btn scenario-evidence'; capture.type = 'button';
      const count = steps.filter(s => s.scenarioId === scenario.id).reduce((count, step) => count + QAJira.stepImages(step).length, 0);
      capture.textContent = `Bu senaryoya görüntü ekle${count ? ` · ${count} görsel` : ''}`;
      capture.addEventListener('click', () => { state().activeId = scenario.id; persist(); render(); tab(false); showToast('Al veya yakalama kısayoluyla görsel ekleyin.'); });
      card.append(capture); list.append(card);
    });
    const questions = el('scenario-questions-list'); questions.replaceChildren(); el('scenario-questions').hidden = !current.questions.length;
    if (current.questions.length) {
      el('scenario-questions-title').textContent = `Netleştirilecek bilgiler (${current.questions.length})`;
      current.questions.forEach(q => { const p = document.createElement('p'); p.textContent = q; questions.append(p); });
    }
    if (!current.scenarios.length) {
      const empty = document.createElement('p'); empty.className = 'scenario-hint'; empty.textContent = 'Henüz senaryo yok. Markdown dosyası içeri aktarın veya elle ekleyin.'; list.append(empty);
    }
  }
  el('btn-add-scenario').addEventListener('click', () => {
    if (loading || importing) return;
    const workspace = workspaces[source] ||= { scenarios: [], questions: [], activeId: '' };
    const scenario = { id: crypto.randomUUID(), title: '', actions: '', expected: '', actual: '', bugRef: '', status: 'pending' };
    workspace.scenarios.push(scenario); workspace.activeId = displayedScenarioId = scenario.id;
    persist(); render(true);
  });
  const pickScenario = id => {
    status('');
    if (id) selectScenario(id);
    else { state().activeId = ''; persist(); }
    render(true);
  };
  const moveScenario = offset => {
    const picker = el('scenario-picker'), next = picker.options[picker.selectedIndex + offset];
    if (next) pickScenario(next.value);
  };
  el('scenario-picker').addEventListener('change', () => pickScenario(el('scenario-picker').value));
  el('scenario-previous').addEventListener('click', () => moveScenario(-1));
  el('scenario-next').addEventListener('click', () => moveScenario(1));
  el('scenario-list').addEventListener('focusout', () => { setTimeout(() => { if (renderPending) render(); }, 0); });
  scenarioStore = QASharedState.connect(KEY, {}, data => {
    const firstLoad = loading || !data[workspaceKey(jiraIssueUrl)]?.scenarios?.length;
    workspaces = data; source = workspaceKey(jiraIssueUrl); loading = false;
    render();
    if (firstLoad) hint(source === LOCAL ? 'Markdown içeri aktarın veya elle senaryo ekleyin. Jira bağlantısını daha sonra kaydedebilirsiniz.' : 'Bu Jira işine ait Markdown senaryolarını içeri aktarabilirsiniz.');
  }, error => status('Senaryolar kaydedilemedi: ' + error));
  void scenarioStore.ready.catch(() => {});
  return { issueChanged, currentId: () => !workspaceMismatch() && source === workspaceKey(jiraIssueUrl) ? state().activeId || '' : '', changed: render, workspaceMismatch,
    setDiagnostics: (id, value, url = jiraIssueUrl) => { const item = workspaces[workspaceKey(url)]?.scenarios.find(s => s.id === id); if (item) { item.diagnosticsText = value; persist(); } },
    settled: () => scenarioStore.settled(),
    acceptLinkedWorkspaces: data => scenarioStore.receive(data),
    savedWorkspaces: () => Object.entries(workspaces).filter(([key, value]) => key !== '_revision' && Array.isArray(value?.scenarios) && value.scenarios.length)
      .map(([key, value]) => ({ url: key === LOCAL ? '' : key, count: value.scenarios.length, title: value.scenarios[0]?.title || 'Testler' })),
    isImporting: () => importing,
    isLoading: () => loading || workspaceMismatch() || source !== workspaceKey(jiraIssueUrl),
    clear: () => { if (source) { delete workspaces[source]; persist(); render(); } },
    reportContext, setActual, generalResult, setGeneralActual,
    snapshot: () => !workspaceMismatch() && source === workspaceKey(jiraIssueUrl) ? structuredClone(state().scenarios) : [] };
})();
