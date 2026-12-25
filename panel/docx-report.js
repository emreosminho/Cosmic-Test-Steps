'use strict';

// WordprocessingML is packaged locally; no report content leaves the browser.
globalThis.QADocxReport = (() => {
  const xml = value => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  const text = value => String(value ?? '').replace(/\r\n?/g, '\n').split('\n').map((line, index) => `${index ? '<w:br/>' : ''}<w:t xml:space="preserve">${xml(line)}</w:t>`).join('');
  const run = (value, options = {}) => `<w:r><w:rPr>${options.bold ? '<w:b/>' : ''}${options.color ? `<w:color w:val="${options.color}"/>` : ''}${options.size ? `<w:sz w:val="${options.size}"/>` : ''}</w:rPr>${text(value)}</w:r>`;
  const paragraph = (contents, options = {}) => `<w:p><w:pPr>${options.keepNext ? '<w:keepNext/>' : ''}<w:keepLines/>${options.shade ? `<w:shd w:fill="${options.shade}"/>` : ''}<w:spacing w:before="${options.before || 0}" w:after="${options.after ?? 100}"/></w:pPr>${contents}</w:p>`;
  const field = (label, value) => paragraph(run(`${label}: `, { bold: true }) + run(value || 'Girilmedi'), { after: 100 });
  const heading = value => paragraph(run(value, { bold: true, size: 28, color: '2A2520' }), { keepNext: true, before: 220, after: 120 });
  const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const file = (name, content, type = 'application/xml') => ({ name, blob: new Blob([content], { type }) });

  async function imageFile(dataUrl, number) {
    const match = /^data:image\/(png|jpe?g);base64,([\s\S]+)$/i.exec(dataUrl || '');
    if (!match) throw new Error('Rapordaki bir ekran görüntüsü desteklenmiyor.');
    let bytes;
    try { const binary = atob(match[2]); bytes = Uint8Array.from(binary, char => char.charCodeAt(0)); }
    catch { throw new Error('Rapordaki bir ekran görüntüsü okunamadı.'); }
    const extension = match[1].toLowerCase() === 'png' ? 'png' : 'jpeg';
    const blob = new Blob([bytes], { type: `image/${extension}` });
    let bitmap;
    try { bitmap = await createImageBitmap(blob); }
    catch { throw new Error('Rapordaki bir ekran görüntüsü açılamadı.'); }
    const width = bitmap.width, height = bitmap.height; bitmap.close();
    if (!width || !height) throw new Error('Ekran görüntüsünün boyutu okunamadı.');
    // Keep a normal screenshot and its text together on an A4 page.
    const scale = Math.min(1, 6.5 * 914400 / (width * 9525), 5.5 * 914400 / (height * 9525));
    return { name: `image${number}.${extension}`, blob, cx: Math.max(1, Math.round(width * 9525 * scale)), cy: Math.max(1, Math.round(height * 9525 * scale)) };
  }

  function drawing(image, number, label) {
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${image.cx}" cy="${image.cy}"/><wp:docPr id="${number}" name="Ekran görüntüsü ${number}" descr="${xml(label)}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${number}" name="${xml(image.name)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId${number}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${image.cx}" cy="${image.cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  }

  async function create({ title, issueSteps, scenarios, context, issueUrl = '', date = new Date() }) {
    const images = [], body = [];
    const summary = QAJira.testSummary(scenarios);
    body.push(paragraph(run(title, { bold: true, color: 'FFFFFF', size: 32 }), { shade: '2A2520', keepNext: true, after: 80 }));
    body.push(paragraph(run(`Tarih: ${date.toLocaleDateString('tr-TR')}   Senaryo: ${scenarios.length}   Ekran görüntüsü: ${issueSteps.reduce((n, step) => n + QAJira.stepImages(step).length, 0)}`, { size: 20, color: '6E625A' }), { after: 180 }));
    body.push(paragraph(run(summary.heading, { bold: true })), field('Ortam', context.environment || 'Belirtilmedi'), field('Tarayıcı / Sistem', context.browserSystem || 'Belirtilmedi'), field('Test Verisi', context.testData || 'Belirtilmedi'));
    if (issueUrl) body.push(field('Jira işi', issueUrl));
    for (const group of QAJira.evidenceGroups(issueSteps, scenarios)) {
      const s = group.scenario;
      body.push(heading(s ? `Senaryo ${group.index + 1}: ${s.title}` : 'Genel test adımları'));
      if (s) {
        body.push(field('Durum', QAScenarioData.statuses[s.status] || 'Çalıştırılmadı'), field('Test adımları', s.actions), field('Beklenen sonuç', s.expected), field('Gerçekleşen sonuç', QAJira.actualResult(s, issueSteps)));
        const bug = QAJira.bugLink(s.bugRef, issueUrl); if (bug) body.push(field('İlgili Bug', bug.text));
      }
      if (!group.evidence.length) body.push(paragraph(run('Bu senaryoya ekran görüntüsü eklenmedi.')));
      for (const [index, { step }] of group.evidence.entries()) {
        const label = QAJira.stepLabel(step, index), photos = QAJira.stepImages(step);
        body.push(paragraph(run(label, { bold: true, color: 'D07E47', size: 24 }), { keepNext: true, shade: 'FAF9F8', before: 140, after: 70 }));
        if (step.description?.trim()) body.push(paragraph(run(step.description), { keepNext: true, after: 70 }));
        if (step.actionText) body.push(paragraph(run('Test adımı: ', { bold: true }) + run(step.actionText), { keepNext: true, after: 80 }));
        if (!photos.length) body.push(paragraph(run('Bu adıma ekran görüntüsü eklenmedi.')));
        for (const photo of photos) {
          const number = images.length + 1, image = await imageFile(photo.dataUrl, number); images.push(image);
          body.push(paragraph(drawing(image, number, label), { after: 100 }));
        }
        if (Array.isArray(step.videos) && step.videos.length) body.push(paragraph(run('Ekran video kaydı ektedir.', { bold: true }), { after: 100 }));
      }
    }
    body.push(paragraph(run('CosmicTestSteps tarafından oluşturuldu.', { color: '9A8A7D', size: 18 }), { before: 200 }));
    const document = `${declaration}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="850" w:right="850" w:bottom="850" w:left="850" w:header="425" w:footer="425" w:gutter="0"/></w:sectPr></w:body></w:document>`;
    const types = `${declaration}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
    const rootRels = `${declaration}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
    const docRels = `${declaration}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${images.map((image, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${xml(image.name)}"/>`).join('')}</Relationships>`;
    const zip = await QAVideoAttachment.zip([file('[Content_Types].xml', types), file('_rels/.rels', rootRels), file('word/document.xml', document), file('word/_rels/document.xml.rels', docRels), ...images.map(image => ({ name: `word/media/${image.name}`, blob: image.blob }))]);
    return new Blob([zip], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  }
  return { create };
})();
