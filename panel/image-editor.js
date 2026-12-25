'use strict';

globalThis.QAImageEditor = (() => {
  let active = false;
  function open({ dataUrl, onSave, onClose }) {
    if (active) return false;
    active = true;
    const overlay = document.createElement('div');
    overlay.className = 'photo-editor';
    overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-modal', 'true'); overlay.setAttribute('aria-label', 'Fotoğrafı düzenle');
    overlay.innerHTML = `<div class="photo-editor-card">
      <div class="photo-editor-header"><strong>Fotoğrafı düzenle</strong><button type="button" class="photo-editor-close" aria-label="Kapat">×</button></div>
      <div class="photo-editor-toolbar"><div class="photo-editor-tools" role="group" aria-label="İşaretleme araçları">
        <button type="button" data-tool="rect" aria-pressed="true">▭ Çerçeve</button><button type="button" data-tool="brush" aria-pressed="false">✎ Boya</button><button type="button" data-tool="arrow" aria-pressed="false">↗ Ok</button><button type="button" data-tool="redact" aria-pressed="false">▰ Gizle</button>
      </div><label class="photo-editor-color">Renk <input type="color" value="#e43d30" aria-label="İşaretleme rengi"></label><button type="button" class="photo-editor-undo" disabled>↶ Geri al</button></div>
      <div class="photo-editor-stage"><div class="photo-editor-image"><img alt="Düzenlenecek ekran görüntüsü"><canvas aria-label="Fotoğraf işaretleme alanı"></canvas></div></div>
      <p class="photo-editor-error" role="status"></p>
      <div class="photo-editor-actions"><button type="button" class="photo-editor-cancel">İptal</button><button type="button" class="photo-editor-save" disabled>Kaydet</button></div>
    </div>`;
    document.body.appendChild(overlay);
    const image = overlay.querySelector('img'), canvas = overlay.querySelector('canvas'), ctx = canvas.getContext('2d');
    const color = overlay.querySelector('input'), undo = overlay.querySelector('.photo-editor-undo');
    const save = overlay.querySelector('.photo-editor-save'), cancel = overlay.querySelector('.photo-editor-cancel');
    const closeButton = overlay.querySelector('.photo-editor-close'), error = overlay.querySelector('.photo-editor-error');
    const tools = [...overlay.querySelectorAll('[data-tool]')], marks = [];
    let tool = 'rect', current = null, pointerId = null, saving = false;
    function draw(context, mark) {
      context.save(); context.strokeStyle = mark.color; context.lineWidth = mark.width;
      context.lineCap = 'round'; context.lineJoin = 'round'; context.globalAlpha = mark.tool === 'brush' ? .4 : 1;
      if (mark.tool === 'redact') {
        const [a, b] = mark.points, x = Math.floor(Math.min(a.x, b.x)), y = Math.floor(Math.min(a.y, b.y));
        context.globalAlpha = 1; context.globalCompositeOperation = 'source-over'; context.fillStyle = '#242424';
        context.fillRect(x, y, Math.ceil(Math.max(a.x, b.x)) - x, Math.ceil(Math.max(a.y, b.y)) - y);
      } else if (mark.tool === 'rect') {
        const [a, b] = mark.points; context.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
      } else if (mark.tool === 'arrow') {
        const [a, b] = mark.points, dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
        if (length) {
          const angle = Math.atan2(dy, dx), head = Math.min(length * .5, Math.max(mark.width * 5, 12));
          context.beginPath(); context.moveTo(a.x, a.y); context.lineTo(b.x, b.y);
          context.moveTo(b.x - head * Math.cos(angle - Math.PI / 6), b.y - head * Math.sin(angle - Math.PI / 6));
          context.lineTo(b.x, b.y); context.lineTo(b.x - head * Math.cos(angle + Math.PI / 6), b.y - head * Math.sin(angle + Math.PI / 6)); context.stroke();
        }
      } else {
        context.beginPath(); context.moveTo(mark.points[0].x, mark.points[0].y);
        mark.points.slice(1).forEach(point => context.lineTo(point.x, point.y));
        if (mark.points.length === 1) context.lineTo(mark.points[0].x + .01, mark.points[0].y);
        context.stroke();
      }
      context.restore();
    }
    function redraw() {
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height); marks.forEach(mark => draw(ctx, mark));
      if (current) draw(ctx, current);
      undo.disabled = !marks.length || saving;
    }
    function initialize() {
      if (!ctx || !image.naturalWidth || !image.naturalHeight) { error.textContent = 'Fotoğraf açılamadı.'; return; }
      canvas.width = image.naturalWidth; canvas.height = image.naturalHeight; save.disabled = false; redraw();
    }
    image.addEventListener('load', initialize);
    image.addEventListener('error', () => { error.textContent = 'Fotoğraf açılamadı.'; });
    image.src = dataUrl;
    if (image.complete && image.naturalWidth) initialize();
    tools.forEach(button => button.addEventListener('click', () => {
      tool = button.dataset.tool; tools.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
    }));
    undo.addEventListener('click', () => { if (!saving) { marks.pop(); redraw(); } });
    function point(event) {
      const box = canvas.getBoundingClientRect();
      return { x: Math.max(0, Math.min(canvas.width, (event.clientX - box.left) * canvas.width / box.width)),
        y: Math.max(0, Math.min(canvas.height, (event.clientY - box.top) * canvas.height / box.height)) };
    }
    canvas.addEventListener('pointerdown', event => {
      if (saving || !ctx || !canvas.width || !canvas.height || event.button !== 0 || pointerId !== null) return;
      event.preventDefault(); pointerId = event.pointerId; canvas.setPointerCapture(pointerId);
      const p = point(event), width = Math.max(2, canvas.width / canvas.getBoundingClientRect().width * (tool === 'brush' ? 18 : 3));
      current = { tool, color: color.value, width, points: tool === 'brush' ? [p] : [p, p] }; redraw();
    });
    canvas.addEventListener('pointermove', event => {
      if (!current || event.pointerId !== pointerId) return;
      const p = point(event); if (current.tool === 'brush') current.points.push(p); else current.points[1] = p; redraw();
    });
    function finish(event, cancelDrawing = false) {
      if (!current || event.pointerId !== pointerId) return;
      if (!cancelDrawing) {
        const p = point(event); if (current.tool === 'brush') current.points.push(p); else current.points[1] = p;
        if (current.tool !== 'redact' || (Math.abs(current.points[1].x - current.points[0].x) >= 1 && Math.abs(current.points[1].y - current.points[0].y) >= 1)) marks.push(current);
      }
      current = null; pointerId = null; redraw();
    }
    canvas.addEventListener('pointerup', event => finish(event));
    canvas.addEventListener('pointercancel', event => finish(event, true));
    function close() { if (saving) return; overlay.remove(); active = false; onClose(); }
    cancel.addEventListener('click', close); closeButton.addEventListener('click', close);
    overlay.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); close(); } });
    save.addEventListener('click', async () => {
      if (saving || save.disabled) return;
      if (!marks.length) { close(); return; }
      saving = true; save.disabled = true; cancel.disabled = true; closeButton.disabled = true; undo.disabled = true; error.textContent = '';
      try {
        const output = document.createElement('canvas'); output.width = image.naturalWidth; output.height = image.naturalHeight;
        const target = output.getContext('2d'); if (!target) throw new Error('Görüntü oluşturulamadı.');
        target.drawImage(image, 0, 0); marks.forEach(mark => draw(target, mark));
        await onSave(output.toDataURL('image/png'));
        saving = false; close();
      } catch (failure) {
        error.textContent = failure.message || 'Fotoğraf kaydedilemedi.'; saving = false;
        save.disabled = false; cancel.disabled = false; closeButton.disabled = false; redraw();
      }
    });
    closeButton.focus();
    return true;
  }
  return { open, isOpen: () => active };
})();
