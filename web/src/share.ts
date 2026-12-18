import { event, view } from './analytics';
// Share a finding: a 1200×630 card drawn on a canvas (good for X and link previews), a deep link that reopens the
// same view, and a ready-made post.

export interface ShareSpec {
  /** Small line at the top, e.g. "Delhi-NCR · GRAP air-emergency rules". */
  kicker: string;
  /** The finding, one sentence. */
  title: string;
  /** A large figure, e.g. "−₹1,200 /month" or "494 worse off". */
  big?: string;
  bigTone?: 'bad' | 'ok' | 'neutral';
  /** One line under the figure. */
  sub?: string;
  /** A resident's words or a clause, shown in a quote box. */
  quote?: string;
  quoteBy?: string;
  /** Worse / better / unchanged counts, drawn as a bar. */
  bar?: { worse: number; better: number; total: number };
  /** Text for the X post; the link is appended. */
  post: string;
  url: string;
}

const W = 1200, H = 630;
const INK = '#0f172a', INK2 = '#334155', MUTE = '#64748b', RED = '#e5484d', GREEN = '#0d9f6e', TEAL = '#0f766e';

function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(t).width <= maxW) { cur = t; continue; }
    if (cur) lines.push(cur);
    cur = w;
    if (lines.length === maxLines) break;
  }
  if (lines.length < maxLines && cur) lines.push(cur);
  if (lines.length === maxLines && words.join(' ') !== lines.join(' ')) {
    let last = lines[maxLines - 1];
    while (last && ctx.measureText(`${last}…`).width > maxW) last = last.slice(0, -1);
    lines[maxLines - 1] = `${last.replace(/[\s,.;:]+$/, '')}…`;
  }
  return lines;
}

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function logo(ctx: CanvasRenderingContext2D, x: number, y: number, s: number) {
  ctx.save(); ctx.translate(x, y); ctx.scale(s / 32, s / 32);
  rr(ctx, 0, 0, 32, 32, 9); ctx.fillStyle = '#0b1324'; ctx.fill();
  ctx.beginPath(); ctx.moveTo(7.5, 12.2); ctx.lineTo(16, 7.2); ctx.lineTo(24.5, 12.2); ctx.closePath(); ctx.fillStyle = '#5eead4'; ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.4; ctx.lineCap = 'round';
  for (const px of [10, 16, 22]) { ctx.beginPath(); ctx.moveTo(px, 14.6); ctx.lineTo(px, 21.6); ctx.stroke(); }
  ctx.beginPath(); ctx.moveTo(7.5, 24.6); ctx.lineTo(24.5, 24.6); ctx.stroke();
  ctx.restore();
}

/** Draws the card. Fonts are the page's own web fonts, so they are loaded before drawing. */
export async function drawShareCard(spec: ShareSpec, scale = 2): Promise<HTMLCanvasElement> {
  try { await Promise.all(['700 64px "Space Grotesk"', '600 30px Inter', '400 22px Inter'].map((f) => document.fonts.load(f))); } catch { /* fall back to system fonts */ }
  const c = document.createElement('canvas');
  c.width = W * scale; c.height = H * scale;
  const ctx = c.getContext('2d')!;
  ctx.scale(scale, scale);
  // daylight background with a soft map-like wash
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#f8fafc'); g.addColorStop(1, '#e3ecf5');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = 0.5;
  for (let i = 0; i < 26; i++) {
    const rx = 760 + ((i * 97) % 420), ry = 60 + ((i * 151) % 520), rad = 26 + ((i * 37) % 60);
    const rg = ctx.createRadialGradient(rx, ry, 0, rx, ry, rad);
    rg.addColorStop(0, i % 3 === 0 ? 'rgba(229,72,77,0.20)' : i % 3 === 1 ? 'rgba(13,159,110,0.16)' : 'rgba(15,118,110,0.10)');
    rg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = rg; ctx.fillRect(rx - rad, ry - rad, rad * 2, rad * 2);
  }
  ctx.globalAlpha = 1;

  // panel
  ctx.shadowColor = 'rgba(15,23,42,0.12)'; ctx.shadowBlur = 40; ctx.shadowOffsetY = 12;
  rr(ctx, 48, 44, W - 96, H - 88, 28); ctx.fillStyle = 'rgba(255,255,255,0.94)'; ctx.fill();
  ctx.shadowColor = 'transparent';

  const L = 92, R = W - 92;
  logo(ctx, L, 82, 34);
  ctx.font = '700 24px "Space Grotesk", Inter, sans-serif'; ctx.fillStyle = INK; ctx.textBaseline = 'middle';
  ctx.fillText('Enact', L + 46, 100);
  ctx.font = '500 17px Inter, sans-serif'; ctx.fillStyle = MUTE; ctx.textAlign = 'right';
  ctx.fillText(wrap(ctx, spec.kicker, 640, 1)[0] ?? '', R, 100);
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';

  let y = 186;
  ctx.font = '700 40px "Space Grotesk", Inter, sans-serif'; ctx.fillStyle = INK;
  for (const l of wrap(ctx, spec.title, R - L, 2)) { ctx.fillText(l, L, y); y += 50; }
  y += 14;

  if (spec.big) {
    ctx.font = '700 76px "Space Grotesk", Inter, sans-serif';
    ctx.fillStyle = spec.bigTone === 'bad' ? RED : spec.bigTone === 'ok' ? GREEN : TEAL;
    ctx.fillText(wrap(ctx, spec.big, R - L, 1)[0], L, y + 62);
    y += 108;
  }
  if (spec.sub) {
    ctx.font = '500 22px Inter, sans-serif'; ctx.fillStyle = INK2;
    for (const l of wrap(ctx, spec.sub, R - L, 2)) { ctx.fillText(l, L, y); y += 31; }
    y += 6;
  }
  if (spec.bar && spec.bar.total) {
    const bw = R - L, bh = 16, x0 = L;
    const fw = (spec.bar.worse / spec.bar.total) * bw, fb = (spec.bar.better / spec.bar.total) * bw;
    rr(ctx, x0, y, bw, bh, 8); ctx.fillStyle = '#e2e8f0'; ctx.fill();
    ctx.save(); rr(ctx, x0, y, bw, bh, 8); ctx.clip();
    ctx.fillStyle = RED; ctx.fillRect(x0, y, Math.max(fw, spec.bar.worse ? 3 : 0), bh);
    ctx.fillStyle = GREEN; ctx.fillRect(x0 + fw, y, Math.max(fb, spec.bar.better ? 3 : 0), bh);
    ctx.restore();
    y += bh + 26;
    ctx.font = '500 17px Inter, sans-serif';
    const parts: [string, string][] = [[RED, `${spec.bar.worse.toLocaleString('en-IN')} worse off`], [GREEN, `${spec.bar.better.toLocaleString('en-IN')} better off`], ['#94a3b8', `${(spec.bar.total - spec.bar.worse - spec.bar.better).toLocaleString('en-IN')} unchanged`]];
    let x = x0;
    for (const [col, t] of parts) { ctx.fillStyle = col; ctx.beginPath(); ctx.arc(x + 6, y - 6, 6, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = INK2; ctx.fillText(t, x + 18, y); x += ctx.measureText(t).width + 48; }
    y += 22;
  }
  if (spec.quote && y < H - 170) {
    ctx.font = 'italic 400 22px Inter, sans-serif';
    const lines = wrap(ctx, `“${spec.quote}”`, R - L - 48, Math.max(1, Math.min(3, Math.floor((H - 150 - y) / 31))));
    const qh = lines.length * 31 + (spec.quoteBy ? 34 : 0) + 30;
    rr(ctx, L, y, R - L, qh, 16); ctx.fillStyle = '#f1f5f9'; ctx.fill();
    ctx.fillStyle = TEAL; ctx.fillRect(L, y + 14, 4, qh - 28);
    let qy = y + 40;
    ctx.fillStyle = INK;
    for (const l of lines) { ctx.fillText(l, L + 26, qy); qy += 31; }
    if (spec.quoteBy) { ctx.font = '500 17px Inter, sans-serif'; ctx.fillStyle = MUTE; ctx.fillText(`— ${spec.quoteBy}`, L + 26, qy + 2); }
  }

  // footer
  ctx.font = '500 17px Inter, sans-serif'; ctx.fillStyle = MUTE;
  ctx.fillText('Compile a law. Run it on a city. Before it is passed.', L, H - 74);
  ctx.textAlign = 'right'; ctx.fillStyle = TEAL; ctx.font = '600 17px Inter, sans-serif';
  const host = new URL(spec.url).host;
  ctx.fillText(/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? 'github.com/shrreku/enact' : host, R, H - 74);
  ctx.textAlign = 'left';
  ctx.font = '400 13px Inter, sans-serif'; ctx.fillStyle = '#94a3b8';
  ctx.fillText('Synthetic residents. Outcomes from executing the compiled law; opinions from AI role-play.', L, H - 52);
  return c;
}

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** The share dialog: the card, a download, the link, and a post to X. */
export async function openShare(spec: ShareSpec) {
  view('/share'); event('share_open', { kicker: spec.kicker });
  document.getElementById('modal')?.remove();
  const m = document.createElement('div');
  m.id = 'modal';
  m.innerHTML = `<div class="glass mcard sharecard"><div class="mhd"><h2>Share this finding</h2><button class="x" id="shx" aria-label="Close">×</button></div>
    <div class="shimg"><span class="spin dark"></span></div>
    <div class="shlink"><input id="shurl" readonly value="${esc(spec.url)}" /><button id="shcopy">Copy link</button></div>
    <div class="mrow end"><button id="shdl">Download image</button>${'share' in navigator ? '<button id="shnative">Share…</button>' : ''}<a class="xbtn primary" id="shx2" target="_blank" rel="noopener noreferrer" href="https://x.com/intent/post?text=${encodeURIComponent(spec.post)}&url=${encodeURIComponent(spec.url)}">Post on X</a></div>
    <p class="hint">The link opens Enact on this same view. Attach the image to your post for the full picture.</p></div>`;
  document.body.appendChild(m);
  const close = () => m.remove();
  (m.querySelector('#shx') as HTMLButtonElement).onclick = close;
  m.onclick = (e) => { if (e.target === m) close(); };
  const canvas = await drawShareCard(spec);
  if (!m.isConnected) return;
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  const url = blob ? URL.createObjectURL(blob) : canvas.toDataURL('image/png');
  m.querySelector('.shimg')!.innerHTML = `<img src="${url}" alt="${esc(spec.title)}" />`;
  const name = `enact-${spec.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48).replace(/-$/, '')}.png`;
  (m.querySelector('#shdl') as HTMLButtonElement).onclick = () => { const a = document.createElement('a'); a.href = url; a.download = name; a.click(); event('share_download'); };
  m.querySelector('#shx2')?.addEventListener('click', () => event('share_x'));
  const copy = m.querySelector('#shcopy') as HTMLButtonElement;
  copy.onclick = async () => {
    const inp = m.querySelector('#shurl') as HTMLInputElement;
    event('share_copy');
    try { await navigator.clipboard.writeText(spec.url); } catch { inp.select(); document.execCommand('copy'); }
    copy.textContent = 'Copied'; setTimeout(() => (copy.textContent = 'Copy link'), 1600);
  };
  const nat = m.querySelector('#shnative') as HTMLButtonElement | null;
  if (nat && blob) nat.onclick = async () => {
    event('share_native');
    const file = new File([blob], name, { type: 'image/png' });
    try { await navigator.share({ text: spec.post, url: spec.url, ...(navigator.canShare?.({ files: [file] }) ? { files: [file] } : {}) }); } catch { /* cancelled */ }
  };
}
