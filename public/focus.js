// ============================================================
//  Spatial focus engine — makes MARQUEE feel like a 10-ft
//  Apple-TV interface. Arrow keys / a TV remote move a single
//  glowing, scaled "focused" item; the rest of the field dims.
//  Enter activates it (a real click); Backspace is the Menu/Back
//  button. Purely DOM-driven and decoupled from app.js: it works
//  on whatever is on screen and activates by dispatching clicks,
//  so every existing card/button keeps its behavior.
// ============================================================
(function () {
  // The things a remote can land on. Curated so we never focus a
  // control nested inside a bigger one (e.g. the ▶ inside a card) —
  // the ancestor rule below keeps only the outermost target.
  const SELECTOR = [
    // .hero-dot is deliberately NOT here. The rotating tiles on the marquee are
    // an indicator, not a destination: making them focusable put a row of stops
    // between the hero and the first real row, which is what made vertical
    // navigation feel like it was jumping around. The carousel rotates itself.
    '.card', '.coll-card', '.req-card', '.nav-link', '.see-all', '.season-card',
    '.episode', '.rec', '.trailer-card', '.tab', '.az', '.frow',
    '.btn', '.close', '.detail-close', '.icon-btn', '.rm', '#update-pill',
    '.src-chip', // Settings ▸ Streaming source toggles — without this the remote can't leave the tab row
    '.nav-search', '.req-input', '.dp-select', '.req-qsel select', '.sa-input', // Settings text fields
    '.auth-input', '.auth-toggle'
  ].join(',');

  let current = null;   // the focused element
  let navMode = false;  // true once the remote/arrows are in use

  const rectOf = (el) => el.getBoundingClientRect();
  const isVisible = (el) => {
    if (!el || !el.getClientRects().length) return false;
    const r = rectOf(el);
    return r.width > 1 && r.height > 1;
  };

  // Which layer owns focus right now: an open modal traps focus inside
  // itself, then the full-page detail view, otherwise the main browse.
  // Returns null when focus should be suspended entirely (video player /
  // update overlay have their own keyboard handling).
  function scope() {
    if (document.querySelector('.vp')) return null;
    if (!document.getElementById('update-overlay').classList.contains('hidden')) return null;
    // The login overlay traps focus inside itself (its fields, not the nav behind it).
    const auth = document.getElementById('auth');
    if (auth && !auth.classList.contains('hidden')) return auth;
    const modal = [...document.querySelectorAll('.modal')].find((m) => !m.classList.contains('hidden'));
    if (modal) return modal;
    const detail = document.getElementById('detail');
    if (!detail.classList.contains('hidden')) return detail;
    return document.body;
  }

  function candidates(root) {
    const all = [...root.querySelectorAll(SELECTOR)];
    return all.filter((el) => {
      if (!isVisible(el)) return false;
      // Drop anything that lives inside another candidate (outermost wins).
      const ancestor = el.parentElement && el.parentElement.closest(SELECTOR);
      return !(ancestor && root.contains(ancestor));
    });
  }

  // Horizontal traversal stays inside the current row/track/grid so a remote
  // moves card-to-card predictably (and wraps at the ends). Vertical traversal
  // is free to cross between these groups.
  const HGROUP = '.row-track, .lib-grid, .dp-hscroll, .season-cards, .nav-links, .hero-actions, .hero-dots, .dp-actions, .tabs';

  // Best candidate in a direction: nearest along the travel axis, strongly
  // preferring items aligned on the cross axis so columns/rows stay put.
  function pick(dir, root) {
    const cur = rectOf(current);
    const cx = cur.left + cur.width / 2, cy = cur.top + cur.height / 2;
    const horizontal = dir === 'left' || dir === 'right';
    // See all belongs to its row, even though it sits in the header and so has
    // no horizontal group of its own. Without this it drifts into whichever
    // card happens to lie beside it, which is worse than not moving.
    if (horizontal && current.classList.contains('see-all')) {
      if (dir === 'left') return null;
      const ownRow = current.closest('.row');
      return ownRow ? ownRow.querySelector('.row-track .card') : null;
    }
    const inNav = !!current.closest('.nav');
    const inRail = !!current.closest('.az-rail');
    const grp = horizontal ? current.closest(HGROUP) : null;
    let best = null, bestScore = Infinity;
    const vert = [];
    for (const el of candidates(root)) {
      if (el === current) continue;
      // The top ribbon is its own zone: arrows never cross into it from the
      // content, and only Down leaves it (Back is the way up). See back().
      const elNav = !!el.closest('.nav');
      if (inNav) { if (dir === 'down' ? elNav : !elNav) continue; }
      else if (elNav) continue;
      // The A-Z rail is a zone of its own too. Nothing may drift into it by
      // score: it's a `position: fixed` strip down the right edge, so there is
      // always a letter just below wherever you are, and from the last row of
      // the library grid Down used to leave the grid and land on a letter —
      // off the picture, on a TV that crops its edges. You go in with Right
      // from a grid card and come out with Left; both rules are at the end of
      // this function.
      const elRail = !!el.closest('.az-rail');
      if (inRail !== elRail) continue;
      if (grp && !inNav && el.closest(HGROUP) !== grp) continue;   // keep horizontal in-row
      const r = rectOf(el);
      const dx = r.left + r.width / 2 - cx;
      const dy = r.top + r.height / 2 - cy;
      if (horizontal) {
        let along, cross;
        if (dir === 'right') { if (dx <= 1) continue; along = dx; cross = Math.abs(dy); }
        else { if (dx >= -1) continue; along = -dx; cross = Math.abs(dy); }
        const score = along + cross * 3;
        if (score < bestScore) { bestScore = score; best = el; }
      } else {
        // A row's header (its See all) sits between one row's cards and the
        // next row's, so treating it as a vertical stop made Down appear to
        // halt in the gap between rows. It's reachable horizontally instead —
        // see the left-of-the-first-card rule at the end of this function.
        if (el.closest('.row-head')) continue;
        // Leaving a row is measured against the current item's OWN height, not
        // a centre delta. Cards in one row differ in height and the focused one
        // is scaled up, so two items in the same row can have centres tens of
        // pixels apart — which is what made Down walk sideways along the row
        // you were already in instead of leaving it.
        // The A-Z rail is the one column where that 24px floor is bigger than
        // the pitch between two items: its letters sit 16px apart, so a 24px
        // floor skipped every other one (Q → S → U) and the rail could not be
        // walked letter by letter. Inside the rail, the letter's own height is
        // the step.
        const step = inRail ? 2 : Math.max(24, cur.height * 0.5);
        if (dir === 'down' ? r.top <= cur.top + step : r.top >= cur.top - step) continue;
        vert.push({ el, r });
      }
    }
    // Vertical movement is ROW-AWARE, not a nearest-neighbour score. Scoring by
    // distance let a card near the right edge slide diagonally past an entire
    // row whenever nothing sat exactly above it — which is what made Up feel
    // like it skipped a level or landed somewhere arbitrary. Instead: take the
    // nearest row BAND in that direction, then the item in it that actually
    // lines up with where you are.
    if (!horizontal) {
      if (!vert.length) return null;
      vert.sort((a, b) => (dir === 'down' ? a.r.top - b.r.top : b.r.top - a.r.top));
      const anchor = vert[0].r.top;
      const band = vert.filter((x) => Math.abs(x.r.top - anchor) <= 40);
      // A carousel row is entered at its START, not at whatever card happens to
      // sit under you. These rows scroll independently, so "aligned with where
      // you were" lands somewhere arbitrary in the middle of a row that was left
      // scrolled from an earlier visit — which reads as focus jumping about.
      // Grids are different and keep column alignment: dropping to the far left
      // of a grid every time would be its own kind of wrong.
      const CAROUSEL = '.row-track, .dp-hscroll, .season-cards';
      const track = band[0].el.closest(CAROUSEL);
      if (track) {
        let first = null;
        for (const { el, r } of band) {
          if (el.closest(CAROUSEL) !== track) continue;
          if (!first || r.left < first.r.left) first = { el, r };
        }
        if (first) return first.el;
      }

      let pickBest = null, pickD = Infinity;
      for (const { el, r } of band) {
        // Prefer something horizontally overlapping the current item, but rank
        // WITHIN that by how well it actually lines up. Scoring every
        // overlapping card as a flat 0 meant they all tied and the first one in
        // DOM order won — which is why focus kept landing in the middle of the
        // row instead of directly above or below where you were.
        const overlap = Math.min(cur.right, r.right) - Math.max(cur.left, r.left);
        const off = Math.abs(r.left + r.width / 2 - cx);
        const d = overlap > 0 ? off : 100000 + off;
        if (d < pickD) { pickD = d; pickBest = el; }
      }
      return pickBest;
    }
    // See all lives one step LEFT of its row's first card, now that it's out of
    // the vertical path. Row wrapping only kicks in when this returns nothing,
    // so it has to be offered before giving up.
    if (horizontal && !best) {
      if (dir === 'left') {
        const track = current.closest('.row-track');
        const head = track && track.parentElement ? track.parentElement.querySelector('.see-all') : null;
        if (head && isVisible(head)) return head;
      } else if (current.classList.contains('see-all')) {
        const row = current.closest('.row');
        const firstCard = row ? row.querySelector('.row-track .card') : null;
        if (firstCard) return firstCard;
      }
    }
    // Into and out of the A-Z rail. The rail is fixed to the right edge of the
    // screen, so "the letter beside you" means the one nearest your own
    // vertical centre, not the one nearest in the document — and coming back
    // out lands you level with the letter you were on, on the right-hand side
    // of the grid you left from. Without these two rules the rail was
    // unreachable by remote: `.az` has no horizontal group, so the in-row rule
    // above dropped every letter before it could ever be the best candidate.
    if (horizontal && !best) {
      const rail = document.querySelector('.az-rail');
      if (dir === 'right' && !inRail && rail && current.closest('.lib-grid')) {
        let near = null, nearD = Infinity;
        for (const el of rail.querySelectorAll('.az')) {
          if (!isVisible(el)) continue;
          const r = rectOf(el);
          const d = Math.abs(r.top + r.height / 2 - cy);
          if (d < nearD) { nearD = d; near = el; }
        }
        if (near) return near;
      }
      if (dir === 'left' && inRail) {
        // Group the grid's cards into rows (rounded, so sub-pixel drift inside
        // one row doesn't split it), take the row level with the letter, then
        // its right-most card.
        const rows = new Map();
        for (const el of root.querySelectorAll('.lib-grid .card')) {
          if (!isVisible(el)) continue;
          const r = rectOf(el);
          const k = Math.round(r.top / 8) * 8;
          if (!rows.has(k)) rows.set(k, []);
          rows.get(k).push({ el, r });
        }
        let pickRow = null, pickD = Infinity;
        for (const items of rows.values()) {
          const r = items[0].r;
          const d = Math.abs(r.top + r.height / 2 - cy);
          if (d < pickD) { pickD = d; pickRow = items; }
        }
        if (pickRow) return pickRow.reduce((a, b) => (b.r.left > a.r.left ? b : a)).el;
      }
    }
    return best;
  }

  // Wrap horizontally at a row's edge: Right past the last card drops to the
  // first item of the next row down; Left before the first rises to the last
  // item of the row above. Keeps a remote from getting stuck at row ends.
  function wrap(dir, root) {
    const cur = rectOf(current);
    const cy = cur.top + cur.height / 2;
    let best = null, key = Infinity;
    for (const el of candidates(root)) {
      if (el === current) continue;
      // The rail is its own zone here too, or wrapping off the end of a row
      // would drop focus onto a letter (see pick).
      if (!!el.closest('.az-rail') !== !!current.closest('.az-rail')) continue;
      const r = rectOf(el);
      const ecy = r.top + r.height / 2;
      if (dir === 'right') {
        if (ecy <= cy + 4) continue;                 // must be a lower row
        const k = ecy * 10000 + r.left;              // topmost, then leftmost
        if (k < key) { key = k; best = el; }
      } else {
        if (ecy >= cy - 4) continue;                 // must be a higher row
        const k = -ecy * 10000 - r.left;             // bottommost, then rightmost
        if (k < key) { key = k; best = el; }
      }
    }
    return best;
  }

  const noScroll = (el) => el.closest('.nav') || el.closest('.az-rail');

  function setCurrent(el) {
    if (!el) return;
    if (current) current.classList.remove('tv-focus');
    current = el;
    current.classList.add('tv-focus');
    // Center the focused item vertically on screen. `nearest` only scrolled the
    // row until its edge touched the viewport, so moving down left rows flush
    // against the bottom (then clipped by TV overscan) and never comfortably in
    // view; `center` keeps the active row in the middle of the screen.
    // On a real TV, 'auto' resolves to instant (app.js sets scroll-behavior) —
    // smooth-scroll animation frames are what make a TV WebView feel laggy.
    const behavior = document.body.classList.contains('tv-mode') ? 'auto' : 'smooth';
    if (!noScroll(el)) el.scrollIntoView({ block: 'center', inline: 'center', behavior });
    // Nav tabs can overflow their strip on narrow/overscanned screens: slide the
    // strip (inline only — 'nearest' never scrolls the page for the fixed bar)
    // so focus never lands on a clipped, invisible tab.
    else if (el.closest('.nav-links')) el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
  }

  // Pick a sensible landing spot when focus is (re)initialized on a screen:
  // the primary Play button if there is one, else the first card, else the
  // first candidate at all.
  function firstTarget(root) {
    // Open at the top. Reaching for .btn-play first meant the very first press
    // of the remote landed inside the marquee, below the ribbon, with no
    // indication the tabs were even reachable. Modals and the detail view keep
    // their own behaviour — this is only the main browse.
    if (root === document.body) {
      const tab = document.querySelector('.nav-link.active') || document.querySelector('.nav-link');
      if (tab && isVisible(tab)) return tab;
    }
    const play = [...root.querySelectorAll('.btn-play')].find(isVisible);
    if (play) return play;
    const card = [...root.querySelectorAll('.card')].find(isVisible);
    if (card) return card;
    return candidates(root)[0] || null;
  }

  function enterNav() {
    if (!navMode) { navMode = true; document.body.classList.add('tv-nav'); }
  }

  function move(dir) {
    const root = scope();
    if (!root) return;
    enterNav();
    // (Re)seat focus if it vanished (view re-rendered, modal closed, …).
    if (!current || !document.contains(current) || !isVisible(current) || !root.contains(current)) {
      setCurrent(firstTarget(root));
      return; // first press only reveals the focus, like tvOS.
    }
    const inNav = !!current.closest('.nav');
    // No row-wrapping out of the A-Z rail: it's a single column at the edge of
    // the screen, so Right has nowhere to go and Left is the way back (pick).
    const inRail = !!current.closest('.az-rail');
    const next = pick(dir, root) || ((!inNav && !inRail && (dir === 'right' || dir === 'left')) ? wrap(dir, root) : null);
    if (next) { setCurrent(next); return; }
    // Nothing above inside the content: Up goes UP A LEVEL, to the ribbon. It
    // used to do nothing at all, because arrows were forbidden from crossing
    // into the nav and Back was the only way up — and a TV remote's Back does
    // not always reach the page.
    if (dir === 'up' && !inNav && !modalOpen()) toRibbon();
  }

  const modalOpen = () => [...document.querySelectorAll('.modal')].some((m) => !m.classList.contains('hidden'));

  function toRibbon() {
    const nav = document.querySelector('.nav-link.active') || document.querySelector('.nav-link');
    if (!nav) return false;
    enterNav(); setCurrent(nav); return true;
  }

  function activate() {
    if (!current || !document.contains(current)) return;
    // Enter on a text field / dropdown starts editing (brings up the TV's
    // on-screen keyboard); everything else is a click.
    const t = current.tagName;
    if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT') { current.focus(); return; }
    const wasTab = current.classList.contains('nav-link');
    current.click();
    if (wasTab) {
      // Opening a tab drops focus into the content below. Live TV owns its own
      // arrows, so there we just release the ribbon and let it take over.
      if (document.body.classList.contains('lt-active')) { if (current) current.classList.remove('tv-focus'); current = null; return; }
      const el = firstTarget(scope());
      if (el && !el.closest('.nav')) setCurrent(el);
    }
  }

  // Backspace = the remote's Menu/Back button. Layers close top-down; in the
  // main browse it lifts focus up to the ribbon (the TV way back to the menu).
  function back() {
    // On the login screen there's nowhere to go back to — don't leak to the nav.
    const auth = document.getElementById('auth');
    if (auth && !auth.classList.contains('hidden')) return;
    const modal = [...document.querySelectorAll('.modal')].find((m) => !m.classList.contains('hidden'));
    if (modal) { modal.classList.add('hidden'); return; }
    const detail = document.getElementById('detail');
    if (!detail.classList.contains('hidden')) { document.getElementById('detail-close').click(); return; }
    // A "See all" grid is a screen you pushed, so Back returns to the rows you
    // came from rather than skipping straight up to the ribbon.
    const gridBack = document.getElementById('grid-back');
    if (gridBack) { gridBack.click(); return; }
    if (current && current.closest('.nav')) return; // already on the ribbon → nothing (leave-app on tvOS)
    const nav = document.querySelector('.nav-link.active') || document.querySelector('.nav-link');
    if (nav) { enterNav(); setCurrent(nav); }
  }

  const DIRS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };

  document.addEventListener('keydown', (e) => {
    // Let the video player own the keyboard.
    if (document.querySelector('.vp')) return;
    // Live TV surfs with its own arrows — but Back still lifts to the ribbon,
    // and once the ribbon has focus, its arrows are ours (not the guide's).
    if (document.body.classList.contains('lt-active') && document.getElementById('detail').classList.contains('hidden')) {
      const onRibbon = current && current.closest('.nav');
      if (!onRibbon && e.key !== 'Backspace') return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    // While typing in a field, Up/Down (and Escape) exit it back to spatial nav
    // — remotes have no Tab. Left/Right and characters stay in the field.
    const a = document.activeElement;
    const typing = a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable);
    if (typing) {
      if (e.key === 'Escape') { e.preventDefault(); a.blur(); return; }
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return; // let typing/cursor work
      a.blur(); // fall through to move()
    }

    if (DIRS[e.key]) { e.preventDefault(); move(DIRS[e.key]); }
    else if (e.key === 'Enter') { if (current) { e.preventDefault(); activate(); } }
    else if (e.key === 'Backspace') { e.preventDefault(); back(); }
  }, true);

  // Mouse and remote coexist: any mouse movement drops out of TV-nav mode so
  // the normal hover styling returns; the next arrow press re-lights focus.
  document.addEventListener('mousemove', () => {
    if (!navMode) return;
    navMode = false;
    document.body.classList.remove('tv-nav');
    if (current) current.classList.remove('tv-focus');
  }, { passive: true });

  // When a new screen appears (detail view, a modal), pre-seat focus on its
  // primary action so a remote can act immediately. Only shows the glow if the
  // user is already navigating by remote.
  function reseat(root) {
    const el = firstTarget(root);
    if (!el) return;
    if (current) current.classList.remove('tv-focus');
    current = el;
    if (navMode) setCurrent(el);
  }

  const watch = (el) => {
    if (!el) return;
    new MutationObserver(() => {
      if (!el.classList.contains('hidden')) setTimeout(() => reseat(el), 60);
      else if (current && el.contains(current)) current = null;
    }).observe(el, { attributes: true, attributeFilter: ['class'] });
  };
  watch(document.getElementById('detail'));
  document.querySelectorAll('.modal').forEach(watch);

  // A closing video player or a re-rendered main view should re-seat focus.
  new MutationObserver((muts) => {
    for (const m of muts) {
      if ([...m.removedNodes].some((n) => n.classList && n.classList.contains('vp'))) { current = null; break; }
    }
  }).observe(document.body, { childList: true });

  // Let a view place the remote focus on a specific element (e.g. Requests puts
  // it on the search box). Only lights up if the user is driving by remote.
  window.tvSeat = (el) => { if (el && navMode) setCurrent(el); else if (el) current = el; };
  window.tvNavActive = () => navMode;
  // Live TV drives its own arrows; this is how it hands focus back up.
  window.tvToRibbon = () => toRibbon();
})();
