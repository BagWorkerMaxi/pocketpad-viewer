// Support: opens a modal with the tip wallet address (copy + QR). The QR is an inline SVG baked into index.html.
const ADDR = '0x6E1c7E9b3eE6029D5C9Cb758C9297a51dFe4fBD4';
const modal = document.getElementById('supModal');
const card = modal && modal.querySelector('.sup-card');
const copyBtn = document.getElementById('supCopy');
const live = document.getElementById('supLive');
let lastFocus = null, copyTimer = 0, hideTimer = 0;

function focusables() {
  return [...card.querySelectorAll('button, [href], input, [tabindex]:not([tabindex="-1"])')].filter((el) => !el.disabled && el.offsetParent !== null);
}

function open(from) {
  if (!modal) return;
  lastFocus = from || document.activeElement;
  clearTimeout(hideTimer);
  modal.hidden = false;
  requestAnimationFrame(() => modal.classList.add('on'));
  document.documentElement.style.overflow = 'hidden';
  setTimeout(() => card.focus({ preventScroll: true }), 30);
}
function close() {
  if (!modal || modal.hidden) return;
  modal.classList.remove('on');
  document.documentElement.style.overflow = '';
  const done = () => { modal.hidden = true; };
  hideTimer = setTimeout(done, 260);
  if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
}

document.addEventListener('click', (e) => {
  const opener = e.target.closest('#supTop, [data-sup-open]');
  if (opener) { e.preventDefault(); open(opener); return; }
  if (e.target.closest('[data-sup-close]')) close();
});

document.addEventListener('keydown', (e) => {
  if (!modal || modal.hidden) return;
  if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
  if (e.key === 'Tab') {
    const f = focusables(); if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === card)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
}, true);

async function copyAddr() {
  let ok = false;
  try { await navigator.clipboard.writeText(ADDR); ok = true; } catch {}
  if (!ok) {
    try {
      const ta = document.createElement('textarea'); ta.value = ADDR; ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0'; document.body.appendChild(ta); ta.select();
      ok = document.execCommand('copy'); ta.remove();
    } catch {}
  }
  clearTimeout(copyTimer);
  copyBtn.classList.toggle('done', ok);
  copyBtn.querySelector('.sup-copy-t').textContent = ok ? 'Copied' : 'Copy failed';
  if (live) live.textContent = ok ? 'Wallet address copied' : 'Could not copy, please copy it manually';
  copyTimer = setTimeout(() => { copyBtn.classList.remove('done'); copyBtn.querySelector('.sup-copy-t').textContent = 'Copy'; }, 2200);
}
copyBtn && copyBtn.addEventListener('click', copyAddr);
