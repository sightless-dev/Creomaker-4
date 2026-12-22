/* Text over the clip. The page draws every text once as a picture: the viewer shows it, the export lays the same
   picture over the frame. So fonts, line breaks and emoji never differ between the two. */
(() => {
  'use strict';
  const T = window.CreoTimeline;
  const REF = 1080, WRAP = .86;
  const colors = { white: '#ffffff', black: '#111114', yellow: '#ffe14d', red: '#ff3b5c', blue: '#2f7bff', green: '#1fc46b' };
  const styles = { plain: 'Тень', outline: 'Контур', box: 'Плашка', button: 'Кнопка' };
  const limits = { min: .03, max: .3, chars: 300 };
  const family = '"Inter", "Segoe UI Variable Display", "Segoe UI", -apple-system, "Segoe UI Emoji", "Apple Color Emoji", sans-serif';
  const ruler = document.createElement('canvas').getContext('2d');
  const ready = document.fonts?.load ? Promise.all(['800 60px Inter', '700 60px Inter'].map(f => document.fonts.load(f, 'Аа'))).catch(() => {}) : Promise.resolve();

  /** Dark text on light plates and the other way round. */
  function contrast(hex) {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
    return r * .299 + g * .587 + b * .114 > 150 ? '#111114' : '#ffffff';
  }
  const create = (text = 'Текст', extra = {}) => ({ id: 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text, x: .5, y: .3, size: .085, style: 'box', color: 'white', start: 0, end: null, ...extra });

  /** Lines and sizes in a frame whose short side is 1080 px. Every real size is this layout scaled. */
  function layout(text, format) {
    const [W, H] = T.frameSize(format, REF), px = Math.min(limits.max, Math.max(limits.min, text.size)) * REF, style = styles[text.style] ? text.style : 'plain';
    const font = `${style === 'button' ? 700 : 800} ${px}px ${family}`, padX = style === 'box' ? px * .32 : style === 'button' ? px * .62 : px * .12, padY = style === 'button' ? px * .36 : px * .1;
    ruler.font = font;
    const width = s => ruler.measureText(s).width, max = W * WRAP - padX * 2, lines = [];
    for (const row of String(text.text || '').slice(0, limits.chars).split('\n')) {
      let line = '';
      for (const word of row.split(/(\s+)/)) {
        if (!line && !word.trim()) continue;
        if (width(line + word) <= max || !line) line += word; else { lines.push(line.trimEnd()); line = word.trimStart(); }
        // A word wider than the frame is broken where it stops fitting.
        while (width(line) > max && [...line].length > 1) {
          const letters = [...line];
          let n = letters.length - 1;
          while (n > 1 && width(letters.slice(0, n).join('')) > max) n--;
          lines.push(letters.slice(0, n).join('')); line = letters.slice(n).join('');
        }
      }
      lines.push(line.trimEnd());
    }
    const rows = lines.map(value => ({ value, width: width(value) })), step = px * (style === 'box' ? 1.34 : 1.18);
    const bleed = Math.ceil(px * .3), w = Math.max(...rows.map(r => r.width), px * .5) + padX * 2, h = step * rows.length + padY * 2;
    return { W, H, px, font, style, rows, step, padX, padY, bleed, w, h, x: text.x * W - w / 2, y: text.y * H - h / 2, color: colors[text.color] || colors.white };
  }

  function rounded(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2)); }
  /** Draws a layout with its box starting at (0, 0). */
  function draw(ctx, box) {
    const { px, rows, step, padX, padY, w, h, style, color } = box, ink = style === 'box' || style === 'button' ? contrast(color) : color;
    ctx.font = box.font; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round';
    if (style === 'button') {
      ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = px * .22 * ctx.getTransform().a; ctx.shadowOffsetY = px * .06 * ctx.getTransform().a;
      ctx.fillStyle = color; rounded(ctx, 0, 0, w, h, h / 2); ctx.fill(); ctx.restore();
    }
    rows.forEach((row, i) => {
      if (!row.value) return;
      const x = w / 2, top = padY + i * step, base = top + step / 2 + px * .36;
      if (style === 'box') { ctx.fillStyle = color; rounded(ctx, x - row.width / 2 - padX, top - px * .02, row.width + padX * 2, step + px * .04, px * .24); ctx.fill(); }
      if (style === 'outline') { ctx.strokeStyle = contrast(color) === '#ffffff' ? '#ffffff' : '#111114'; ctx.lineWidth = px * .17; ctx.strokeText(row.value, x, base); }
      ctx.save();
      if (style === 'plain') { ctx.shadowColor = contrast(color) === '#ffffff' ? 'rgba(255,255,255,.55)' : 'rgba(0,0,0,.7)'; ctx.shadowBlur = px * .16 * ctx.getTransform().a; ctx.shadowOffsetY = px * .03 * ctx.getTransform().a; }
      ctx.fillStyle = ink; ctx.fillText(row.value, x, base);
      ctx.restore();
    });
  }

  /** Picture of one text for a frame of `size` pixels, with its place in that frame. */
  function render(text, format, size) {
    const box = layout(text, format), k = size[0] / box.W, canvas = document.createElement('canvas');
    canvas.width = Math.max(2, Math.ceil((box.w + box.bleed * 2) * k)); canvas.height = Math.max(2, Math.ceil((box.h + box.bleed * 2) * k));
    const ctx = canvas.getContext('2d');
    ctx.setTransform(k, 0, 0, k, box.bleed * k, box.bleed * k);
    draw(ctx, box);
    return { canvas, x: Math.round((box.x - box.bleed) * k), y: Math.round((box.y - box.bleed) * k), box };
  }

  /** Seconds a text is visible on the montage; `end: null` lasts to the end of the clip, however long it becomes. */
  const span = (text, length) => { const start = Math.min(Math.max(0, text.start || 0), Math.max(0, length - .1)); return { start, end: Math.max(start + .1, text.end == null ? length : Math.min(length, text.end)) }; };

  window.CreoText = { colors, styles, limits, ready, create, layout, render, span };
})();
