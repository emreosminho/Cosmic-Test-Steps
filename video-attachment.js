'use strict';
globalThis.QAVideoAttachment = (() => {
  function safeName(value) {
    return String(value || 'Genel test adımları').normalize('NFC').replace(/[\\/"%:$?*<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/g, '').slice(0, 100) || 'Test videosu';
  }
  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
    return (crc ^ 0xffffffff) >>> 0;
  }
  async function zip(files) {
    const encoder = new TextEncoder(), parts = [], central = []; let offset = 0;
    for (const file of files) {
      const name = encoder.encode(file.name), data = new Uint8Array(await file.blob.arrayBuffer()), crc = crc32(data);
      if (data.length > 0xffffffff || offset + data.length > 0xffffffff) throw new Error('Videolar ZIP boyut sınırını aşıyor.');
      const local = new Uint8Array(30 + name.length), lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x800, true); lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true); lv.setUint16(26, name.length, true); local.set(name, 30);
      const header = new Uint8Array(46 + name.length), hv = new DataView(header.buffer);
      hv.setUint32(0, 0x02014b50, true); hv.setUint16(4, 20, true); hv.setUint16(6, 20, true); hv.setUint16(8, 0x800, true); hv.setUint32(16, crc, true); hv.setUint32(20, data.length, true); hv.setUint32(24, data.length, true); hv.setUint16(28, name.length, true); hv.setUint32(42, offset, true); header.set(name, 46);
      parts.push(local, data); central.push(header); offset += local.length + data.length;
    }
    if (files.length > 65535) throw new Error('Çok fazla video var.');
    const centralSize = central.reduce((n, item) => n + item.length, 0), end = new Uint8Array(22), ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true); ev.setUint32(12, centralSize, true); ev.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end], { type: 'application/zip' });
  }
  async function fromBlob(blob, filename) {
    const bytes = new Uint8Array(await blob.arrayBuffer()); let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { filename, mimeType: blob.type || 'application/octet-stream', size: blob.size, base64: btoa(binary) };
  }
  async function prepare({ steps, scenarios, title, id }, store) {
    const names = new Set(), files = [];
    for (const group of QAJira.evidenceGroups(steps, scenarios)) {
      for (const { step } of group.evidence) for (const video of step.videos || []) {
        if (!/^[a-f0-9-]{36}$/i.test(video?.id || '')) throw new Error('Video kaydı geçersiz.');
        const blob = await store.get(video.id);
        if (!blob?.size) throw new Error('Bir video bulunamadı. Yorum gönderilmedi; videoyu kontrol edin.');
        const base = safeName(group.scenario?.title), ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
        let name = `${base}.${ext}`, n = 2;
        while (names.has(name.toLocaleLowerCase('tr'))) name = `${base} (${n++}).${ext}`;
        names.add(name.toLocaleLowerCase('tr')); files.push({ name, blob });
      }
    }
    if (!files.length) return null;
    const blob = files.length === 1 ? files[0].blob : await zip(files);
    const base = files.length === 1 ? files[0].name.replace(/\.[^.]+$/, '') : `${safeName(title)} - videolar`;
    const ext = files.length === 1 ? files[0].name.split('.').pop() : 'zip';
    const filename = `${base} - ${id}.${ext}`;
    return fromBlob(blob, filename);
  }
  return { prepare, zip, fromBlob, safeName };
})();
