//! Pure-Rust shared clinical design foundations, SVG icons, and reusable components for Medlive.
pub mod components;
mod i18n;
pub mod icons;
pub mod tokens;

pub const BRAND_NAME: &str = "Medlive";

pub use components::{
    BentoHeroTile, BentoSubTile, BottomTabButton, CareShortcutTile, ChatBubble,
    ClinicalWordmarkFooter, ContactPage, ContactRequestData, DocumentRow, Emergency112Banner,
    EmptyState, InformationPage, InlineAlert, LiveAudioTranscriberCard, MetricCard,
    NoInternetScreen, OnboardingCarousel, OnboardingSlide, OnlineStatusMorphSwitch,
    PeekBannerItem, PeekBannerTone, PeekLiveBannerRail, AccountMenuRow, SectionHeading,
    StatusPill, SymptomTriageChip, TranscriptSummaryView, TranscriptTurnView, TrustStrip,
};
pub use icons::{ClinicalIcon, ConcernArtwork, SvgIcon};
pub use tokens::{
    clinical_stylesheet, filter_concerns, infer_specialty_for_query, ClinicalConcern,
    CLINICAL_CONCERNS,
};

/// Shared WebView bridge for Android hardware/gesture back navigation (`"back"`)
/// and top-of-page pull-to-refresh gestures (`"refresh"`).
pub const MOBILE_NAVIGATION_AND_PTR_JS: &str = r#"
(() => {
  if (!window.__medliveBridgeInstalled) {
    window.__medliveBridgeInstalled = true;
    // Load Google Fonts asynchronously after initial frame so cold launch never stalls on network font CSS.
    if (!document.getElementById('ml-async-fonts')) {
      setTimeout(() => {
        if (document.getElementById('ml-async-fonts') || !document.head) return;
        const link = document.createElement('link');
        link.id = 'ml-async-fonts';
        link.rel = 'stylesheet';
        link.href = 'https://fonts.googleapis.com/css2?family=Lato:wght@400;700;900&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap';
        link.media = 'print';
        link.onload = () => { link.media = 'all'; };
        document.head.appendChild(link);
      }, 60);
    }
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

    window.addEventListener('offline', () => {
      window.__medliveEmit('net_offline');
    });
    window.addEventListener('online', () => {
      window.__medliveEmit('net_online');
    });
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      window.__medliveEmit('net_offline');
    }

    window.addEventListener('medlive-push', (e) => {
      try {
        const detail = e && e.detail ? e.detail : '';
        const payload = typeof detail === 'string' ? detail : JSON.stringify(detail || {});
        if (payload) {
          window.__medliveEmit('push:' + payload);
        }
      } catch (_) {}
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

    let lastScrollY = window.scrollY || document.documentElement.scrollTop || 0;
    const onAnyScroll = (ev) => {
      const target = ev && ev.target;
      const y = (target === document || target === document.documentElement || target === document.body)
        ? (window.scrollY || document.documentElement.scrollTop || 0)
        : (target && typeof target.scrollTop === 'number' ? target.scrollTop : (window.scrollY || 0));
      const fab = document.getElementById('ml-walk-fab');
      if (fab) {
        if (y > lastScrollY + 7 && y > 32) {
          fab.classList.add('is-hidden');
        } else if (y < lastScrollY - 5 || y <= 20) {
          fab.classList.remove('is-hidden');
        }
      }
      lastScrollY = Math.max(0, y);
    };
    document.addEventListener('scroll', onAnyScroll, { passive: true, capture: true });

    const unlockMedia = () => {
      try {
        const C = window.AudioContext || window.webkitAudioContext;
        if (C) {
          if (!window.__medliveAudioUnlockCtx || window.__medliveAudioUnlockCtx.state === 'closed') {
            window.__medliveAudioUnlockCtx = new C();
          }
          if (window.__medliveAudioUnlockCtx.state === 'suspended') {
            window.__medliveAudioUnlockCtx.resume().catch(() => {});
          }
        }
        window.medliveAudio?.resume?.();
      } catch (_) {}
    };
    document.addEventListener('pointerdown', unlockMedia, { capture: true, passive: true });
    document.addEventListener('touchstart', unlockMedia, { capture: true, passive: true });
    document.addEventListener('click', unlockMedia, { capture: true, passive: true });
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

/// Generates a WebView JavaScript snippet that smoothly scrolls every `.ml-peek-rail` banner
/// track to the requested `index`, wrapping cleanly back to slide `0` and pausing auto-scroll
/// briefly if the user has recently swiped manually (unless `force` is `true`).
pub fn scroll_carousel_to_js(index: usize, force: bool) -> String {
    format!(
        r#"(() => {{
  const rails = document.querySelectorAll('.ml-live-carousel .ml-peek-rail');
  const instantReset = (rail, targetLeft) => {{
    rail.style.scrollBehavior = 'auto';
    rail.style.scrollSnapType = 'none';
    rail.scrollLeft = targetLeft;
    void rail.offsetHeight;
    requestAnimationFrame(() => {{
      rail.style.scrollBehavior = '';
      rail.style.scrollSnapType = '';
    }});
  }};
  rails.forEach((rail) => {{
    const slides = rail.children;
    if (!slides || slides.length === 0) return;
    const realCount = Number(rail.dataset.realCount || slides.length);
    if (!rail.dataset.touchBound) {{
      rail.dataset.touchBound = '1';
      const pauseAuto = () => {{ rail.dataset.userTouchedUntil = String(Date.now() + 6500); }};
      rail.addEventListener('touchstart', pauseAuto, {{ passive: true }});
      rail.addEventListener('wheel', pauseAuto, {{ passive: true }});
      let manualWrapTimer = null;
      rail.addEventListener('scroll', () => {{
        const rc = Number(rail.dataset.realCount || rail.children.length);
        if (rc <= 1 || rail.children.length <= rc) return;
        const cloneSlide = rail.children[rc];
        if (!cloneSlide) return;
        const secondClone = rail.children[rc + 1];
        const firstCloneReached = rail.scrollLeft >= cloneSlide.offsetLeft - 6;
        if (firstCloneReached) {{
          clearTimeout(manualWrapTimer);
          manualWrapTimer = setTimeout(() => {{
            const currentLeft = rail.scrollLeft;
            const cloneIndex = secondClone && currentLeft >= secondClone.offsetLeft - 6 ? rc + 1 : rc;
            const realIndex = cloneIndex - rc;
            const matchingRealSlide = rail.children[realIndex];
            const reachedClone = rail.children[cloneIndex];
            if (!matchingRealSlide || !reachedClone) return;
            if (currentLeft >= reachedClone.offsetLeft - 6) {{
              instantReset(rail, matchingRealSlide.offsetLeft);
              rail.dataset.lastIdx = String(realIndex);
            }}
          }}, 240);
        }} else {{
          clearTimeout(manualWrapTimer);
        }}
      }}, {{ passive: true }});
    }}
    if (!{force} && rail.dataset.userTouchedUntil && Date.now() < Number(rail.dataset.userTouchedUntil)) {{
      return;
    }}
    if ({force}) {{
      rail.dataset.userTouchedUntil = '0';
    }}
    const prevIdx = Number(rail.dataset.lastIdx ?? -1);
    const idx = {index} % realCount;
    const isForwardWrap = !{force} && realCount > 1 && prevIdx === realCount - 1 && idx === 0 && slides.length > realCount;
    const targetSlide = isForwardWrap ? slides[realCount] : slides[idx];
    if (!targetSlide) return;
    const maxLeft = Math.max(0, rail.scrollWidth - rail.clientWidth);
    const left = Math.max(0, Math.min(maxLeft, targetSlide.offsetLeft));
    if (rail.__wrapResetTimer) {{
      clearTimeout(rail.__wrapResetTimer);
      rail.__wrapResetTimer = null;
    }}
    if ({force} && prevIdx === -1) {{
      instantReset(rail, left);
      rail.dataset.lastIdx = String(idx);
      return;
    }}
    rail.scrollTo({{ left, behavior: 'smooth' }});
    rail.dataset.lastIdx = String(idx);
    if (isForwardWrap) {{
      let done = false;
      const finishWrap = () => {{
        if (done) return;
        done = true;
        if (rail.__wrapResetTimer) {{
          clearTimeout(rail.__wrapResetTimer);
          rail.__wrapResetTimer = null;
        }}
        if (rail.dataset.userTouchedUntil && Date.now() < Number(rail.dataset.userTouchedUntil)) return;
        instantReset(rail, 0);
      }};
      rail.addEventListener('scrollend', finishWrap, {{ once: true }});
      rail.__wrapResetTimer = setTimeout(finishWrap, 720);
    }}
  }});
}})();"#,
        force = if force { "true" } else { "false" },
        index = index,
    )
}

/// Formats an ISO-8601 timestamp into a concise IST date & time string (e.g. `08 Dec 2026 · 12:10 PM`).
pub fn format_short_datetime(iso: &str) -> String {
    let trimmed = iso.trim();
    if trimmed.len() < 16 {
        return trimmed.to_string();
    }
    // The fixed-position ISO date parser below slices at byte offsets. Reject
    // malformed non-ASCII input before slicing so UTF-8 boundaries cannot panic.
    if !trimmed.is_ascii() {
        return trimmed.to_string();
    }
    let bytes = trimmed.as_bytes();
    if bytes.get(4) != Some(&b'-')
        || bytes.get(7) != Some(&b'-')
        || !matches!(bytes.get(10), Some(b'T' | b' '))
        || bytes.get(13) != Some(&b':')
    {
        return trimmed.to_string();
    }
    let Ok(mut year) = trimmed[0..4].parse::<i32>() else {
        return trimmed.to_string();
    };
    let Ok(mut month) = trimmed[5..7].parse::<u32>() else {
        return trimmed.to_string();
    };
    let Ok(mut day) = trimmed[8..10].parse::<u32>() else {
        return trimmed.to_string();
    };
    let Ok(hour) = trimmed[11..13].parse::<u32>() else {
        return trimmed.to_string();
    };
    let Ok(minute) = trimmed[14..16].parse::<u32>() else {
        return trimmed.to_string();
    };
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 {
        return trimmed.to_string();
    }

    let is_utc = trimmed.ends_with('Z') || trimmed.ends_with("+00:00") || trimmed.ends_with("+0000");
    let mut total_mins = (hour * 60 + minute) + if is_utc { 330 } else { 0 };
    if total_mins >= 1440 {
        total_mins -= 1440;
        let is_leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
        let max_days = match month {
            1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
            4 | 6 | 9 | 11 => 30,
            2 => if is_leap { 29 } else { 28 },
            _ => 30,
        };
        day += 1;
        if day > max_days {
            day = 1;
            month += 1;
            if month > 12 {
                month = 1;
                year += 1;
            }
        }
    }

    let out_hour24 = total_mins / 60;
    let out_min = total_mins % 60;
    let (meridiem, out_hour12) = match out_hour24 {
        0 => ("AM", 12),
        1..=11 => ("AM", out_hour24),
        12 => ("PM", 12),
        _ => ("PM", out_hour24 - 12),
    };
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let mon = MONTHS[(month - 1) as usize];
    format!("{day:02} {mon} {year} · {out_hour12:02}:{out_min:02} {meridiem}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_datetime_formats_utc_to_ist_cleanly() {
        assert_eq!(
            format_short_datetime("2026-12-08T06:40:12.345678+00:00"),
            "08 Dec 2026 · 12:10 PM"
        );
        assert_eq!(
            format_short_datetime("2026-12-31T20:00:00Z"),
            "01 Jan 2027 · 01:30 AM"
        );
    }

    #[test]
    fn malformed_non_ascii_datetime_is_returned_without_panicking() {
        assert_eq!(format_short_datetime("2026-12-11T0বাংলা"), "2026-12-11T0বাংলা");
    }

    #[test]
    fn stylesheet_includes_medlive_clinical_tokens_and_ptr() {
        let css = clinical_stylesheet();
        assert!(css.contains("#23338E"));
        assert!(css.contains("#1976D2"));
        assert!(css.contains("Camphor"));
        assert!(css.contains(".ml-bento-sheet"));
        assert!(css.contains(".ml-peek-rail"));
        assert!(css.contains(".ml-concern-rail"));
        assert!(css.contains(".ml-splash"));
        assert!(css.contains(".ml-brand-footer-canvas"));
        assert!(css.contains(".ml-walk-fab"));
        assert!(css.contains(".ml-walk-hero"));
        assert!(css.contains(".ml-walk-svg-chart"));
        assert!(css.contains(".ml-seg-control"));
        assert!(css.contains(".ml-faq-item"));
        assert!(css.contains(".ml-celebrate-card"));
        assert!(css.contains(".ml-modal-sheet"));
        assert!(css.contains(".ml-ptr-indicator"));
        assert!(MOBILE_NAVIGATION_AND_PTR_JS.contains("ml-walk-fab"));
        assert!(MOBILE_NAVIGATION_AND_PTR_JS.contains("medlive-push"));
        assert!(css.contains("prefers-color-scheme: dark"));
    }

    #[test]
    fn carousel_scroll_script_targets_peek_rail() {
        let js = scroll_carousel_to_js(2, true);
        assert!(js.contains(".ml-live-carousel .ml-peek-rail"));
        assert!(js.contains("scrollTo"));
    }

    #[test]
    fn symptom_triage_catalog_matches_keywords_and_specialties() {
        assert_eq!(CLINICAL_CONCERNS.len(), 8);
        assert_eq!(infer_specialty_for_query("high fever and chills"), Some("General Medicine"));
        assert_eq!(infer_specialty_for_query("itchy skin rash"), Some("Dermatology"));
        assert_eq!(infer_specialty_for_query("child vaccination"), Some("Pediatrics"));
        assert_eq!(filter_concerns("").len(), 8);
        assert!(!filter_concerns("cough").is_empty());
    }
}
