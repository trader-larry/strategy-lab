// Optimization Notes tab: notes and documents about strategy optimization changes (why a rule changed, reviews of
// trade logs, test results). Saved in data/notes.json like the other stores. A note has a Markdown body and can carry
// attached files (kept inside the note, up to MAX_FILE each).
const $ = (q, el = document) => el.querySelector(q);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MAX_FILE = 5 * 1024 * 1024;
const TEXT_DOC = /\.(md|markdown|txt)$/i;

let ctx = null;            // { state, save, toast, newId, strategies }
let openId = null, editing = false;

export function initNotes(c) {
  ctx = c;
  $('#nt-new').onclick = () => {
    const n = blank({ title: 'New note' });
    ctx.state.notes.unshift(n); ctx.save('notes');
    openId = n.id; editing = true; render();
  };
  $('#nt-import').onclick = () => $('#nt-file').click();
  $('#nt-file').onchange = async (e) => {
    const files = [...e.target.files]; e.target.value = '';
    for (const f of files) {
      if (f.size > MAX_FILE) { ctx.toast(`${f.name} is over 5 MB`); continue; }
      const n = TEXT_DOC.test(f.name)
        ? blank({ title: titleFrom(await f.text(), f.name), body: stripTitle(await f.text()) })
        : blank({ title: f.name.replace(/\.[^.]+$/, ''), body: '', files: [await readFile(f)] });
      ctx.state.notes.unshift(n); openId = n.id;
    }
    if (files.length) { ctx.save('notes'); editing = false; render(); }
  };
  $('#nt-search').oninput = () => renderList();
}

function blank(over = {}) {
  const now = new Date().toISOString();
  return { id: ctx.newId('n'), title: '', strategy: '', createdAt: now, updatedAt: now, body: '', files: [], ...over };
}
// an imported Markdown file's first "# heading" becomes the title
const titleFrom = (text, name) => (text.match(/^\s*#\s+(.+)$/m)?.[1] || name.replace(/\.[^.]+$/, '')).trim();
const stripTitle = (text) => text.replace(/^\s*#\s+.+\r?\n+/, '');
const readFile = (f) => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res({ name: f.name, type: f.type || 'application/octet-stream', size: f.size, data: r.result });
  r.onerror = () => rej(r.error);
  r.readAsDataURL(f);
});
const when = (iso) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const kb = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

export function render() {
  if (!ctx) return;
  if (!ctx.state.notes.some((n) => n.id === openId)) { openId = ctx.state.notes[0]?.id || null; editing = false; }
  renderList(); renderNote();
}

function renderList() {
  const q = $('#nt-search').value.trim().toLowerCase();
  const list = $('#nt-list'); list.innerHTML = '';
  const notes = ctx.state.notes.filter((n) => !q || (n.title + ' ' + n.strategy + ' ' + n.body).toLowerCase().includes(q));
  if (!notes.length) { list.innerHTML = `<p class="muted small">${ctx.state.notes.length ? 'No notes match.' : 'No notes yet. Add one, or import a Markdown / text document.'}</p>`; return; }
  for (const n of notes) {
    const b = document.createElement('button');
    b.className = 'nt-item' + (n.id === openId ? ' on' : '');
    b.innerHTML = `<b>${esc(n.title || 'Untitled')}</b><span class="muted small">${when(n.createdAt)}${n.strategy ? ' · ' + esc(n.strategy) : ''}${n.files?.length ? ' · 📎' + n.files.length : ''}</span>`;
    b.onclick = () => { openId = n.id; editing = false; render(); };
    list.append(b);
  }
}

function renderNote() {
  const box = $('#nt-view');
  const n = ctx.state.notes.find((x) => x.id === openId);
  if (!n) { box.innerHTML = '<p class="muted">Pick a note on the left.</p>'; return; }
  const files = (n.files || []).map((f, i) => `<li><a href="${f.data}" download="${esc(f.name)}">${esc(f.name)}</a> <span class="muted small">${kb(f.size)}</span>${editing ? ` <button class="small ghost danger" data-rm="${i}">Remove</button>` : ''}</li>`).join('');
  if (!editing) {
    box.innerHTML = `
      <div class="nt-head"><div><h2>${esc(n.title || 'Untitled')}</h2>
        <div class="muted small">${when(n.createdAt)}${n.updatedAt && n.updatedAt.slice(0, 10) !== n.createdAt.slice(0, 10) ? ' · edited ' + when(n.updatedAt) : ''}${n.strategy ? ' · <span class="tag">' + esc(n.strategy) + '</span>' : ''}</div></div>
        <div class="row"><button class="small" id="nt-edit">Edit</button><button class="small ghost danger" id="nt-del">Delete</button></div></div>
      <div class="nt-body md">${n.body ? markdown(n.body) : '<p class="muted">No text.</p>'}</div>
      ${files ? `<h4>Attachments</h4><ul class="nt-files">${files}</ul>` : ''}`;
    $('#nt-edit').onclick = () => { editing = true; renderNote(); };
    $('#nt-del').onclick = (e) => {
      const b = e.target;
      if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Click again to delete'; setTimeout(() => { b.dataset.sure = ''; b.textContent = 'Delete'; }, 3000); return; }
      ctx.state.notes = ctx.state.notes.filter((x) => x !== n); ctx.save('notes'); openId = null; render();
    };
    return;
  }
  const names = [...new Set(ctx.strategies().map((s) => s.name))];
  box.innerHTML = `
    <label>Title<input type="text" id="nt-title" value="${esc(n.title)}"></label>
    <label>Strategy<select id="nt-strategy"><option value="">General</option>${names.map((s) => `<option ${s === n.strategy ? 'selected' : ''}>${esc(s)}</option>`).join('')}${n.strategy && !names.includes(n.strategy) ? `<option selected>${esc(n.strategy)}</option>` : ''}</select></label>
    <label>Text <span class="muted small">(Markdown: # heading, **bold**, - bullets, | tables |)</span><textarea id="nt-body" rows="22">${esc(n.body)}</textarea></label>
    <h4>Attachments</h4><ul class="nt-files">${files || '<li class="muted small">None</li>'}</ul>
    <div class="row"><button class="small" id="nt-attach">+ Attach file</button><input type="file" id="nt-attach-file" class="hidden" multiple></div>
    <div class="row" style="margin-top:12px"><button class="primary" id="nt-save">Save</button><button class="ghost" id="nt-cancel">Cancel</button></div>`;
  const pending = [...(n.files || [])];
  $('#nt-attach').onclick = () => $('#nt-attach-file').click();
  $('#nt-attach-file').onchange = async (e) => {
    for (const f of e.target.files) { if (f.size > MAX_FILE) ctx.toast(`${f.name} is over 5 MB`); else pending.push(await readFile(f)); }
    n.files = pending; ctx.save('notes'); keepDraft(n); renderNote();
  };
  box.querySelectorAll('[data-rm]').forEach((b) => (b.onclick = () => { pending.splice(+b.dataset.rm, 1); n.files = pending; ctx.save('notes'); keepDraft(n); renderNote(); }));
  $('#nt-save').onclick = () => {
    keepDraft(n); n.updatedAt = new Date().toISOString(); ctx.save('notes'); editing = false; render();
  };
  $('#nt-cancel').onclick = () => { editing = false; render(); };
}
// copy the form into the note (so re-rendering for an attachment keeps what was typed)
function keepDraft(n) {
  const t = $('#nt-title'), s = $('#nt-strategy'), b = $('#nt-body');
  if (t) n.title = t.value.trim(); if (s) n.strategy = s.value; if (b) n.body = b.value;
}

// ---------- a small Markdown renderer: headings, bold / italic / code, links, lists, tables, quotes, rules ----------
function inline(t) {
  return esc(t)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
    .replace(/(^|[\s(])_([^_\s][^_]*)_(?=[\s).,;:!?]|$)/g, '$1<i>$2</i>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}
export function markdown(src) {
  const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  const isTable = (l) => /^\s*\|.*\|\s*$/.test(l);
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    let m;
    if ((m = l.match(/^(#{1,4})\s+(.*)$/))) { const h = Math.min(6, m[1].length + 1); out.push(`<h${h}>${inline(m[2])}</h${h}>`); i++; continue; }
    if (/^\s*(---+|\*\*\*+)\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
    if (isTable(l) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const head = cells(l); i += 2;
      const rows = [];
      while (i < lines.length && isTable(lines[i])) rows.push(cells(lines[i++]));
      out.push(`<table class="md-table"><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
      const ordered = /^\s*\d/.test(l), items = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        let item = lines[i++].replace(/^\s*([-*+]|\d+[.)])\s+/, '');
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) item += ' ' + lines[i++].trim();
        items.push(`<li>${inline(item)}</li>`);
      }
      out.push(`<${ordered ? 'ol' : 'ul'}>${items.join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    if (/^\s*>/.test(l)) {
      const q = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${inline(q.join(' '))}</blockquote>`);
      continue;
    }
    const p = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4})\s|^\s*([-*+]|\d+[.)])\s+|^\s*>/.test(lines[i]) && !isTable(lines[i])) p.push(lines[i++].trim());
    out.push(`<p>${inline(p.join(' '))}</p>`);
  }
  return out.join('\n');
}
