// Growth timeline: one Pocket's whole story, read from the contract's event log (see scripts/timeline.mjs).
// Static JSON shards, no wallet connect, no paid APIs. Every date shown is a real chain date (UTC).
const EXPLORER = 'https://robinhoodchain.blockscout.com';
const IMG = 'https://api.pocketpad.io/img/pocket';
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (a) => a ? a.slice(0, 6) + '…' + a.slice(-4) : '';
const fmtN = (n) => Number(n).toLocaleString('en-US');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dateOf = (t) => { const d = new Date(t * 1000); return `${MON[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`; };
const timeOf = (t) => { const d = new Date(t * 1000); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`; };
const stamp = (t) => `<time datetime="${new Date(t * 1000).toISOString()}"><b>${dateOf(t)}</b><span>${timeOf(t)}</span></time>`;
const span = (a, b) => { const s = Math.max(0, b - a); const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600); return d >= 1 ? (d === 1 ? '1 day' : `${d} days`) : h >= 1 ? (h === 1 ? '1 hour' : `${h} hours`) : 'under an hour'; };
const MINT = { p: 'Minted', r: 'Minted from the reserve', a: 'Minted from the allowlist' };

let A = null, root = null, meta = null, shards = new Map(), token = 0, baseTitle = null;

async function loadMeta() { if (!meta) { const r = await fetch('/data/timeline/index.json'); if (!r.ok) throw new Error('index'); meta = await r.json(); } return meta; }
async function loadShard(id) {
  const m = await loadMeta(), k = Math.floor((id - 1) / m.shard);
  if (!shards.has(k)) shards.set(k, fetch(`/data/timeline/${k}.json`).then((r) => { if (!r.ok) throw new Error('shard'); return r.json(); }).catch((e) => { shards.delete(k); throw e; }));
  return (await shards.get(k))[id] || [];
}

function artHTML(p) {
  const sg = A.atlas?.()?.segments?.[p.seg], c = sg?.cells?.[p.i];
  if (c && sg) {
    const [x, y, w, h, stem] = c, s = Math.max(4, Math.floor(150 / Math.max(w, h)));
    if (stem === p.c) return `<div class="tl-art" role="img" aria-label="Pocket #${p.i} art" style="width:${w * s}px;height:${h * s}px;background-image:url(/atlas/${sg.day}?v=${A.atlas().v});background-size:${sg.w * s}px ${sg.h * s}px;background-position:-${x * s}px -${y * s}px"></div>`;
  }
  return p.c ? `<img class="tl-art tl-img" alt="Pocket #${p.i} art" src="${IMG}/${p.i}/sprite/${p.c}.png">` : '<div class="tl-art" aria-hidden="true"></div>';
}

const ownerLink = (a) => `<a class="tl-addr" href="#/wrapped/wallet/${a}" title="${a}">${short(a)}</a>`;
const txLink = (h) => h ? `<a class="tl-tx" href="${EXPLORER}/tx/${h}" target="_blank" rel="noopener">Transaction ↗</a>` : '';

// events -> [{ type, … }] grouped per owner stretch
function buildStory(ev, p, head) {
  const chapters = []; let cur = null;
  for (const e of ev) {
    if (e[0] === 'm') { cur = { owner: e[2], from: e[1], rows: [], via: 'mint' }; chapters.push(cur); cur.rows.push({ k: 'mint', t: e[1], tx: e[3], src: e[4] }); }
    else if (e[0] === 't') { if (cur) cur.to = e[1]; cur = { owner: e[3], from: e[1], rows: [], via: 'transfer' }; chapters.push(cur); cur.rows.push({ k: 'hand', t: e[1], tx: e[4], prev: e[2], reset: e[5] }); }
    else if (cur) {
      if (e[0] === 's') cur.rows.push({ k: 'plant', t: e[1] });
      else if (e[0] === 'w') cur.rows.push({ k: 'water', first: e[1], last: e[2], n: e[3], days: e[4], streak: e[5], lapses: e[6] });
      else if (e[0] === 'd') cur.rows.push({ k: 'spirit', t: e[1], ord: e[2], rank: e[3] });
    }
  }
  if (cur) cur.to = null;
  return chapters;
}

function stageStrip(ev, p, headAt) {
  const mint = ev.find((e) => e[0] === 'm'), plant = ev.find((e) => e[0] === 's'), died = ev.find((e) => e[0] === 'd');
  const items = [
    { k: 'Seed', t: mint ? mint[1] : null, sub: mint ? 'Minted' : '', on: !!mint },
    { k: 'Plant', t: plant ? plant[1] : null, sub: plant ? 'First planted' : 'Not planted yet', on: !!plant },
    { k: 'Spirit', t: died ? died[1] : null, sub: died ? 'Became a spirit' : 'Not yet', on: !!died },
  ];
  const now = p.seg === 'reveal' ? 'Spirit' : p.seg === 'plant' ? 'Plant' : 'Seed';
  return `<ol class="tl-stages" aria-label="Stages reached">${items.map((s) => `<li class="${s.on ? 'on' : ''}${s.k === now ? ' now' : ''}"><i aria-hidden="true"></i><span class="k">${s.k}</span><span class="sub">${esc(s.sub)}</span>${s.t ? `<span class="d">${dateOf(s.t)}</span>` : ''}</li>`).join('')}</ol>`;
}

function rowHTML(r) {
  if (r.k === 'mint') return `<li class="tl-row mint"><i class="dot" aria-hidden="true"></i><div class="when">${stamp(r.t)}</div><div class="what"><h4>${MINT[r.src] || 'Minted'}</h4><p>Pocket created and sent to this owner.</p>${txLink(r.tx)}</div></li>`;
  if (r.k === 'hand') return `<li class="tl-row hand"><i class="dot" aria-hidden="true"></i><div class="when">${stamp(r.t)}</div><div class="what"><h4>Changed hands</h4><p>From ${ownerLink(r.prev)}${r.reset ? ' · <span class="tl-tag">Back to a seed</span>' : ''}</p>${txLink(r.tx)}</div></li>`;
  if (r.k === 'plant') return `<li class="tl-row plant"><i class="dot" aria-hidden="true"></i><div class="when">${stamp(r.t)}</div><div class="what"><h4>Planted</h4><p>The seed was watered for the first time and became a plant.</p></div></li>`;
  if (r.k === 'water') {
    const bits = [`Watered on ${fmtN(r.days)} ${r.days === 1 ? 'day' : 'days'}`, `longest streak ${fmtN(r.streak)} ${r.streak === 1 ? 'day' : 'days'}`];
    if (r.lapses) bits.push(`${fmtN(r.lapses)} ${r.lapses === 1 ? 'lapse' : 'lapses'}`);
    return `<li class="tl-row water"><i class="dot" aria-hidden="true"></i><div class="when">${r.first === r.last ? stamp(r.last) : `<time><b>${dateOf(r.first)}</b><span>to ${dateOf(r.last)}</span></time>`}</div><div class="what"><h4>Watering</h4><p>${bits.join(' · ')}</p><p class="sub">Last watered ${dateOf(r.last)}, ${timeOf(r.last)}</p></div></li>`;
  }
  if (r.k === 'spirit') return `<li class="tl-row spirit"><i class="dot" aria-hidden="true"></i><div class="when">${stamp(r.t)}</div><div class="what"><h4>Became a spirit</h4><p>Death order #${fmtN(r.ord)} · Spirit rank ${fmtN(r.rank)} <span class="sub">(1 is rarest)</span></p></div></li>`;
  return '';
}

function chapterHTML(c, i, n, headAt) {
  const end = c.to || headAt;
  const label = c.via === 'mint' ? 'First owner' : `Owner ${i + 1}`;
  return `<section class="tl-chap" aria-label="${label}">
    <header class="tl-chead"><span class="tl-no">${label}</span>${ownerLink(c.owner)}<span class="tl-held">${c.to ? 'Held ' : 'Holding for '}${span(c.from, end)}</span></header>
    <ol class="tl-rows">${c.rows.map(rowHTML).join('')}</ol></section>`;
}

function paint(p, ev) {
  const st = $('#tlOut', root); if (!st) return;
  const m = meta, chapters = buildStory(ev, p, m.head), owners = chapters.length;
  const mint = ev.find((e) => e[0] === 'm');
  const plants = ev.filter((e) => e[0] === 's').length;
  const stageName = p.seg === 'reveal' ? 'Spirit' : p.seg === 'plant' ? 'Plant' : 'Seed';
  const tail = chapters.length ? chapters[chapters.length - 1] : null;
  const owner = p.o || (tail && tail.owner);
  const kv = [
    ['Minted', mint ? dateOf(mint[1]) : 'Not found'],
    ['Owners', owners ? fmtN(owners) : '–'],
    ['Times planted', fmtN(plants)],
    ['Now', stageName],
  ];
  st.innerHTML = `
    <article class="tl-card">
      <div class="tl-hero">
        <div class="tl-artwrap">${artHTML(p)}</div>
        <div class="tl-id">
          <p class="eyebrow">${stageName}${p.kind ? ' · ' + esc(p.kind) : ''}</p>
          <h2>Pocket #${p.i}</h2>
          ${p.s?.name ? `<p class="tl-name">${esc(p.s.name)}</p>` : ''}
          <dl class="tl-kv">${kv.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
        </div>
      </div>
      ${stageStrip(ev, p, m.headAt)}
    </article>
    ${chapters.length ? `<div class="tl-story">${chapters.map((c, i) => chapterHTML(c, i, owners, m.headAt)).join('')}
      <section class="tl-chap tl-now" aria-label="Today"><ol class="tl-rows"><li class="tl-row now"><i class="dot" aria-hidden="true"></i><div class="when"><time><b>Today</b><span>${stageName}</span></time></div><div class="what"><h4>${stageName}${p.seg === 'plant' && p.sk != null ? `, ${fmtN(p.sk)}-day streak` : ''}</h4><p>${owner ? `Owned by ${ownerLink(owner)}` : ''}</p><a class="tl-open" href="#/${{ seed: 'soil', plant: 'garden', reveal: 'heaven' }[p.seg]}/${p.i}">Open Pocket #${p.i}</a></div></li></ol></section></div>`
    : `<p class="tl-empty">No history was found for this Pocket yet.</p>`}
    <p class="tl-foot">Read from the Pocket contract's event log on Robinhood Chain, up to ${dateOf(m.headAt)}, ${timeOf(m.headAt)}. Dates are UTC. Minting and hand-over times are block times; planting, watering and spirit times come from the events themselves. Each owner stretch shows watering as one summary. The art is the Pocket's current look; earlier art and sale prices aren't part of the log.</p>`;
}

async function render(id) {
  const my = ++token; const out = $('#tlOut', root), err = $('.tl-err', root);
  err.textContent = '';
  try { if (A.ready) await Promise.race([A.ready(), new Promise((r) => setTimeout(r, 8000))]); } catch {}
  const p = A.byId().get(id);
  if (!p) { out.innerHTML = ''; err.textContent = 'Type a Pocket number from 1 to 2500.'; return; }
  out.innerHTML = '<div class="tl-skel" aria-hidden="true"><i></i><i></i><i></i></div>';
  try {
    const [ev] = await Promise.all([loadShard(id), loadMeta()]);
    if (my !== token) return;
    paint(p, ev);
    document.title = `Pocket #${id} growth timeline`;
  } catch { if (my === token) { out.innerHTML = ''; err.innerHTML = 'The timeline could not load right now. <a href="#/timeline/' + id + '">Try again</a>'; } }
}

export function openTimeline(app, id) {
  A = app; root = document.getElementById('timeline'); if (!root) return;
  if (baseTitle == null) baseTitle = document.title;
  root.innerHTML = `<div class="tl-shell">
    <form class="tl-go" autocomplete="off"><input name="id" type="text" inputmode="numeric" maxlength="4" placeholder="Pocket number (1–2500)" aria-label="Pocket number"><button type="submit">Show</button></form>
    <p class="tl-err" role="status"></p><div id="tlOut"></div></div>`;
  const input = $('input[name=id]', root);
  $('form', root).addEventListener('submit', (e) => {
    e.preventDefault(); const n = Number(input.value.trim().replace(/^#/, ''));
    if (Number.isInteger(n) && n >= 1 && n <= 2500) location.hash = `#/timeline/${n}`; else { $('.tl-err', root).textContent = 'Type a Pocket number from 1 to 2500.'; input.focus(); }
  });
  const n = id == null ? NaN : Number(id);
  if (id != null && /^\d+$/.test(String(id)) && n >= 1 && n <= 2500) { input.value = String(n); render(n); }
  else { if (id != null && id !== '') $('.tl-err', root).textContent = 'Type a Pocket number from 1 to 2500.'; input.focus(); }
}
export function closeTimeline() { token++; if (root) root.innerHTML = ''; if (baseTitle != null) document.title = baseTitle; }
