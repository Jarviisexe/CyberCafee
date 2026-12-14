(function () {
  let deferredPrompt = null;

  const isStandalone = () =>
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;

  // 1. Register Service Worker for Chrome PWA Installability
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }

  // 2. Add sleek "📲 Install App" button in Top Navbar
  function ensureInstallBtn() {
    if (isStandalone()) return null;
    let btn = document.getElementById('navInstallBtn');
    if (btn) return btn;

    const nav = document.querySelector('.top-nav');
    if (!nav) return null;

    btn = document.createElement('button');
    btn.id = 'navInstallBtn';
    btn.type = 'button';
    btn.textContent = '📲 Install App';
    btn.style.cssText = [
      'display:none',
      'align-items:center',
      'gap:5px',
      'padding:6px 13px',
      'border-radius:999px',
      'border:1px solid rgba(16,185,129,0.55)',
      'background:linear-gradient(135deg,rgba(5,150,105,0.28),rgba(16,185,129,0.22))',
      'color:#6ee7b7',
      'font-size:0.78rem',
      'font-weight:800',
      'cursor:pointer',
      'transition:all 0.18s'
    ].join(';');

    btn.addEventListener('click', async () => {
      if (deferredPrompt) {
        deferredPrompt.prompt();
        const { outcome } = await deferredPrompt.userChoice;
        deferredPrompt = null;
        if (outcome === 'accepted') {
          btn.style.display = 'none';
          window.showToast?.('🎉 DocStudio Pro App Installing...');
        }
        return;
      }

      const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
      if (isIOS) {
        window.showToast?.('iPhone: Safari Share (⬆️) → "Add to Home Screen" dabao!');
      } else {
        window.showToast?.('Chrome Menu (⋮) → "Install app" ya "Add to Home screen" dabao!');
      }
    });

    const pill = nav.querySelector('.nav-pill');
    if (pill) nav.insertBefore(btn, pill);
    else nav.appendChild(btn);
    return btn;
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    const btn = ensureInstallBtn();
    if (btn) btn.style.display = 'inline-flex';
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    const btn = document.getElementById('navInstallBtn');
    if (btn) btn.style.display = 'none';
    window.showToast?.('✅ DocStudio Pro App Installed!');
  });

  // On iOS Safari (no beforeinstallprompt), still show Install button with guide
  window.addEventListener('DOMContentLoaded', () => {
    if (!isStandalone() && /iphone|ipad|ipod/i.test(navigator.userAgent)) {
      const btn = ensureInstallBtn();
      if (btn) btn.style.display = 'inline-flex';
    }
  });
})();
