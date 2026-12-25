'use strict';

const start = document.getElementById('start');
const stop = document.getElementById('stop');
const status = document.getElementById('status');
const download = document.getElementById('download');
const preview = document.getElementById('preview');
let recorder = null, stream = null, chunks = [], videoUrl = '', downloaded = false;
let processingAbort = null, outputStream = null, processingError = '';
let selection = null;
try { if (typeof location !== 'undefined') selection = JSON.parse(new URLSearchParams(location.search).get('selection')); } catch { /* standalone mode */ }

function update(message, recording) {
  status.textContent = message; start.disabled = recording; stop.disabled = !recording;
}

start.addEventListener('click', async () => {
  start.disabled = true;
  try {
    const selected = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'browser' }, audio: false });
    let next;
    try {
      if (selection) {
        const track = selected.getVideoTracks()[0], settings = track.getSettings();
        const surface = settings.displaySurface;
        if (surface && surface !== 'browser') throw new Error('Lütfen alanı seçtiğin Chrome sekmesini paylaş.');
        if (!globalThis.MediaStreamTrackProcessor || !globalThis.MediaStreamTrackGenerator || !globalThis.OffscreenCanvas || !globalThis.VideoFrame) throw new Error('Bu Chrome sürümü alan videosu kaydını desteklemiyor.');
        const { rect, viewport } = selection;
        if (![rect?.x, rect?.y, rect?.width, rect?.height, viewport?.width, viewport?.height, settings.width, settings.height].every(Number.isFinite)
          || !settings.width || !settings.height || rect.width <= 0 || rect.height <= 0 || viewport.width <= 0 || viewport.height <= 0) throw new Error('Seçilen video alanı okunamadı.');
        const sx = rect.x * settings.width / viewport.width, sy = rect.y * settings.height / viewport.height;
        const sw = rect.width * settings.width / viewport.width, sh = rect.height * settings.height / viewport.height;
        const canvas = new OffscreenCanvas(Math.max(1, Math.round(sw)), Math.max(1, Math.round(sh)));
        const context = canvas.getContext('2d');
        const processor = new MediaStreamTrackProcessor({ track });
        const generator = new MediaStreamTrackGenerator({ kind: 'video' });
        outputStream = new MediaStream([generator]); processingAbort = new AbortController(); processingError = '';
        const signal = processingAbort.signal;
        void processor.readable.pipeThrough(new TransformStream({ transform(frame, controller) {
          try { context.drawImage(frame, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height); controller.enqueue(new VideoFrame(canvas, { timestamp: frame.timestamp })); }
          finally { frame.close(); }
        } }), { signal }).pipeTo(generator.writable, { signal }).catch(error => {
          if (signal.aborted) return;
          processingError = error.message || 'Görüntü işlenemedi';
          if (recorder && recorder.state !== 'inactive') recorder.stop();
        });
      }
      next = new MediaRecorder(outputStream || selected);
    }
    catch (error) { selected.getTracks().forEach(track => track.stop()); throw error; }
    if (videoUrl) { URL.revokeObjectURL(videoUrl); videoUrl = ''; }
    download.hidden = true; preview.hidden = true; preview.removeAttribute('src');
    stream = selected; recorder = next; chunks = [];
    recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
    recorder.addEventListener('error', () => { status.textContent = 'Video kaydı sırasında hata oluştu.'; });
    recorder.addEventListener('stop', async () => {
      processingAbort?.abort(); processingAbort = null;
      outputStream?.getTracks().forEach(track => track.stop()); outputStream = null;
      selected.getTracks().forEach(track => track.stop());
      const blob = new Blob(chunks, { type: recorder.mimeType || 'video/webm' });
      recorder = null; stream = null;
      if (!blob.size) { update('Video kaydı oluşturulamadı. Tekrar deneyin.', false); return; }
      videoUrl = URL.createObjectURL(blob);
      downloaded = false;
      preview.src = videoUrl; preview.hidden = false;
      download.href = videoUrl; download.download = `qa-test-${new Date().toISOString().replace(/[:.]/g, '-')}.webm`; download.hidden = false;
      update('Video hazırlanıyor…', false);
      start.disabled = true;
      if (processingError) {
        update(`Kayıt tamamlanamadı: ${processingError}. Oluşan videoyu aşağıdan indirebilirsin.`, false); start.disabled = true;
      } else if (selection?.target?.stepId) {
        const id = crypto.randomUUID();
        try {
          await QAVideoStore.put(id, blob);
          const response = await chrome.runtime.sendMessage({ type: 'ATTACH_STEP_VIDEO', target: selection.target,
            video: { id, mimeType: blob.type, size: blob.size, createdAt: Date.now() } });
          if (!response?.success) throw new Error(response?.error || 'Video adıma eklenemedi.');
          update('Video seçili adıma eklendi. İstersen ayrıca indirebilirsin.', false);
          downloaded = true; start.disabled = false;
        } catch (error) {
          await QAVideoStore.remove(id).catch(() => {});
          update(`Video adıma eklenemedi: ${error.message} Kaydı aşağıdan indirebilirsin.`, false);
          start.disabled = true;
        }
      } else { update('Kayıt hazır. Videoyu indirerek saklayabilirsin.', false); start.disabled = true; }
    });
    selected.getVideoTracks()[0].addEventListener('ended', () => { if (recorder?.state !== 'inactive') recorder?.stop(); });
    recorder.start(1000);
    update('Kayıt devam ediyor. Teste dönebilirsin; bitince bu sekmeden kaydı durdur.', true);
  } catch (error) {
    processingAbort?.abort(); processingAbort = null;
    outputStream?.getTracks().forEach(track => track.stop()); outputStream = null;
    stream?.getTracks().forEach(track => track.stop()); stream = null; recorder = null;
    update(error?.name === 'NotAllowedError' ? 'Ekran seçimi iptal edildi. Hazır olduğunda tekrar deneyebilirsin.' : `Kayıt başlatılamadı: ${error.message}`, false);
  }
});

stop.addEventListener('click', () => {
  if (recorder && recorder.state !== 'inactive') { stop.disabled = true; status.textContent = 'Video hazırlanıyor…'; recorder.stop(); }
});

download.addEventListener('click', () => { downloaded = true; start.disabled = false; });
window.addEventListener('beforeunload', event => {
  if ((recorder && recorder.state !== 'inactive') || (videoUrl && !downloaded)) { event.preventDefault(); event.returnValue = ''; }
});
