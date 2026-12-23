(() => {
'use strict';

const W = 800, H = 450;          // koordinat logis kertas
const SS = 2;                    // supersampling tiap frame (1600×900), tidak bergantung DPR layar
const MAX_FRAMES = 60;           // batas memori canvas
const KEY = 'flipbook-lab:v1';
const COLORS = [['#22252b','Grafit'],['#1f62c9','Pensil biru'],['#d23b32','Pensil merah'],['#1d8a5b','Pensil hijau']];
const ONION_PREV = '#e0362c', ONION_NEXT = '#1a73e8', PAPER = '#fdfdfb';

const $ = id => document.getElementById(id);
const board = $('board'), bctx = board.getContext('2d');
const tint = document.createElement('canvas'), tctx = tint.getContext('2d');

let frames = [], cur = 0, tool = 'brush', color = COLORS[0][0];
let stroke = null, playing = false, raf = 0, ready = false, penSeen = false;
let undoStack = [], redoStack = [], saveTimer = 0, dirty = false;

/* frame */
function newFrame(source) {
  const c = document.createElement('canvas');
  c.width = W * SS; c.height = H * SS;
  if (source) c.getContext('2d').drawImage(source, 0, 0);
  return { c, url: null };
}
function copyCanvas(src) { return newFrame(src).c; }

/* render */
function fit() {
  const st = $('stage');
  const w = Math.max(80, Math.min(st.clientWidth, (st.clientHeight - 26) * W / H));
  const h = w * H / W;
  const dpr = window.devicePixelRatio || 1;
  board.style.width = w + 'px'; board.style.height = h + 'px';
  board.width = Math.round(w * dpr); board.height = Math.round(h * dpr);
  tint.width = board.width; tint.height = board.height;
  render();
}
function drawOnion(frame, tintColor, alpha) {
  tctx.globalCompositeOperation = 'source-over';
  tctx.clearRect(0, 0, tint.width, tint.height);
  tctx.drawImage(frame.c, 0, 0, tint.width, tint.height);
  tctx.globalCompositeOperation = 'source-in';
  tctx.fillStyle = tintColor;
  tctx.fillRect(0, 0, tint.width, tint.height);
  bctx.globalAlpha = alpha;
  bctx.drawImage(tint, 0, 0);
  bctx.globalAlpha = 1;
}
function render() {
  if (!frames.length) return;
  bctx.imageSmoothingQuality = 'high';
  bctx.fillStyle = PAPER;
  bctx.fillRect(0, 0, board.width, board.height);
  if (!playing) {
    const a = $('onAlpha').value / 100;
    if ($('onPrev').checked && cur > 0) drawOnion(frames[cur - 1], ONION_PREV, a);
    if ($('onNext').checked && cur < frames.length - 1) drawOnion(frames[cur + 1], ONION_NEXT, a);
  }
  bctx.drawImage(frames[cur].c, 0, 0, board.width, board.height);
}

/* timeline */
function paintThumb(i) {
  const el = $('strip').children[i];
  if (!el) return;
  const c = el.firstChild, x = c.getContext('2d');
  x.clearRect(0, 0, c.width, c.height);
  x.drawImage(frames[i].c, 0, 0, c.width, c.height);
}
function buildStrip() {
  const strip = $('strip'), dpr = window.devicePixelRatio || 1;
  strip.textContent = '';
  frames.forEach((f, i) => {
    const b = document.createElement('button');
    b.className = 'frame';
    b.setAttribute('aria-label', 'Frame ' + (i + 1));
    const c = document.createElement('canvas');
    c.width = Math.round(112 * dpr); c.height = Math.round(63 * dpr);
    b.append(c, String(i + 1).padStart(2, '0'));
    b.onclick = () => select(i);
    strip.append(b);
    paintThumb(i);
  });
  markCurrent();
}
function markCurrent() {
  const strip = $('strip');
  [...strip.children].forEach((el, i) => el.setAttribute('aria-current', i === cur));
  const el = strip.children[cur];
  if (el) {
    const a = el.getBoundingClientRect(), s = strip.getBoundingClientRect();
    if (a.left < s.left) strip.scrollLeft -= s.left - a.left + 8;
    else if (a.right > s.right) strip.scrollLeft += a.right - s.right + 8;
  }
  updateUI();
}
function updateUI() {
  const busy = !ready || playing;
  $('add').disabled = $('dup').disabled = busy || frames.length >= MAX_FRAMES;
  $('del').disabled = busy || frames.length < 2;
  $('clear').disabled = busy;
  $('undo').disabled = busy || !undoStack.length;
  $('redo').disabled = busy || !redoStack.length;
  $('play').disabled = !ready || (!playing && frames.length < 2);
  $('export').disabled = $('reset').disabled = !ready;
  board.classList.toggle('locked', busy);
}
function select(i) {
  if (!ready || stroke) return;
  stop();
  cur = Math.max(0, Math.min(frames.length - 1, i));
  markCurrent(); render(); scheduleSave();
}

/* riwayat */
function snapshot(frame) {
  return { list: frames.slice(), cur, frame, bitmap: frame ? copyCanvas(frame.c) : null };
}
function remember(frame) {
  undoStack.push(snapshot(frame));
  if (undoStack.length > 20) undoStack.shift();
  redoStack = [];
}
function travel(from, to) {
  if (!ready || playing || stroke || !from.length) return;
  disarm();
  const s = from.pop();
  to.push(snapshot(s.frame));
  frames = s.list.slice(); cur = s.cur;
  if (s.frame) {
    const x = s.frame.c.getContext('2d');
    x.clearRect(0, 0, W * SS, H * SS); x.drawImage(s.bitmap, 0, 0);
    s.frame.url = null;
  }
  buildStrip(); render(); scheduleSave();
}

/* menggambar */
function point(e) {
  const r = board.getBoundingClientRect();
  const pressure = e.pointerType === 'pen' && e.pressure > 0 ? 0.35 + e.pressure * 1.3 : 1;
  return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height, p: pressure };
}
function strokeCtx() {
  const x = frames[cur].c.getContext('2d');
  x.setTransform(SS, 0, 0, SS, 0, 0);
  x.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over';
  x.strokeStyle = x.fillStyle = color;
  x.lineCap = x.lineJoin = 'round';
  return x;
}
function brushWidth(p) { return +$('size').value * (tool === 'eraser' ? 2 : p); }
function mid(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
function segment(from, ctrl, to, p) {
  const x = strokeCtx();
  x.lineWidth = brushWidth(p);
  x.beginPath(); x.moveTo(from.x, from.y); x.quadraticCurveTo(ctrl.x, ctrl.y, to.x, to.y); x.stroke();
  x.setTransform(1, 0, 0, 1, 0, 0); x.globalCompositeOperation = 'source-over';
}
board.addEventListener('pointerdown', e => {
  if (!ready || playing || stroke || e.button > 0) return;
  if (e.pointerType === 'pen') penSeen = true;
  if (penSeen && e.pointerType === 'touch') return;   // tolak telapak tangan
  e.preventDefault(); disarm();
  try { board.setPointerCapture(e.pointerId); } catch (_) {}
  remember(frames[cur]);
  const p = point(e);
  stroke = { id: e.pointerId, last: p, lastMid: p };
  const x = strokeCtx();
  x.beginPath(); x.arc(p.x, p.y, brushWidth(p.p) / 2, 0, Math.PI * 2); x.fill();
  x.setTransform(1, 0, 0, 1, 0, 0); x.globalCompositeOperation = 'source-over';
  render();
});
board.addEventListener('pointermove', e => {
  if (!stroke || e.pointerId !== stroke.id) return;
  const list = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
  for (const ev of (list.length ? list : [e])) {
    const p = point(ev), m = mid(stroke.last, p);
    segment(stroke.lastMid, stroke.last, m, p.p);
    stroke.last = p; stroke.lastMid = m;
  }
  render();
});
function endStroke(e) {
  if (!stroke || (e && e.pointerId !== stroke.id)) return;
  segment(stroke.lastMid, stroke.last, stroke.last, stroke.last.p);
  stroke = null;
  frames[cur].url = null;
  render(); paintThumb(cur); updateUI(); scheduleSave();
}
['pointerup', 'pointercancel', 'lostpointercapture'].forEach(t => board.addEventListener(t, endStroke));

/* operasi frame */
function insertFrame(source) {
  if (!ready || playing || stroke || frames.length >= MAX_FRAMES) return;
  disarm(); remember(null);
  frames.splice(cur + 1, 0, newFrame(source));
  cur++;
  buildStrip(); render(); scheduleSave();
}
function deleteFrame() {
  if (!ready || playing || stroke || frames.length < 2) return;
  disarm(); remember(null);
  frames.splice(cur, 1);
  cur = Math.min(cur, frames.length - 1);
  buildStrip(); render(); scheduleSave();
  say('Frame dihapus. Tekan Urungkan untuk mengembalikan.');
}
function clearFrame() {
  if (!ready || playing || stroke) return;
  disarm(); remember(frames[cur]);
  frames[cur].c.getContext('2d').clearRect(0, 0, W * SS, H * SS);
  frames[cur].url = null;
  render(); paintThumb(cur); updateUI(); scheduleSave();
}

/* pemutaran */
function play() {
  if (!ready || stroke || frames.length < 2) return;
  playing = true;
  const resume = cur;
  let last = performance.now(), acc = 0;
  play.resume = resume;
  $('play').textContent = '■ Stop';
  markCurrent(); render();
  const tick = now => {
    const step = 1000 / $('fps').value;
    acc += Math.min(now - last, 500); last = now;
    if (acc >= step) {
      const n = Math.floor(acc / step);
      acc -= n * step;
      cur = (cur + n) % frames.length;
      markCurrent(); render();
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
}
function stop() {
  if (!playing) return;
  cancelAnimationFrame(raf);
  playing = false; cur = play.resume;
  $('play').textContent = '▶ Putar';
  markCurrent(); render();
}

/* simpan & muat */
function say(text, bad) { const s = $('status'); s.textContent = text; s.classList.toggle('bad', !!bad); }
function scheduleSave() {
  if (!ready) return;
  dirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 700);
}
function save() {
  if (!ready || !dirty || stroke) return;
  clearTimeout(saveTimer);
  try {
    const data = {
      v: 1, cur: playing ? play.resume : cur, fps: +$('fps').value,
      frames: frames.map(f => f.url || (f.url = f.c.toDataURL('image/png')))
    };
    localStorage.setItem(KEY, JSON.stringify(data));
    dirty = false;
    say(`Draft tersimpan di browser ini · ${frames.length} frame`);
  } catch (_) {
    say('Draft TIDAK tersimpan: penyimpanan browser penuh atau diblokir. Ekspor sprite sheet sebagai cadangan.', true);
  }
}
const loadImage = src => new Promise((ok, fail) => {
  const im = new Image();
  im.onload = () => ok(im); im.onerror = fail; im.src = src;
});
async function load() {
  let raw = null, message = 'Gambar di kertas. Draft tersimpan otomatis.';
  try { raw = localStorage.getItem(KEY); } catch (_) { message = 'Penyimpanan browser diblokir; draft tidak akan tersimpan.'; }
  if (raw) {
    try {
      const d = JSON.parse(raw);
      const images = await Promise.all(d.frames.slice(0, MAX_FRAMES).map(loadImage));
      frames = images.map((im, i) => { const f = newFrame(im); f.url = d.frames[i]; return f; });
      cur = Math.max(0, Math.min(frames.length - 1, d.cur | 0));
      $('fps').value = d.fps || 12;
      message = `Draft dipulihkan · ${frames.length} frame`;
    } catch (_) {
      frames = [];
      try { localStorage.setItem(KEY + ':rusak', raw); } catch (__) {}
      message = 'Draft lama tidak bisa dibaca, jadi mulai dari kertas kosong.';
    }
  }
  if (!frames.length) { frames = [newFrame()]; cur = 0; }
  ready = true;
  $('fpsOut').textContent = $('fps').value + ' fps';
  buildStrip(); render(); say(message);
}

/* reset dua langkah (tanpa modal) */
let armTimer = 0;
function disarm() {
  clearTimeout(armTimer);
  const b = $('reset');
  b.classList.remove('armed'); b.textContent = 'Reset draft';
}
function reset() {
  const b = $('reset');
  if (!b.classList.contains('armed')) {
    b.classList.add('armed'); b.textContent = 'Klik lagi: hapus semua frame';
    armTimer = setTimeout(disarm, 4000);
    return;
  }
  stop(); disarm(); remember(null);
  frames = [newFrame()]; cur = 0;
  buildStrip(); render(); scheduleSave();
  say('Semua frame dihapus. Tekan Urungkan untuk mengembalikan (selama halaman belum ditutup).');
}

/* ekspor */
const hosted = !!(window.claude && window.claude.use);
const hostDownloads = hosted ? window.claude.use('downloads').catch(() => null) : Promise.resolve(null);

function buildSheet(scale) {
  const n = frames.length, cols = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / cols);
  const cw = W * scale, ch = H * scale;
  const sheet = document.createElement('canvas');
  sheet.width = cols * cw; sheet.height = rows * ch;   // piksel asli, tanpa dikali DPR
  const x = sheet.getContext('2d');
  if (!x) return Promise.resolve(null);
  x.imageSmoothingQuality = 'high';
  if (!$('transparent').checked) { x.fillStyle = '#fff'; x.fillRect(0, 0, sheet.width, sheet.height); }
  frames.forEach((f, i) => x.drawImage(f.c, (i % cols) * cw, Math.floor(i / cols) * ch, cw, ch));
  return new Promise(ok => sheet.toBlob(b => ok(b && { blob: b, cols, rows, cw, ch }), 'image/png'));
}
async function exportSheet() {
  if (!ready || stroke) return;
  const btn = $('export');
  btn.disabled = true; say('Menyusun sprite sheet…');
  try {
    let scale = +$('scale').value;
    let out = await buildSheet(scale);
    if (!out && scale > 1) out = await buildSheet(scale = 1);   // batas canvas perangkat
    if (!out) throw new Error('canvas');
    const name = `sprite_${out.cols}x${out.rows}_${frames.length}f_${out.cw}x${out.ch}_${$('fps').value}fps.png`;
    const info = `${out.cols} kolom × ${out.rows} baris, ${out.cw}×${out.ch} px per frame`;
    const dl = await hostDownloads;
    if (dl) {
      await dl.save({ filename: name, data: out.blob });
      say(`Tersimpan: ${name} (${info})`);
    } else if (!hosted) {
      const url = URL.createObjectURL(out.blob), a = document.createElement('a');
      a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      say(`Mengunduh ${name} (${info})`);
    } else {
      const reader = new FileReader();
      reader.onload = () => { $('previewImg').src = reader.result; $('preview').hidden = false; fit(); };
      reader.readAsDataURL(out.blob);
      say(`Unduhan langsung tidak tersedia di tampilan ini. Sprite sheet ada di bawah (${info}).`);
    }
  } catch (err) {
    if (err && err.code === 'declined') say('Ekspor dibatalkan.');
    else say('Ekspor gagal. Coba resolusi 800×450 atau kurangi jumlah frame.', true);
  } finally { btn.disabled = false; }
}

/* kontrol */
function setTool(t) {
  tool = t;
  $('brush').setAttribute('aria-pressed', t === 'brush');
  $('eraser').setAttribute('aria-pressed', t === 'eraser');
}
COLORS.forEach(([hex, label]) => {
  const b = document.createElement('button');
  b.className = 'swatch'; b.title = label; b.setAttribute('aria-label', label);
  b.setAttribute('aria-pressed', hex === color);
  const dot = document.createElement('i'); dot.style.setProperty('--c', hex); b.append(dot);
  b.onclick = () => {
    color = hex; setTool('brush');
    [...$('colors').children].forEach(el => el.setAttribute('aria-pressed', el === b));
  };
  $('colors').append(b);
});
const showSize = () => { $('sizeOut').textContent = $('size').value + ' px'; };
$('size').oninput = showSize; showSize();
$('fps').oninput = () => { $('fpsOut').textContent = $('fps').value + ' fps'; scheduleSave(); };
$('brush').onclick = () => setTool('brush');
$('eraser').onclick = () => setTool('eraser');
$('undo').onclick = () => travel(undoStack, redoStack);
$('redo').onclick = () => travel(redoStack, undoStack);
$('clear').onclick = clearFrame;
$('play').onclick = () => playing ? stop() : play();
$('add').onclick = () => insertFrame(null);
$('dup').onclick = () => insertFrame(frames[cur].c);
$('del').onclick = deleteFrame;
$('onPrev').onchange = $('onNext').onchange = $('onAlpha').oninput = render;
$('export').onclick = exportSheet;
$('reset').onclick = reset;
$('closePreview').onclick = () => { $('preview').hidden = true; fit(); };

document.addEventListener('keydown', e => {
  if (e.target.matches('input,select')) return;
  const k = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) {
    if (k === 'z') { e.preventDefault(); e.shiftKey ? $('redo').click() : $('undo').click(); }
    else if (k === 'y') { e.preventDefault(); $('redo').click(); }
    return;
  }
  if (e.altKey || (k === ' ' && e.target.matches('button'))) return;
  const actions = {
    ' ': () => $('play').click(), b: () => setTool('brush'), e: () => setTool('eraser'),
    n: () => $('add').click(), d: () => $('dup').click(), o: () => $('onPrev').click(),
    ',': () => select(cur - 1), '.': () => select(cur + 1),
    '[': () => { $('size').stepDown(2); showSize(); }, ']': () => { $('size').stepUp(2); showSize(); }
  };
  if (actions[k]) { e.preventDefault(); actions[k](); }
});
window.addEventListener('pagehide', () => { endStroke(); save(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { endStroke(); save(); } });

new ResizeObserver(() => { if (!stroke) fit(); }).observe($('stage'));
updateUI();
load();
})();
