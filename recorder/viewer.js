'use strict';
const id = new URLSearchParams(location.search).get('id');
const message = document.getElementById('message');
if (!/^[a-f0-9-]{36}$/i.test(id || '')) message.textContent = 'Video kimliği geçersiz.';
else QAVideoStore.get(id).then(blob => {
  if (!blob) throw new Error('Video bulunamadı.');
  const url = URL.createObjectURL(blob), video = document.getElementById('video'), download = document.getElementById('download');
  video.src = url; video.hidden = false; download.href = url; download.hidden = false; message.textContent = 'Kayıtlı adım videosu';
  window.addEventListener('unload', () => URL.revokeObjectURL(url), { once: true });
}).catch(error => { message.textContent = error.message || 'Video açılamadı.'; });
