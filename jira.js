// Shared by the service worker and panel. No credentials are stored.
globalThis.QAJira = (() => {
  function parseIssue(input) {
    let url;
    try { url = new URL(input); }
    catch { throw new Error('Geçerli bir Jira iş bağlantısı girin.'); }
    const key = url.pathname.match(/^(?:\/jira)?\/browse\/([A-Z][A-Z0-9_]*-\d+)\/?$/i)?.[1]
      || url.searchParams.get('selectedIssue');
    if (url.protocol !== 'https:' || !/^[a-z0-9-]+\.atlassian\.net$/.test(url.hostname)
      || url.username || url.password || url.port || !/^[A-Z][A-Z0-9_]*-\d+$/i.test(key || '')) {
      throw new Error('https://sirket.atlassian.net/browse/PROJE-123 biçiminde bir Jira Cloud iş bağlantısı girin.');
    }
    return { origin: url.origin, key: key.toUpperCase(), url: `${url.origin}/browse/${key.toUpperCase()}` };
  }

  function escapeWiki(value) {
    return String(value || '').replace(/([\\{}\[\]!*_#|~^+\-])/g, '\\$1');
  }

  function evidenceGroups(steps, scenarios = []) {
    // Keep the original order and number evidence locally within each scenario.
    const evidence = steps.map((step, index) => ({ step, index }));
    const scenarioIds = new Set(scenarios.map(s => s.id));
    const groups = scenarios.map((scenario, index) => ({
      scenario, index, evidence: evidence.filter(({ step }) => step.scenarioId === scenario.id),
    }));
    const general = evidence.filter(({ step }) => !scenarioIds.has(step.scenarioId));
    if (general.length) groups.push({ scenario: null, evidence: general });
    return groups;
  }

  function stepLabel(step, index = 0) {
    return (typeof step.stepLabel === 'string' && step.stepLabel.trim()) || `Adım ${index + 1}`;
  }

  function stepImages(step) {
    const images = typeof step.dataUrl === 'string' && step.dataUrl.trim() ? [{ id: 'primary', dataUrl: step.dataUrl }] : [];
    return images.concat((Array.isArray(step.extraImages) ? step.extraImages : []).filter(image => image && typeof image.dataUrl === 'string' && image.dataUrl.trim()));
  }

  function commentGroups(steps, scenarios = []) {
    return evidenceGroups(steps, scenarios).filter(group => group.scenario || group.evidence.some(({ step }) =>
      (typeof step.description === 'string' && step.description.trim()) || stepImages(step).length || (Array.isArray(step.videos) && step.videos.length)));
  }

  const statusCodes = { passed: 'GEÇTİ', failed: 'KALDI', blocked: 'BLOKE', pending: 'ÇALIŞTIRILMADI' };
  const statusColors = { passed: '#00875a', failed: '#de350b' };
  function testSummary(scenarios) {
    const passed = scenarios.filter(s => s.status === 'passed').length;
    const status = scenarios.some(s => s.status === 'failed') ? 'FAILED'
      : scenarios.some(s => s.status === 'blocked') ? 'BLOCKED'
      : !scenarios.length || passed < scenarios.length ? 'NOT RUN' : 'PASSED';
    const emoji = { FAILED: '❌', BLOCKED: '⛔', 'NOT RUN': '⏳', PASSED: '✅' }[status];
    const label = { FAILED: 'KALDI', BLOCKED: 'BLOKE', 'NOT RUN': 'ÇALIŞTIRILMADI', PASSED: 'GEÇTİ' }[status];
    return { passed, total: scenarios.length, status, heading: `QA Test Sonucu: ${emoji} ${label} (${passed}/${scenarios.length} Geçti)` };
  }

  function actualResult(scenario, steps = [], issueUrl = null) {
    const manual = typeof scenario.actual === 'string' ? scenario.actual.trim() : '';
    if (scenario.actualMode === 'manual' || (scenario.actualMode !== 'steps' && manual)) return manual;
    if (!scenario.id) return '';
    return stepDescriptions(steps.filter(step => step.scenarioId === scenario.id
      && (issueUrl === null || !step.issueUrl || step.issueUrl === issueUrl)));
  }

  function stepDescriptions(steps) {
    return steps
      .map(step => typeof step.description === 'string' ? step.description.replace(/\r\n?/g, '\n').trim() : '')
      .filter(Boolean).map(text => `- ${text.replace(/\n/g, '\n  ')}`).join('\n');
  }

  function generalActualResult(steps = [], scenarios = [], issueUrl = null, result = {}) {
    if (result.actualMode === 'manual') return typeof result.actual === 'string' ? result.actual.trim() : '';
    const group = evidenceGroups(steps.filter(step => issueUrl === null || !step.issueUrl || step.issueUrl === issueUrl), scenarios)
      .find(group => !group.scenario);
    return stepDescriptions((group?.evidence || []).map(({ step }) => step));
  }

  function resultItems(value) {
    const items = [];
    for (const line of value.split('\n')) {
      const bullet = line.match(/^[-•]\s+(.+)$/);
      if (bullet) items.push(bullet[1]);
      else if (items.length && (!line.trim() || /^\s+/.test(line))) items[items.length - 1] += `\n${line.trimStart()}`;
      else return null;
    }
    return items.length ? items : null;
  }

  function summaryFields(scenario, steps = [], issueUrl = null) {
    return [
      ['Beklenen', scenario.expected || 'Belirtilmedi'],
      ['Gerçekleşen Sonuç', actualResult(scenario, steps, issueUrl) || (scenario.status === 'pending' || !statusCodes[scenario.status] ? 'Çalıştırılmadı' : 'Girilmedi')],
    ];
  }

  function bugLink(value, issueUrl = '') {
    const text = String(value || '').trim();
    if (!text) return null;
    try {
      const issue = /^https:/i.test(text) ? parseIssue(text)
        : parseIssue(`${parseIssue(issueUrl).origin}/browse/${text.replace(/^\[|\]$/g, '')}`);
      return { text: issue.key, url: issue.url };
    } catch { return { text, url: '' }; }
  }

  function buildComment(title, steps, filenames, id, scenarios = [], reportContext = {}, issueUrl = '', generalResult = {}) {
    const summary = testSummary(scenarios);
    const contextFields = [['Ortam', reportContext.environment], ['Tarayıcı / Sistem', reportContext.browserSystem], ['Test Verisi', reportContext.testData]];
    return [`h3. ${summary.heading}`, `*${escapeWiki(title)}*`, '',
      ...contextFields.map(([label, value]) => `* *${label}:* ${escapeWiki(value || 'Belirtilmedi')}`), '',
      'h4. 📋 Senaryo Durumları', '',
      ...commentGroups(steps, scenarios).flatMap(({ scenario: s }) => {
        const bug = s && bugLink(s.bugRef, issueUrl);
        const fields = s ? summaryFields(s, steps, issueUrl)
          : [['Gerçekleşen Sonuç', generalActualResult(steps, scenarios, issueUrl, generalResult) || 'Girilmedi']];
        return [
          s ? `* *${escapeWiki(`[${statusCodes[s.status] || statusCodes.pending}] ${s.title}`)}*` : '* *Genel test adımları*',
          ...fields.flatMap(([label, value]) => {
            const items = label === 'Gerçekleşen Sonuç' && resultItems(value);
            return items ? [`** *${label}:*`, ...items.map(item => `*** ${escapeWiki(item)}`)]
              : [`** *${label}:* ${escapeWiki(value)}`];
          }),
          ...(s && typeof s.diagnosticsText === 'string' && s.diagnosticsText.trim() ? [`** *Teknik kayıtlar:*`, ...s.diagnosticsText.trim().split('\n').filter(Boolean).map(line => `*** ${escapeWiki(line)}`)] : []),
          ...(bug ? [`** *İlgili Bug:* ${bug.url ? `[${escapeWiki(bug.text)}|${bug.url}]` : escapeWiki(bug.text)}`] : []), '',
        ];
      }),
      '*Kanıt:*', ...(filenames || []).filter(item => item && typeof item === 'object' && /^https:\/\/[a-z0-9-]+\.atlassian\.net\/rest\/api\/3\/attachment\/content\/\d+$/.test(item.url)).map(item => `[${escapeWiki(item.filename)}|${item.url}]`), '', `Cosmic gönderim: ${id}`].join('\n');
  }

  function commentParts(body, id) {
    // A conservative per-comment budget leaves room for Jira's formatting overhead.
    if (body.length <= 30000) return [body];
    const marker = `Cosmic gönderim: ${id}`;
    let remaining = body.slice(0, -marker.length).trimEnd();
    const chunks = [];
    while (remaining.length) {
      let cut = Math.min(29000, remaining.length);
      if (cut < remaining.length) {
        const newline = remaining.lastIndexOf('\n', cut);
        if (newline > 14500) cut = newline + 1;
        // Avoid cutting a UTF-16 surrogate pair on unusually long individual lines.
        if (/[\uD800-\uDBFF]/.test(remaining[cut - 1])) cut--;
      }
      chunks.push(remaining.slice(0, cut)); remaining = remaining.slice(cut);
    }
    return chunks.map((chunk, index) => `Test sonuçları — Bölüm ${index + 1}/${chunks.length}\n\n${chunk}\n\n${marker}:part:${index + 1}/${chunks.length}`);
  }

  function documentText(node) {
    if (node?.type === 'text') return node.text || '';
    if (node?.type === 'hardBreak') return '\n';
    return (node?.content || []).map(documentText).join(['paragraph', 'heading'].includes(node?.type) ? '' : '\n');
  }

  function boldCommentLabels(document, title = '') {
    const body = JSON.parse(JSON.stringify(document));
    const counts = {};
    let titleCount = 0;
    let changed = false;
    function visit(node, topLevel = false) {
      if (['paragraph', 'heading'].includes(node.type) && Array.isArray(node.content)) {
        const text = node.content.map(child => child.type === 'text' ? child.text : child.type === 'hardBreak' ? '\n' : '\uFFFC').join('');
        const ranges = [...text.matchAll(/^[ \t]*(Durum:|Test adımları:|Beklenen sonuç:|Gerçekleşen sonuç:|Gerçekleşen Sonuç:|Beklenen:|Ortam:|Tarayıcı \/ Sistem:|Test Verisi:|Kanıt:|İlgili Bug:)/gm)].map(match => {
          counts[match[1]] = (counts[match[1]] || 0) + 1;
          return [match.index + match[0].length - match[1].length, match.index + match[0].length];
        });
        if (title && topLevel && text === title) {
          ranges.push([0, text.length]);
          titleCount++;
        }
        let position = 0;
        node.content = node.content.flatMap(child => {
          const start = position;
          position += child.type === 'text' ? child.text.length : 1;
          if (child.type !== 'text' || child.marks?.some(mark => mark.type === 'strong')) return [child];
          const cuts = new Set([start, position]);
          for (const [from, to] of ranges) {
            if (from < position && to > start) { cuts.add(Math.max(start, from)); cuts.add(Math.min(position, to)); }
          }
          const points = [...cuts].sort((a, b) => a - b);
          return points.slice(0, -1).map((from, index) => {
            const to = points[index + 1];
            const piece = { ...child, text: child.text.slice(from - start, to - start) };
            if (ranges.some(([left, right]) => from >= left && to <= right)) {
              piece.marks = [...(child.marks || []), { type: 'strong' }]; changed = true;
            }
            return piece;
          });
        });
      } else if (node.type !== 'codeBlock') (node.content || []).forEach(child => visit(child, node.type === 'doc'));
    }
    visit(body);
    return { body, changed, counts, titleCount };
  }

  function colorScenarioStatuses(document) {
    const body = JSON.parse(JSON.stringify(document));
    const counts = { GEÇTİ: 0, KALDI: 0 };
    let changed = false;
    function visit(node, depth = 0, parent = '') {
      if (node.type === 'bulletList' || node.type === 'orderedList') depth++;
      if (node.type === 'paragraph' && parent === 'listItem' && depth === 1) {
        const text = (node.content || []).map(child => child.type === 'text' ? child.text : '\uFFFC').join('');
        const match = text.match(/^[ \t]*\[(GEÇTİ|KALDI)\](?=\s|$)/);
        if (!match) return;
        const from = match[0].indexOf('['), to = match[0].length;
        const color = match[1] === 'GEÇTİ' ? statusColors.passed : statusColors.failed;
        counts[match[1]]++;
        let position = 0;
        node.content = node.content.flatMap(child => {
          const start = position; position += child.type === 'text' ? child.text.length : 1;
          if (child.type !== 'text' || position <= from || start >= to) return [child];
          const left = Math.max(start, from), right = Math.min(position, to);
          const pieces = [];
          if (left > start) pieces.push({ ...child, text: child.text.slice(0, left - start) });
          const marks = child.marks || [];
          const correct = marks.some(mark => mark.type === 'textColor' && mark.attrs?.color?.toLowerCase() === color)
            && !marks.some(mark => ['code', 'link'].includes(mark.type));
          const piece = { ...child, text: child.text.slice(left - start, right - start) };
          if (!correct) {
            piece.marks = [...marks.filter(mark => !['textColor', 'code', 'link'].includes(mark.type)), { type: 'textColor', attrs: { color } }];
            changed = true;
          }
          pieces.push(piece);
          if (right < position) pieces.push({ ...child, text: child.text.slice(right - start) });
          return pieces;
        });
      } else if (node.type !== 'codeBlock') (node.content || []).forEach(child => visit(child, depth, node.type));
    }
    visit(body);
    return { body, changed, counts };
  }

  function sameCommentBody(current, expected) {
    if (current.trimEnd() === expected.trimEnd()) return true;
    // Jira v2 can reserialize ADF colors into wiki macros and split bold runs.
    const plain = value => value.replace(/(?<!\\)\{color(?::[^}\r\n]+)?\}/gi, '')
      .replace(/(?<!\\)\*/g, '').split('\n').map(line => line.replace(/[ \t]+/g, ' ').trim()).join('\n').trim();
    return /(?<!\\)\{color:/i.test(current) && plain(current) === plain(expected);
  }

  async function verifyComment(base, commentId, expectedBody, marker, request, progress, title) {
    const path = `${base.replace('/api/2/', '/api/3/')}/comment/${encodeURIComponent(commentId)}`;
    const expectedTitle = title && expectedBody.split('\n').includes(`*${escapeWiki(title)}*`) ? title : '';
    const read = async () => {
      const comment = await request(path, 'GET');
      if (String(comment?.id) !== String(commentId) || comment?.body?.type !== 'doc' || comment.body.version !== 1
        || !documentText(comment.body).trimEnd().endsWith(marker)) throw new Error('Jira yorumunun kaydı doğrulanamadı.');
      const result = boldCommentLabels(comment.body, expectedTitle);
      if (expectedTitle && !result.titleCount) throw new Error('Jira yorumundaki test başlığı doğrulanamadı.');
      const colors = colorScenarioStatuses(result.body);
      const expectedCounts = {};
      for (const match of expectedBody.matchAll(/^(?:\*{1,2} )?\*(Durum:|Test adımları:|Beklenen sonuç:|Gerçekleşen sonuç:|Gerçekleşen Sonuç:|Beklenen:|Ortam:|Tarayıcı \/ Sistem:|Test Verisi:|Kanıt:|İlgili Bug:)\*/gm)) {
        expectedCounts[match[1]] = (expectedCounts[match[1]] || 0) + 1;
      }
      if (Object.entries(expectedCounts).some(([label, count]) => (result.counts[label] || 0) < count)) {
        throw new Error('Jira yorumundaki alan başlıkları doğrulanamadı.');
      }
      for (const label of ['GEÇTİ', 'KALDI']) {
        const expected = expectedBody.split('\n').filter(line => line.startsWith(`* *\\[${label}\\] `)).length;
        if (colors.counts[label] < expected) throw new Error('Jira senaryo durumlarının renkleri doğrulanamadı.');
      }
      return { body: colors.body, changed: result.changed || colors.changed };
    };
    const result = await read();
    if (!result.changed) return false;
    progress('Jira yorumunun başlıkları ve durum renkleri kaydediliyor…');
    // Use Jira's returned document so attachment media IDs and other formatting stay intact.
    await request(path, 'PUT', { body: result.body });
    if ((await read()).changed) throw new Error('Yorum kaydedildi ancak Jira kalın başlık biçimini veya durum renklerini korumadı.');
    return true;
  }

  // Executed inside an already-open Jira tab so Jira's own login session is used.
  async function requestInTab(origin, path, method, payload) {
    if (location.origin !== origin || !/^\/rest\/api\/[23]\//.test(path)) {
      return { ok: false, error: 'Jira sekmesi değişti. İş bağlantısını yeniden açın.' };
    }
    try {
      const headers = { Accept: 'application/json' };
      let body;
      if (payload?._attachment) {
        const item = payload._attachment;
        const binary = atob(item.base64), bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        body = new FormData(); body.append('file', new Blob([bytes], { type: item.mimeType }), item.filename);
        headers['X-Atlassian-Token'] = 'no-check';
      } else if (payload) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(payload);
      }
      const response = await fetch(path, {
        method, headers, body, credentials: 'same-origin', redirect: 'error',
        signal: AbortSignal.timeout(payload?._attachment ? 300000 : 25000),
      });
      const text = await response.text();
      let data;
      try { data = JSON.parse(text); } catch { /* login HTML is not an API response */ }
      if (!response.ok || !data) {
        const isComment = /\/comment(?:\/|$)/.test(path);
        const errors = {
          401: 'Jira sekmesinde oturum açıp tekrar deneyin.',
          403: isComment ? (method === 'PUT' ? 'Bu yorumu düzenleme yetkiniz yok.' : 'Bu işte yorum yazma yetkiniz yok.') : 'Bu işlem için Jira yetkiniz yok.',
          404: 'Jira işi bulunamadı veya bu işi görme yetkiniz yok.',
          413: payload?._attachment ? 'Video dosyası Jira ek boyutu sınırını aşıyor.' : 'Yorum içeriği Jira boyut sınırını aşıyor.',
          429: 'Jira istek sınırına ulaşıldı. Bir süre sonra tekrar deneyin.',
        };
        const details = [
          ...(Array.isArray(data?.errorMessages) ? data.errorMessages : []),
          ...Object.entries(data?.errors || {}).map(([field, value]) => `${field}: ${value}`),
          ...(typeof data?.message === 'string' ? [data.message] : []),
        ].filter(value => typeof value === 'string').join(' · ').slice(0, 1500);
        return { ok: false, status: response.status,
          error: `${errors[response.status] || 'Jira isteği reddedildi.'} (HTTP ${response.status})${details ? ' ' + details : ''}` };
      }
      return { ok: true, data };
    } catch {
      return { ok: false, error: 'Jira bağlantısı kesildi veya zaman aşımına uğradı. Gönderim tamamlanmış olabilir; tekrar denemede kontrol edilecek.' };
    }
  }

  async function submit({ issueUrl, title, steps, id, scenarios = [], reportContext = {}, generalResult = {}, attachment = null, attachments = null }, request, progress = () => {}) {
    const issue = parseIssue(issueUrl);
    if (!/^[a-f0-9-]{36}$/.test(id || '') || !Array.isArray(steps) || !Array.isArray(scenarios) || !commentGroups(steps, scenarios).length) {
      throw new Error('Gönderilecek test sonuçlarını kontrol edin.');
    }
    const base = `/rest/api/2/issue/${issue.key}`;
    const evidence = [], files = attachments || (attachment ? [attachment] : []);
    if (!Array.isArray(files)) throw new Error('Rapor ekleri geçersiz. Yorum gönderilmedi.');
    if (files.length) {
      if (files.some(file => typeof file?.filename !== 'string' || !file.filename.includes(id) || !Number.isSafeInteger(file.size) || file.size <= 0 || typeof file.base64 !== 'string')) throw new Error('Rapor eki geçersiz. Yorum gönderilmedi.');
      progress('Rapor ekleri kontrol ediliyor…');
      const issueData = await request(`${base}?fields=attachment`, 'GET');
      if (!Array.isArray(issueData.fields?.attachment)) throw new Error('Jira ekleri doğrulanamadı. Yorum gönderilmedi.');
      const found = files.map(file => issueData.fields.attachment.find(item => item.filename === file.filename && item.size === file.size));
      if (found.some(item => !item)) {
        const permissions = await request(`/rest/api/2/mypermissions?issueKey=${issue.key}&permissions=ADD_COMMENTS,CREATE_ATTACHMENTS`, 'GET');
        if (!permissions.permissions?.ADD_COMMENTS?.havePermission || !permissions.permissions?.CREATE_ATTACHMENTS?.havePermission) throw new Error('Jira yorum yazma veya ek oluşturma yetkiniz yok. Yorum gönderilmedi.');
        const meta = await request('/rest/api/2/attachment/meta', 'GET');
        if (!meta.enabled) throw new Error('Jira ek yüklemeleri etkin değil. Yorum gönderilmedi.');
        if (Number.isFinite(meta.uploadLimit) && files.some((file, index) => !found[index] && file.size > meta.uploadLimit)) throw new Error('Rapor veya video dosyası Jira ek boyutu sınırını aşıyor. Yorum gönderilmedi.');
      }
      for (const [index, file] of files.entries()) {
        let uploaded = found[index];
        if (!uploaded) {
          progress(`Ek Jira’ya yükleniyor: ${file.filename}`);
          const result = await request(`${base}/attachments`, 'POST', { _attachment: file });
          uploaded = Array.isArray(result) && result.find(item => item.filename === file.filename && item.size === file.size);
        }
        if (!/^\d+$/.test(String(uploaded?.id || ''))) throw new Error('Rapor eki doğrulanamadı. Yeniden denemeden önce Jira eklerini kontrol edin.');
        evidence.push({ filename: file.filename, url: `${issue.origin}/rest/api/3/attachment/content/${uploaded.id}` });
      }
    }
    const parts = commentParts(buildComment(title, steps, evidence, id, scenarios, reportContext, issue.url, generalResult), id);
    progress('Mevcut yorumlar kontrol ediliyor…');
    const marker = `Cosmic gönderim: ${id}`;
    const foundParts = new Map();
    let existingSingle = null;
    // Reconcile ambiguous comment timeouts before posting again.
    for (let startAt = 0; ; ) {
      const page = await request(`${base}/comment?startAt=${startAt}&maxResults=100`, 'GET');
      if (!Array.isArray(page.comments) || !Number.isFinite(page.total)) throw new Error('Jira yorum listesi doğrulanamadı. Yorum gönderilmedi.');
      const existing = page.comments.find(c => typeof c.body === 'string' && c.body.trimEnd().endsWith(marker));
      if (existing) existingSingle = existing;
      page.comments.forEach(comment => {
        if (typeof comment.body !== 'string') return;
        for (let index = 0; index < parts.length; index++) {
          if (comment.body.trimEnd().endsWith(`${marker}:part:${index + 1}/${parts.length}`)) foundParts.set(index, comment);
        }
        const previous = comment.body.trimEnd().match(/Cosmic gönderim: ([a-f0-9-]{36}):part:\d+\/(\d+)$/);
        if (previous?.[1] === id && Number(previous[2]) !== parts.length) throw new Error('Önceki raporun bölüm sayısı değişmiş. Eski yorumlar korundu; sonuçları yeni gönderim olarak hazırlayın.');
      });
      startAt += page.comments.length;
      if (startAt >= page.total) break;
      if (!page.comments.length) throw new Error('Jira yorumları kontrol edilemedi. Tekrar deneyin.');
    }
    if (existingSingle) foundParts.set(0, existingSingle);
    if (foundParts.size < parts.length) {
      progress('Jira yorum yazma yetkisi kontrol ediliyor…');
      const permissions = await request(`/rest/api/2/mypermissions?issueKey=${issue.key}&permissions=ADD_COMMENTS`, 'GET');
      if (permissions.permissions?.ADD_COMMENTS?.havePermission !== true) throw new Error('Bu işte yorum yazma (Add comments) yetkiniz yok. Yorum gönderilmedi.');
    }
    const complete = foundParts.size === parts.length;
    let firstComment = foundParts.get(0)?.id, updated = false;
    for (let index = 0; index < parts.length; index++) {
      progress(`Jira yorumu gönderiliyor${parts.length > 1 ? `: ${index + 1}/${parts.length}` : '…'}`);
      try {
        let comment = foundParts.get(index);
        if (comment && !comment.id) throw new Error('Mevcut Jira yorumunun kimliği doğrulanamadı.');
        if (comment && !sameCommentBody(comment.body, parts[index])) {
          progress('Mevcut Jira yorumu güncel rapor biçimine getiriliyor…');
          await request(`${base}/comment/${encodeURIComponent(comment.id)}`, 'PUT', { body: parts[index] });
          updated = true;
        } else if (!comment) comment = await request(`${base}/comment`, 'POST', { body: parts[index] });
        if (!comment.id) throw new Error('Jira yorum kimliği döndürmedi.');
        progress('Yorumun Jira’ya kaydedildiği doğrulanıyor…');
        const expectedMarker = parts.length === 1 ? marker : `${marker}:part:${index + 1}/${parts.length}`;
        updated = await verifyComment(base, comment.id, parts[index], expectedMarker, request, progress, title) || updated;
        firstComment ||= comment.id;
      } catch (error) {
        throw new Error(`Yorum gönderimi tamamlanamadı: ${error.message} Tekrar denemede mevcut yorumlar kontrol edilir.`);
      }
    }
    return { key: issue.key, commentId: firstComment, commentCount: parts.length, updated, alreadySent: complete && !updated };
  }


  return { parseIssue, evidenceGroups, commentGroups, stepImages, stepLabel, statusCodes, statusColors, testSummary, actualResult, generalActualResult, summaryFields, bugLink, buildComment, commentParts, documentText, boldCommentLabels, colorScenarioStatuses, requestInTab, submit };
})();
