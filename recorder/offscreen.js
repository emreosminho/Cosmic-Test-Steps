'use strict';

let recorder = null, stream = null, outputStream = null, processing = null, chunks = [], failure = '';
let phase = 'idle', fallbackId = '', fallbackUrl = '', fallbackMessage = '', activeMode = '';

function publish(message, videoId = '', blobUrl = '') {
  void chrome.runtime.sendMessage({ type: 'VIDEO_RECORDING_UPDATE', active: phase !== 'idle', phase, mode: activeMode, message, videoId, blobUrl }).catch(() => {});
}
function cleanup() {
  processing?.abort(); processing = null;
  outputStream?.getTracks().forEach(track => track.stop()); outputStream = null;
  stream?.getTracks().forEach(track => track.stop()); stream = null;
}
async function begin({ streamId, source, selection }) {
  if (phase !== 'idle') throw new Error('Önce devam eden video kaydını durdurun.');
  if (fallbackId || fallbackUrl) throw new Error('Önce önceki videoyu indirin. Gerekirse test sekmesini yenileyerek videoyu açın.');
  const { rect, viewport, target } = selection || {};
  const fullScreen = selection?.mode === 'screen';
  if (!target?.stepId || (fullScreen && source !== 'display') || (!fullScreen && (!rect || !viewport || ![rect.x, rect.y, rect.width, rect.height, viewport.width, viewport.height].every(Number.isFinite)
    || rect.x < 0 || rect.y < 0 || rect.width < 8 || rect.height < 8 || viewport.width <= 0 || viewport.height <= 0
    || rect.x + rect.width > viewport.width || rect.y + rect.height > viewport.height))) throw new Error('Seçili adım veya video alanı geçersiz.');
  phase = 'starting'; activeMode = fullScreen ? 'screen' : 'region'; failure = ''; chunks = [];
  try {
    stream = source === 'display'
      ? await navigator.mediaDevices.getDisplayMedia({ audio: false, video: { displaySurface: fullScreen ? 'monitor' : 'browser' } })
      : await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: { chromeMediaSource: source, chromeMediaSourceId: streamId } } });
    const track = stream.getVideoTracks()[0], settings = track.getSettings();
    if (source === 'display' && fullScreen && settings.displaySurface === 'browser') throw new Error('Adres çubuğunun görünmesi için ekranınızı veya Chrome penceresini paylaşın.');
    if (source === 'display' && !fullScreen && settings.displaySurface !== 'browser') throw new Error('Alan kaydı için alanı seçtiğiniz Chrome sekmesini paylaşın.');
    if (!fullScreen) {
    if (!settings.width || !settings.height) throw new Error('Video boyutu okunamadı.');
    if (!globalThis.MediaStreamTrackProcessor || !globalThis.MediaStreamTrackGenerator || !globalThis.OffscreenCanvas || !globalThis.VideoFrame) throw new Error('Bu Chrome sürümü alan videosu kaydını desteklemiyor.');
    const sx = rect.x * settings.width / viewport.width, sy = rect.y * settings.height / viewport.height;
    const sw = rect.width * settings.width / viewport.width, sh = rect.height * settings.height / viewport.height;
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(sw)), Math.max(1, Math.round(sh)));
    const context = canvas.getContext('2d'), processor = new MediaStreamTrackProcessor({ track });
    const generator = new MediaStreamTrackGenerator({ kind: 'video' });
    outputStream = new MediaStream([generator]); processing = new AbortController();
    const signal = processing.signal;
    void processor.readable.pipeThrough(new TransformStream({ transform(frame, controller) {
      try { context.drawImage(frame, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height); controller.enqueue(new VideoFrame(canvas, { timestamp: frame.timestamp })); }
      finally { frame.close(); }
    } }), { signal }).pipeTo(generator.writable, { signal }).catch(error => {
      if (signal.aborted) return;
      failure = error.message || 'Görüntü işlenemedi';
      if (recorder && recorder.state !== 'inactive') recorder.stop();
    });
    }
    recorder = new MediaRecorder(outputStream || stream);
    recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
    recorder.addEventListener('error', event => { failure = event.error?.message || 'Video kaydı sırasında hata oluştu.'; });
    recorder.addEventListener('stop', async () => {
      phase = 'saving'; publish('Video kaydediliyor…');
      const blob = new Blob(chunks, { type: recorder.mimeType || 'video/webm' });
      cleanup(); recorder = null; chunks = [];
      if (!blob.size) { phase = 'idle'; publish('Video kaydı oluşturulamadı.'); return; }
      const id = crypto.randomUUID();
      let saved = false;
      try {
        await QAVideoStore.put(id, blob);
        saved = true;
        if (failure) throw new Error(`Kayıt tamamlanamadı: ${failure}`);
        const response = await chrome.runtime.sendMessage({ type: 'ATTACH_STEP_VIDEO', target, video: { id, mimeType: blob.type, size: blob.size, createdAt: Date.now() } });
        if (!response?.success) throw new Error(response?.error || 'Video adıma eklenemedi.');
        phase = 'idle'; publish('Video seçili adıma eklendi.');
      } catch (error) {
        fallbackId = saved ? id : '';
        fallbackUrl = saved ? '' : URL.createObjectURL(blob);
        fallbackMessage = `Video adıma eklenemedi: ${error.message}. Videoyu indirerek saklayabilirsin.`;
        phase = 'idle'; publish(fallbackMessage, fallbackId, fallbackUrl);
      }
    });
    track.addEventListener('ended', () => { if (recorder && recorder.state !== 'inactive') recorder.stop(); });
    recorder.start(1000); phase = 'recording'; publish('Video kaydı devam ediyor.');
    return { success: true, active: true, phase };
  } catch (error) { cleanup(); recorder = null; phase = 'idle'; throw error; }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.destination !== 'qa-offscreen-recorder') return;
  if (message.type === 'OFFSCREEN_VIDEO_STATUS') { sendResponse({ success: true, active: phase !== 'idle', phase, mode: activeMode, videoId: fallbackId, blobUrl: fallbackUrl, message: fallbackMessage }); return; }
  if (message.type === 'OFFSCREEN_VIDEO_ACK') {
    const id = fallbackId; fallbackId = ''; fallbackUrl = ''; fallbackMessage = '';
    if (id) void QAVideoStore.remove(id).catch(() => {});
    sendResponse({ success: true, active: phase !== 'idle', phase }); return;
  }
  if (message.type === 'OFFSCREEN_VIDEO_STOP') {
    if (recorder && recorder.state !== 'inactive') { phase = 'saving'; publish('Video kaydediliyor…'); recorder.stop(); }
    sendResponse({ success: true, active: phase !== 'idle', phase }); return;
  }
  if (message.type === 'OFFSCREEN_VIDEO_START') {
    begin(message).then(sendResponse).catch(error => sendResponse({ success: false, error: error.message })); return true;
  }
});
