/* CreoMaker desktop shell: window chrome, workspace switching, status bar.
   Pure presentation: it only reads state that creo.js already renders into the DOM. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const root = document.documentElement;
  const desktop = window.creoDesktop;
  const platform = desktop?.platform || (/mac/i.test(navigator.platform || navigator.userAgent) ? 'darwin' : 'win32');

  root.classList.add(desktop?.isDesktop ? 'is-desktop' : 'is-browser', 'platform-' + platform);
  // Only the 1.2+ desktop shell draws a frameless window (it exposes `platform`). Code updated in-app inside an
  // older shell keeps the native title bar, so it must not get drag regions or traffic-light padding.
  if (desktop?.isDesktop && desktop.platform) root.classList.add('has-custom-frame');

  // Without a usable graphics card the processor draws the window. Blurring under a running video takes a third of
  // the frames there, so floating layers become solid.
  desktop?.drawing?.().then(state => root.classList.toggle('is-solid', state !== 'enabled')).catch(() => {});

  document.addEventListener('DOMContentLoaded', () => {
    const app = $('app');
    if (!app) return;

    /* ---------- Workspace views (rail) ---------- */
    const views = ['edit', 'library', 'results'];
    let libraryPrepared = false;
    function showView(view) {
      if (!views.includes(view)) return;
      // Sound never keeps playing on a screen the user has left: library previews, the original clip, the player.
      if (app.dataset.view !== view) window.CreoMaker?.stopPlayback?.({ keepLibrary: view === 'library' });
      app.dataset.view = view;
      for (const btn of document.querySelectorAll('[data-app-view]')) {
        const active = btn.dataset.appView === view;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
      if (view === 'library') {
        const lib = $('cm-library');
        if (lib) {
          lib.open = true;
          if (!libraryPrepared) {
            libraryPrepared = true;
            for (const d of lib.querySelectorAll('.cm-lib-card')) d.open = true;
          }
        }
      }
      if (view === 'results') $('rail-jobs-badge')?.classList.remove('is-done');
    }
    document.addEventListener('click', e => {
      const btn = e.target.closest('[data-app-view], [data-goto-view]');
      if (btn) showView(btn.dataset.appView || btn.dataset.gotoView);
    });
    $('sb-job')?.addEventListener('click', () => showView('results'));

    // Legacy "go to library" hooks scroll to the library; route them to the view instead.
    const lib = $('cm-library');
    if (lib) {
      const scroll = lib.scrollIntoView.bind(lib);
      lib.scrollIntoView = (...args) => { showView('library'); scroll(...args); };
    }

    /* ---------- Keyboard shortcuts ---------- */
    const visibleButton = (...ids) => ids.map($).find(b => b && !b.hidden && !b.disabled);
    const modalOpen = () => !!document.querySelector('dialog[open]');
    const writing = () => !!document.activeElement?.matches('textarea,input:not([type=range],[type=checkbox],[type=radio])');
    // One set of commands for keyboard, menu (desktop/main.cjs) and buttons.
    const commands = {
      showView,
      addFiles() { if (modalOpen()) return; showView('edit'); $('cm-add-inputs')?.click(); },
      run() { if (modalOpen()) return; showView('edit'); visibleButton('cm-run', 'cm-queue')?.click(); },
      playMix() { if (!modalOpen()) window.CreoMaker?.playMix(); },
      savePreset() { if (modalOpen()) return; showView('edit'); window.CreoMaker?.savePreset(); },
      montage(name) { if (modalOpen()) return; showView('edit'); window.CreoMaker?.montage(name); },
      addPaths(paths) { showView('edit'); window.CreoMaker?.addPaths(paths); },
      // In a text field the same menu items undo typing.
      undo() { if (writing()) document.execCommand('undo'); else if (!modalOpen()) window.CreoMaker?.undo(); },
      redo() { if (writing()) document.execCommand('redo'); else if (!modalOpen()) window.CreoMaker?.redo(); }
    };
    window.CreoShell = Object.freeze(commands);
    // On macOS the desktop menu owns ⌘ shortcuts (Electron always registers them there); handling them here
    // as well would run every command twice. Elsewhere (Windows, browser build) the page handles them.
    const menuOwnsShortcuts = desktop?.isDesktop && platform === 'darwin';
    document.addEventListener('keydown', e => {
      const mod = platform === 'darwin' ? e.metaKey : e.ctrlKey;
      if (!mod || e.altKey || e.shiftKey || e.repeat || menuOwnsShortcuts) return;
      if (modalOpen()) return;
      const idx = ['1', '2', '3'].indexOf(e.key);
      if (idx >= 0) { e.preventDefault(); showView(views[idx]); return; }
      const key = e.key.toLowerCase();
      if (key === 'o' || key === 'щ') { e.preventDefault(); commands.addFiles(); }          // add files
      else if (e.key === 'Enter' && app.dataset.view === 'edit') { e.preventDefault(); commands.run(); } // export
    });

    /* ---------- Drag & drop anywhere ----------
       On the Edit view dropped files go to the media bin, on a Library card to its list, anywhere else they are
       ignored: the window must not navigate to a dropped file. The panel where the files will appear lights up. */
    const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
    const bin = $('cm-drop');
    const dropPlace = target => {
      if (modalOpen()) return null;
      if (app.dataset.view === 'edit') return { kind: 'inputs', panel: bin };
      const panel = app.dataset.view === 'library' ? target.closest('.cm-lib-card') : null;
      const kind = { 'cm-tails-list': 'tails', 'cm-intros-list': 'intros', 'cm-music-list': 'music', 'cm-tailMusic-list': 'tailMusic' }[panel?.querySelector('[id$="-list"]')?.id];
      return kind ? { kind, panel } : null;
    };
    /** Dropped files; a folder brings everything inside it. Entries are given out only during the event, so they are taken at once. */
    const droppedFiles = async transfer => {
      const entries = [...transfer.items].map(item => item.webkitGetAsEntry()).filter(Boolean);
      if (!entries.some(entry => entry.isDirectory)) return transfer.files;
      const found = new DataTransfer(), ask = (object, method) => new Promise((resolve, reject) => object[method](resolve, reject));
      const walk = async entry => {
        if (entry.isFile) { found.items.add(await ask(entry, 'file')); return; }
        const reader = entry.createReader();
        // The content of a folder comes in portions; an empty one is the end.
        for (let part; (part = await ask(reader, 'readEntries')).length;) for (const child of part) await walk(child).catch(() => {}); // what cannot be read is left out
      };
      for (const entry of entries) await walk(entry).catch(() => {});
      return found.files;
    };
    let lit = null;
    const light = panel => { if (lit === panel) return; lit?.classList.remove('drag-over'); lit = panel; lit?.classList.add('drag-over'); };
    document.addEventListener('dragover', e => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      const place = dropPlace(e.target);
      e.dataTransfer.dropEffect = place ? 'copy' : 'none';
      light(place?.panel || null);
    });
    document.addEventListener('dragleave', e => { if (!e.relatedTarget) light(null); });
    document.addEventListener('drop', async e => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      light(null);
      const input = $('cm-pick-' + dropPlace(e.target)?.kind);
      if (!input) return;
      input.files = await droppedFiles(e.dataTransfer);
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });

    /* ---------- Player: focus sits on the picture, so Space plays/pauses right away ---------- */
    const playerBox = $('cm-player-box'), playerDialog = $('cm-player-dialog');
    if (playerBox && playerDialog) {
      new MutationObserver(() => {
        if (playerDialog.open) requestAnimationFrame(() => playerBox.focus({ preventScroll: true }));
      }).observe(playerDialog, { attributes: true, attributeFilter: ['open'] });
    }

    /* ---------- Title bar ---------- */
    const menuBtn = $('app-menu-btn');
    if (desktop?.showMenu && platform !== 'darwin' && menuBtn) {
      menuBtn.hidden = false;
      menuBtn.addEventListener('click', () => {
        const r = menuBtn.getBoundingClientRect();
        desktop.showMenu({ x: r.left, y: r.bottom + 2 });
      });
    }
    /* ---------- Native tooltips for icon-only controls ---------- */
    const tooltip = el => {
      if (!el.title && el.dataset.tooltip) el.title = el.dataset.tooltip;
      else if (!el.title && el.matches('button') && !el.textContent.trim() && el.getAttribute('aria-label')) el.title = el.getAttribute('aria-label');
    };
    document.querySelectorAll('[data-tooltip], button[aria-label]').forEach(tooltip);
    new MutationObserver(records => {
      for (const r of records) for (const n of r.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches('[data-tooltip], button[aria-label]')) tooltip(n);
        n.querySelectorAll?.('[data-tooltip], button[aria-label]').forEach(tooltip);
      }
    }).observe(document.body, { childList: true, subtree: true });

    /* Shortcut hints in tooltips, with the right modifier per platform */
    const mod = platform === 'darwin' ? '⌘' : 'Ctrl+';
    const hint = (id, text) => { const el = $(id); if (el) el.title = text; };
    hint('cm-run', 'Запустить обработку · ' + mod + 'Enter');
    hint('cm-queue', 'Добавить в очередь · ' + mod + 'Enter');
    hint('cm-add-inputs', 'Добавить видео и фото · ' + mod + 'O');
    document.querySelectorAll('.rail-btn[data-app-view]').forEach((b, i) => { b.title = b.title.replace(/ · Ctrl\+\d$/, '') + ' · ' + mod + (i + 1); });

    /* ---------- Viewer empty state: guide to the bin when files are already loaded ---------- */
    const emptyTitle = $('cm-empty-title'), emptyPick = $('cm-empty-pick');
    const syncEmpty = () => {
      if (!bin || !emptyTitle) return;
      const empty = bin.classList.contains('is-empty');
      emptyTitle.textContent = empty ? 'Перетащите видео' : 'Выберите видео слева';
      emptyPick.hidden = !empty;
    };
    if (bin) new MutationObserver(syncEmpty).observe(bin, { attributes: true, attributeFilter: ['class'] });
    syncEmpty();

    /* ---------- Status bar: running job + queue badge ---------- */
    const badge = $('rail-jobs-badge');
    const sbJob = $('sb-job'), sbLabel = $('sb-job-label'), sbMeter = $('sb-job-meter');
    const progress = $('cm-active-progress'), progressLabel = $('cm-active-label'), progressWrap = $('cm-launch-progress');
    let lastActive = 0;
    function syncJobs() {
      const jobs = $('cm-jobs');
      const active = jobs ? jobs.querySelectorAll('.cm-state.is-running, .cm-state.is-queued').length : 0;
      if (badge) {
        if (active) {
          badge.hidden = false;
          badge.textContent = String(active);
          badge.classList.remove('is-done');
        } else if (lastActive && app.dataset.view !== 'results') {
          badge.hidden = false;
          badge.textContent = '';
          badge.classList.add('is-done');
        } else if (!badge.classList.contains('is-done')) {
          badge.hidden = true;
        }
      }
      lastActive = active;
      const running = progressWrap && !progressWrap.hidden;
      if (sbJob) sbJob.hidden = !running;
      if (running) {
        const pct = Math.max(0, Math.min(100, Number(progress?.value) || 0));
        if (sbMeter) sbMeter.style.width = pct + '%';
        if (sbLabel) sbLabel.textContent = (progressLabel?.textContent || '').trim() || 'Обработка · ' + Math.round(pct) + '%';
      }
    }
    const observer = new MutationObserver(() => requestAnimationFrame(syncJobs));
    for (const el of [$('cm-jobs'), progressWrap, progressLabel, progress].filter(Boolean)) {
      observer.observe(el, { childList: true, subtree: true, attributes: true, characterData: true });
    }
    setInterval(syncJobs, 1000);
    syncJobs();
  });
})();
