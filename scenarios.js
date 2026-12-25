// Local Markdown import. Imported text is data, never HTML or executable content.
globalThis.QAScenarioData = (() => {
  const statuses = { pending: 'Çalıştırılmadı', passed: 'Geçti', failed: 'Kaldı', blocked: 'Bloke' };
  const normalize = value => value.toLocaleLowerCase('tr').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().replace(/:$/, '').trim();
  const fields = new Map([
    // Recognize retired fields so legacy Markdown content is skipped cleanly.
    ['on kosullar', 'ignored'], ['on kosul', 'ignored'], ['preconditions', 'ignored'],
    ['test adimlari', 'actions'], ['adimlar', 'actions'], ['steps', 'actions'],
    ['beklenen sonuc', 'expected'], ['beklenen sonuclar', 'expected'], ['expected', 'expected'], ['expected result', 'expected'],
    ['ilgili bug', 'bugRef'], ['bug', 'bugRef'], ['related bug', 'bugRef'],
    ['gerceklesen sonuc', 'ignored'], ['gerceklesen sonuc / notlar', 'ignored'], ['actual result', 'ignored'], ['durum', 'ignored'], ['status', 'ignored'],
  ]);
  const isQuestions = label => ['netlestirilecek bilgiler', 'acik sorular', 'sorular', 'questions', 'open questions'].includes(normalize(label));
  const contextFields = new Map([['ortam', 'environment'], ['environment', 'environment'], ['tarayici / sistem', 'browserSystem'], ['browser / system', 'browserSystem'], ['test verisi', 'testData'], ['test data', 'testData']]);
  const fingerprint = s => JSON.stringify(['title', 'actions', 'expected'].map(key => String(s[key] || '').replace(/\r\n?/g, '\n').trim()));

  function parseMarkdown(input) {
    if (typeof input !== 'string' || input.length > 1000000) throw new Error('Markdown dosyası en fazla 1 MB olabilir.');
    let text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
    if (!text) throw new Error('Markdown dosyası boş.');
    const wrapped = text.match(/^```(?:md|markdown)\s*\n([\s\S]*?)\n```\s*$/i);
    if (wrapped) text = wrapped[1];
    const scenarios = [], questions = [], reportContext = {};
    let current = null, field = '', questionLines = [], questionMode = false, fence = null, jiraUrl = '', title = '';
    const finishQuestions = () => {
      if (questionLines.length) {
        questions.push(...questionLines.map(line => line.replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)/, '').trim()).filter(Boolean));
        questionLines = [];
      }
    };
    const finishScenario = () => {
      if (!current) return;
      for (const key of ['actions', 'expected', 'bugRef']) current[key] = current[key].trim();
      const number = scenarios.length + 1;
      if (!current.title || !current.actions || !current.expected) {
        throw new Error(`Senaryo ${number} (${current.title || 'başlıksız'}): başlık, Test adımları ve Beklenen sonuç alanları zorunludur.`);
      }
      if (Object.values(current).some(value => typeof value === 'string' && value.length > 20000)) throw new Error(`Senaryo ${number}: bir alan 20.000 karakteri aşıyor.`);
      scenarios.push(current); current = null;
      if (scenarios.length > 100) throw new Error('Bir dosyada en fazla 100 senaryo olabilir.');
    };
    const startScenario = heading => {
      finishQuestions(); finishScenario(); questionMode = false; field = '';
      current = { title: heading.replace(/[*`]/g, '').trim(), actions: '', expected: '', bugRef: '', actual: '', status: 'pending' };
    };
    const append = line => {
      if (questionMode) questionLines.push(line);
      else if (current && field && field !== 'ignored') current[field] += `${line}\n`;
    };
    for (const line of text.split('\n')) {
      const fenceLine = line.match(/^\s*(`{3,}|~{3,})/);
      if (fence) {
        append(line);
        if (fenceLine && fenceLine[1][0] === fence[0] && fenceLine[1].length >= fence.length) fence = null;
        continue;
      }
      if (fenceLine) { fence = fenceLine[1]; append(line); continue; }
      const metadata = !current && !questionMode && line.match(/^\s*(?:\*\*)?Jira(?:\s+(?:URL|linki|issue))?\s*:(?:\*\*)?\s*(.+?)\s*$/i);
      if (metadata) {
        const url = metadata[1].match(/https:\/\/[^\s<>\])]+/)?.[0];
        if (!url) throw new Error('Markdown içindeki Jira bağlantısı geçersiz.');
        if (jiraUrl && jiraUrl !== url) throw new Error('Dosyada birden fazla farklı Jira bağlantısı var.');
        jiraUrl = url; continue;
      }
      const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
      if (heading) {
        const label = heading[2];
        const targetField = fields.get(normalize(label));
        if (targetField) {
          if (!current) throw new Error(`“${label}” alanından önce bir senaryo başlığı ekleyin (## TC-001 — Başlık).`);
          field = targetField; continue;
        }
        if (isQuestions(label)) { finishScenario(); finishQuestions(); questionMode = true; field = ''; continue; }
        if (heading[1].length === 1) { if (!title) title = label; continue; }
        if (['senaryolar', 'test senaryolari', 'test scenarios'].includes(normalize(label))) continue;
        if (heading[1].length === 2 || /^(?:TC[-_ ]?\d+|SC[-_ ]?\d+|senaryo\b|scenario\b)/i.test(label)) {
          startScenario(label); continue;
        }
      }
      const inline = line.match(/^\s*(?:\*\*)?([^:*]{2,55})(?:\*\*)?\s*:(?:\*\*)?\s*(.*)$/);
      if (inline && fields.has(normalize(inline[1]))) {
        if (!current) throw new Error('Alanlardan önce bir senaryo başlığı ekleyin.');
        field = fields.get(normalize(inline[1])); if (inline[2]) append(inline[2]); continue;
      }
      if (inline && !current && !questionMode && contextFields.has(normalize(inline[1]))) {
        if (inline[2].length > 1000) throw new Error('Test bilgileri alanları en fazla 1.000 karakter olabilir.');
        reportContext[contextFields.get(normalize(inline[1]))] = inline[2].trim(); continue;
      }
      append(line);
    }
    if (fence) throw new Error('Markdown dosyasında kapanmamış bir kod bloğu var.');
    finishScenario(); finishQuestions();
    if (!scenarios.length) throw new Error('Senaryo bulunamadı. Şablondaki ## TC-001 — Başlık, ### Test adımları ve ### Beklenen sonuç yapısını kullanın.');
    if (questions.length > 100 || questions.some(q => q.length > 5000)) throw new Error('Netleştirilecek bilgiler bölümü çok uzun.');
    return { title, jiraUrl, scenarios, questions, reportContext };
  }

  function merge(existing, incoming, createId) {
    const known = new Set(existing.map(fingerprint));
    const added = [];
    for (const scenario of incoming) {
      const key = fingerprint(scenario);
      if (known.has(key)) continue;
      known.add(key);
      added.push({ ...scenario, id: createId(), actual: '', status: 'pending' });
    }
    return { scenarios: [...existing, ...added], added: added.length, skipped: incoming.length - added.length };
  }
  function actionSteps(value) {
    const lines = String(value || '').replace(/\r\n?/g, '\n').split('\n');
    const markers = lines.map(line => line.match(/^(\s*)(?:(\d+)[.)]|[-*+])\s+(.+)$/));
    const indents = markers.filter(Boolean).map(match => match[1].length);
    const indent = indents.length ? Math.min(...indents) : null;
    const result = [];
    let fence = null;
    lines.forEach((line, index) => {
      const code = line.match(/^\s*(`{3,}|~{3,})/);
      if (fence || code) {
        if (result.length) result[result.length - 1].text += `\n${line}`;
        if (!fence) fence = code[1][0]; else if (code?.[1][0] === fence) fence = null;
        return;
      }
      const marker = markers[index];
      if (marker && marker[1].length === indent) {
        result.push({ number: marker[2] ? Number(marker[2]) : result.length + 1, text: marker[3].trim() });
      } else if (line.trim()) {
        if (indent === null) result.push({ number: result.length + 1, text: line.trim() });
        else if (result.length) result[result.length - 1].text += `\n${line.trim()}`;
      }
    });
    const used = new Set();
    return result.map((item, index) => {
      let number = item.number;
      if (!Number.isSafeInteger(number) || number < 1 || used.has(number)) number = index + 1;
      while (used.has(number)) number++;
      used.add(number);
      return { index, number, text: item.text.trim() };
    });
  }
  return { parseMarkdown, merge, fingerprint, statuses, actionSteps };
})();
