(function () {
  const WA_NUMBER = '919984769037';
  const GMAIL_TO = 'rahulrock1820@gmail.com';
  const SUPPORT_MSG = "Hii ! I'm the user of your portal !";
  const EMAIL_SUBJECT = 'DocStudio Pro Support';

  const isMobileDevice = () => /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent || '');

  // ---------------- HEADER WHATSAPP + GMAIL CONTACT BUTTONS ----------------
  function injectContactButtons() {
    if (document.getElementById('navContactWrap')) return;
    const nav = document.querySelector('.top-nav');
    if (!nav) return;

    const style = document.createElement('style');
    style.textContent = `
      .nav-contact-wrap {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .nav-contact-btn {
        width: 32px;
        height: 32px;
        border-radius: 50%;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        text-decoration: none;
        transition: transform 0.18s ease, box-shadow 0.18s ease, background 0.18s ease;
      }
      .nav-contact-btn.wa {
        background: rgba(37, 211, 102, 0.16);
        border: 1px solid rgba(37, 211, 102, 0.55);
        color: #25d366;
      }
      .nav-contact-btn.wa:hover {
        background: #25d366;
        color: #ffffff;
        transform: translateY(-1px) scale(1.08);
        box-shadow: 0 0 14px rgba(37, 211, 102, 0.55);
      }
      .nav-contact-btn.gm {
        background: rgba(234, 67, 53, 0.16);
        border: 1px solid rgba(234, 67, 53, 0.55);
        color: #f87171;
      }
      .nav-contact-btn.gm:hover {
        background: #ea4335;
        color: #ffffff;
        transform: translateY(-1px) scale(1.08);
        box-shadow: 0 0 14px rgba(234, 67, 53, 0.55);
      }
    `;
    document.head.appendChild(style);

    const wrap = document.createElement('span');
    wrap.id = 'navContactWrap';
    wrap.className = 'nav-contact-wrap';

    // WhatsApp Button (PC -> WhatsApp Web direct inbox | Phone/APK -> WhatsApp App direct inbox)
    const waBtn = document.createElement('button');
    waBtn.type = 'button';
    waBtn.className = 'nav-contact-btn wa';
    waBtn.title = 'Contact Support on WhatsApp';
    waBtn.setAttribute('aria-label', 'WhatsApp Support');
    waBtn.innerHTML = `
      <svg width="17" height="17" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
        <path d="M16.04 3C8.86 3 3.04 8.82 3.04 16c0 2.29.6 4.53 1.74 6.5L3 29l6.68-1.75A12.94 12.94 0 0 0 16.04 29C23.22 29 29.04 23.18 29.04 16S23.22 3 16.04 3zm0 23.62c-2.06 0-4.08-.55-5.84-1.6l-.42-.25-3.96 1.04 1.06-3.86-.27-.44A10.6 10.6 0 0 1 5.42 16c0-5.86 4.77-10.62 10.62-10.62 5.86 0 10.62 4.76 10.62 10.62S21.9 26.62 16.04 26.62zm5.82-7.95c-.32-.16-1.89-.93-2.18-1.04-.29-.11-.5-.16-.72.16-.21.32-.82 1.04-1.01 1.25-.19.21-.37.24-.69.08-.32-.16-1.35-.5-2.57-1.59-.95-.85-1.59-1.9-1.78-2.22-.19-.32-.02-.49.14-.65.14-.14.32-.37.48-.56.16-.19.21-.32.32-.53.11-.21.05-.4-.03-.56-.08-.16-.72-1.73-.98-2.37-.26-.62-.52-.54-.72-.55h-.61c-.21 0-.56.08-.85.4-.29.32-1.12 1.09-1.12 2.66s1.15 3.09 1.31 3.3c.16.21 2.26 3.45 5.48 4.84.77.33 1.37.53 1.83.68.77.24 1.47.21 2.02.13.62-.09 1.89-.77 2.16-1.52.27-.75.27-1.39.19-1.52-.08-.13-.29-.21-.61-.37z"/>
      </svg>
    `;
    waBtn.addEventListener('click', () => {
      const encoded = encodeURIComponent(SUPPORT_MSG);
      const url = isMobileDevice()
        ? `https://wa.me/${WA_NUMBER}?text=${encoded}`
        : `https://web.whatsapp.com/send?phone=${WA_NUMBER}&text=${encoded}`;
      window.open(url, '_blank', 'noopener');
    });

    // Gmail Button (PC -> Gmail Web compose | Phone/APK -> Gmail App compose)
    const gmBtn = document.createElement('button');
    gmBtn.type = 'button';
    gmBtn.className = 'nav-contact-btn gm';
    gmBtn.title = `Email Support (${GMAIL_TO})`;
    gmBtn.setAttribute('aria-label', 'Gmail Support');
    gmBtn.innerHTML = `
      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4-8 5-8-5V6l8 5 8-5v2z"/>
      </svg>
    `;
    gmBtn.addEventListener('click', () => {
      const su = encodeURIComponent(EMAIL_SUBJECT);
      const body = encodeURIComponent(SUPPORT_MSG);
      if (isMobileDevice()) {
        window.location.href = `mailto:${GMAIL_TO}?subject=${su}&body=${body}`;
      } else {
        window.open(
          `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(GMAIL_TO)}&su=${su}&body=${body}`,
          '_blank',
          'noopener'
        );
      }
    });

    wrap.appendChild(waBtn);
    wrap.appendChild(gmBtn);

    const aiBtn = document.getElementById('navAiBtn');
    if (aiBtn) nav.insertBefore(wrap, aiBtn);
    else nav.appendChild(wrap);
  }

  // ---------------- CHROME INSTALLABLE APP (PWA) ----------------
  let deferredPrompt = null;
  window.__docstudioPwaBound = true;

  const isStandalone = () =>
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }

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

  function init() {
    injectContactButtons();
    if (!isStandalone() && /iphone|ipad|ipod/i.test(navigator.userAgent)) {
      const btn = ensureInstallBtn();
      if (btn) btn.style.display = 'inline-flex';
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
