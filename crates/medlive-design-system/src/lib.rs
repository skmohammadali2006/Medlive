//! Shared design foundations and reusable components for Medlive.
pub mod components;
pub mod tokens;
pub const BRAND_NAME: &str = "Medlive";
pub use components::{ChatBubble, ContactPage, ContactRequestData, DocumentRow, EmptyState, InformationPage, InlineAlert, MetricCard, SectionHeading, StatusPill};

/// Shared WebView bridge for Android hardware/gesture back navigation (`"back"`)
/// and top-of-page pull-to-refresh gestures (`"refresh"`).
pub const MOBILE_NAVIGATION_AND_PTR_JS: &str = r#"
(() => {
  if (!window.__medliveBridgeInstalled) {
    window.__medliveBridgeInstalled = true;
    window.__medliveEventQueue = [];
    window.__medliveNotify = null;
    window.__medliveEmit = (type) => {
      if (window.__medliveNotify) {
        const resolve = window.__medliveNotify;
        window.__medliveNotify = null;
        resolve(type);
      } else {
        window.__medliveEventQueue.push(type);
      }
    };

    window.addEventListener('medlive-back', () => {
      window.__medliveEmit('back');
    });

    let startY = 0;
    let pulling = false;
    let triggered = false;
    const ensureIndicator = () => {
      let el = document.getElementById('ml-ptr-indicator');
      if (!el && document.body) {
        el = document.createElement('div');
        el.id = 'ml-ptr-indicator';
        el.className = 'ml-ptr-indicator';
        document.body.appendChild(el);
      }
      return el;
    };
    const hideIndicator = () => {
      const el = document.getElementById('ml-ptr-indicator');
      if (el) {
        el.classList.remove('is-visible');
        el.style.transform = 'translate(-50%, -110%)';
      }
    };

    window.addEventListener('touchstart', (e) => {
      if ((window.scrollY || document.documentElement.scrollTop || 0) <= 2 && e.touches && e.touches.length === 1) {
        startY = e.touches[0].clientY;
        pulling = true;
        triggered = false;
      } else {
        pulling = false;
      }
    }, { passive: true });

    window.addEventListener('touchmove', (e) => {
      if (!pulling || !e.touches || e.touches.length !== 1) return;
      if ((window.scrollY || document.documentElement.scrollTop || 0) > 2) {
        pulling = false;
        hideIndicator();
        return;
      }
      const dy = e.touches[0].clientY - startY;
      if (dy > 14) {
        const el = ensureIndicator();
        if (el) {
          const offset = Math.min(20, Math.round((dy - 14) * 0.35) - 10);
          el.classList.add('is-visible');
          el.style.transform = `translate(-50%, ${Math.max(12, offset)}px)`;
          if (dy >= 72) {
            triggered = true;
            el.textContent = 'Release to refresh';
          } else {
            triggered = false;
            el.textContent = 'Pull to refresh';
          }
        }
      }
    }, { passive: true });

    const finishPull = () => {
      if (!pulling) return;
      pulling = false;
      const el = document.getElementById('ml-ptr-indicator');
      if (triggered) {
        if (el) {
          el.textContent = 'Refreshing…';
          el.classList.add('is-visible');
          el.style.transform = 'translate(-50%, 14px)';
        }
        window.__medliveEmit('refresh');
        setTimeout(hideIndicator, 750);
      } else {
        hideIndicator();
      }
      triggered = false;
    };
    window.addEventListener('touchend', finishPull, { passive: true });
    window.addEventListener('touchcancel', finishPull, { passive: true });
  }

  (async () => {
    while (true) {
      const next = window.__medliveEventQueue.length > 0
        ? window.__medliveEventQueue.shift()
        : await new Promise((resolve) => { window.__medliveNotify = resolve; });
      try { dioxus.send(next); } catch (_) { break; }
    }
  })();
})();
"#;
