// Runs the optimizer inside whatever is hosting it.
//
// The work itself — probing, planning, encoding, verifying, the gates, the
// pacing — lives in engine.mjs and is not duplicated here or anywhere else.
// This is only the loop and the wiring, factored out of app.mjs so the desktop
// application and the headless service run the *same* code rather than two
// copies that drift.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

import * as engine from './engine.mjs';
import * as ff from './ffmpeg.mjs';
import { startUI } from './ui.mjs';
import { readSettings } from './settings.mjs';
import { setVmaf } from './vmaf.mjs';
import { ensureLibrarySchema, syncLibrary } from './scanner.mjs';

const LOG_MAX = 8 * 1024 * 1024;

// ---- When it is allowed to work -------------------------------------------
//
// The optimizer competes for the same disks, CPU and GPU that playback needs,
// and on this machine that showed up as someone's film going choppy. Standing
// down when a viewer appears is necessary but not sufficient: by the time it
// notices, it is already mid-encode on a 30 GB file.
//
// So the heavy work is confined to hours when nobody is realistically watching.
// The application itself keeps running the whole time — the window and the log
// are always there — only the encoding is scheduled.
const DEFAULT_WINDOW = { from: '00:00', to: '05:00' };

// How many of each kind of job to line up per cycle. Separate numbers, because
// one shared number meant storage starved compatibility completely — see the
// queueing block below.
const COMPAT_PER_CYCLE = 3;
const STORAGE_PER_CYCLE = 2;

function parseHM(s, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || ''));
  if (!m) return fallback;
  const h = Math.min(23, Math.max(0, +m[1]));
  const mm = Math.min(59, Math.max(0, +m[2]));
  return h * 60 + mm;
}

// Handles a window that crosses midnight, which the default one does.
//
// `always: true` opens it around the clock. That needs its own flag: from/to
// cannot express it. Equal times read as an EMPTY window, and parseHM clamps to
// 23:59, so the nearest thing - 00:00 to 23:59 - shuts for one minute a night,
// and a window shutting mid-encode throws away the file in progress.
function withinWindow(win, now = new Date()) {
  if (win && win.always === true) return true;
  const from = parseHM(win.from, 0);
  const to = parseHM(win.to, 5 * 60);
  const cur = now.getHours() * 60 + now.getMinutes();
  return from <= to ? (cur >= from && cur < to) : (cur >= from || cur < to);
}

function minutesUntilOpen(win, now = new Date()) {
  if (win && win.always === true) return 0;
  const from = parseHM(win.from, 0);
  const cur = now.getHours() * 60 + now.getMinutes();
  return from >= cur ? from - cur : (24 * 60 - cur) + from;
}
// Local time, not UTC. The working window is expressed in local hours, so a
// log in UTC would show 03:10 for a job that ran at 20:10 and make the one
// thing this log has to prove — that it only worked overnight — unreadable.
const stamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
         ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
};

// ---- One engine at a time --------------------------------------------------
//
// Two optimizers on the same drives is the worst case this program has: both
// reading and writing multi-gigabyte files at once on disks that already log
// I/O retries, and both pulling from one queue with no idea the other exists.
//
// The guard lives HERE rather than in an entry point, because there are now
// several ways in — the desktop application, the headless service, the command
// line — and a lock held by one of them has to be visible to all of them.
// Electron's own single-instance lock only stops a second copy of Electron.
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// What an optimizer process can be called: the desktop app, or node running the
// headless service or the command line.
const OPTIMIZER_PROCESS = /^(node|marquee optimizer|electron)(\.exe)?$/i;

function processName(pid) {
  try {
    const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 10000 }).toString();
    const m = /^"([^"]+)"/m.exec(out.trim());
    return m ? m[1] : null;
  } catch { return undefined; }   // cannot tell
}

// Is a lock left over rather than held?
//
// "The recorded pid is alive" is not enough, because Windows hands pids out
// again. After a reboot on 2026-09-17 the lock still named pid 7404 from two
// days earlier - and 7404 now belonged to Chrome Remote Desktop's
// remoting_host.exe. The optimizer took that for a running copy of itself and
// declined to start, every start, silently. So a lock also has to date from
// this boot, and its pid has to be an optimizer.
export function lockIsStale(held, { now = Date.now(), uptimeSec = os.uptime(), isAlive = alive, nameOf = processName } = {}) {
  if (!held || !held.pid) return true;
  if (!isAlive(held.pid)) return true;
  const bootedAt = now - uptimeSec * 1000;
  if (Number(held.at) > 0 && Number(held.at) < bootedAt) return true;   // written before this boot
  const name = nameOf(held.pid);
  if (name === undefined) return false;   // cannot tell - respect the lock rather than run twice
  if (name === null) return true;         // no such process after all
  return !OPTIMIZER_PROCESS.test(name);
}

function takeEngineLock(lockPath, { onStale = () => {} } = {}) {
  try {
    const held = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    if (held.pid && held.pid !== process.pid) {
      if (!lockIsStale(held)) return held;   // someone else has it
      onStale(held);
    }
  } catch { /* no lock, or unreadable — ours to take */ }
  try {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8');
  } catch { /* if we cannot write it, carry on rather than refusing to work */ }
  const release = () => {
    try {
      const h = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (h.pid === process.pid) fs.rmSync(lockPath, { force: true });
    } catch {}
  };
  process.on('exit', release);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { release(); process.exit(0); });
  return null;
}

export async function startEngine({ root, port = 8097 } = {}) {
  const LOG_FILE = path.join(root, 'data', 'optimizer.log');

  function log(m) {
    const line = `[${stamp()}] ${m}`;
    try { console.log(line); } catch { /* no console when packaged */ }
    try {
      try { if (fs.statSync(LOG_FILE).size > LOG_MAX) fs.renameSync(LOG_FILE, LOG_FILE + '.1'); } catch {}
      fs.appendFileSync(LOG_FILE, line + '\r\n', 'utf8');
    } catch { /* logging never stops the work */ }
  }

  const held = takeEngineLock(path.join(root, 'data', 'optimizer.lock'), {
    onStale: (h) => log(`Taking over a leftover lock (process ${h.pid}, written ${new Date(Number(h.at)).toLocaleString()}) - that process is not an optimizer.`)
  });
  if (held) {
    // Logged, not only thrown: the desktop app turns this into a dialog, and on
    // a server nobody is looking at a dialog is the same as silence.
    log(`Not starting: another optimizer holds the lock (process ${held.pid}).`);
    const e = new Error('Another optimizer is already running (process ' + held.pid + ').');
    e.code = 'ALREADY_RUNNING';
    e.holder = held;
    throw e;
  }

  const cfgPath = path.join(root, 'config.json');
  const config = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));

  // Read on every use rather than captured once, so changing a setting in the
  // window takes effect on the next cycle instead of at the next restart. The
  // file is tiny and this is asked a few times an hour.
  const settings = () => readSettings(root);

  // Standalone: the optimizer scans folders itself and owns the library tables,
  // so its database is created rather than required. With Marquee the database
  // must already exist — being handed the wrong folder is the common mistake,
  // and creating an empty one there would silently look like an empty library.
  const standalone = settings().libraryFolders.length > 0;
  const dbPath = path.resolve(root, config.dbPath || './data/library.db');
  if (!fs.existsSync(dbPath)) {
    if (!standalone) throw new Error(`No library database at ${dbPath}`);
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  engine.ensureSchema(db);
  if (standalone) ensureLibrarySchema(db);

  const st = await ff.detect(root, config);
  if (!st.available) throw new Error('ffmpeg not found — nothing can run');
  log(`ffmpeg ready, hardware encoding ${st.nvenc ? 'available' : 'NOT available (CPU only)'}`);

  // The pass mark is a module-level value in vmaf.mjs, so it is pushed in rather
  // than read. Re-applied whenever settings are saved; see /api/settings.
  const applyVmaf = () => setVmaf({ min: settings().vmafPassMark });
  applyVmaf();

  // What the encoder is allowed to touch. `poolRoot` and `isWatching` were also
  // here and are gone with the pool migration, which was the only thing that
  // read either: runQueue destructures allow4kVideo and allowHdrVideo and
  // ignores the rest, and the playback check reaches the queue through
  // worker.stop from the interval below, not through this object.
  const policy = {
    allow4kVideo: config.optimizeAllow4kVideo === true,
    allowHdrVideo: config.optimizeAllowHdrVideo === true
  };
  engine.setThrottle({
    pauseBetweenJobsMs: 60_000,
    readRate: 8,
    stopOnDiskErrors: true,
    maxJobsPerRun: 0,
    ...(config.optimizeThrottle || {})
  });

  startUI(db, { port, logFile: LOG_FILE, policy, log, root, onSettingsSaved: applyVmaf });

  const profiles = Array.isArray(config.optimizeAutoProfiles) ? config.optimizeAutoProfiles : ['audio'];
  // The working window is read fresh on each check (see withinWindow calls),
  // so turning "around the clock" on or off in the window takes effect at once.
  const workWindow = () => ({ ...DEFAULT_WINDOW, ...(settings().optimizeWindow || {}) });
  // Healthiest drive first. See setDriveOrder in engine.mjs for why this is a
  // stated judgement rather than a measurement.
  engine.setDriveOrder(config.optimizeDriveOrder || []);
  if (config.optimizeDriveOrder) log(`Working drives in this order: ${config.optimizeDriveOrder.join(' -> ')}`);

  // Is anyone watching?
  //
  // This asks a loopback-only endpoint that needs no login, because the old
  // route needed one, always answered 401, and "cannot tell" was being read as
  // "carry on" — so the optimizer worked straight through other people's films
  // for as long as that code existed.
  //
  // It now fails CLOSED. If the server cannot be reached, or answers something
  // unexpected, the assumption is that someone IS watching. A missed hour of
  // housekeeping costs nothing; a stuttering film costs the whole point of the
  // machine. The one exception is a server that is not running at all, which
  // genuinely means nobody is watching.
  async function someoneWatching() {
    // Turned off, so there is nothing to ask and nothing to wait for. This is
    // the switch for a machine with no Marquee on it: the check below fails
    // closed, which for anyone running Plex, Jellyfin or nothing at all means an
    // optimizer that never does a single job and only says "standing down".
    if (settings().pauseWhileWatching === false) return false;
    const p = settings().mediaServerPort || config.port || 8096;
    try {
      const res = await fetch(`http://127.0.0.1:${p}/api/local/activity`, { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        const j = await res.json();
        return Number(j.watching) > 0;
      }
      // Reachable but refusing: an older server without this endpoint. Assume
      // someone is watching rather than guessing in the optimizer's favour.
      log('cannot tell who is watching (server answered ' + res.status + ') — standing down to be safe');
      return true;
    } catch (e) {
      // Nothing listening at all: the media server is down, so nobody is
      // watching anything.
      if (e && (e.code === 'ECONNREFUSED' || /ECONNREFUSED|fetch failed/i.test(String(e.message)))) return false;
      log('cannot reach the media server — standing down to be safe');
      return true;
    }
  }

  async function once() {
    // Standalone only: find what is on disk before probing it. Reading directory
    // entries is cheap next to everything else here, and it has to come first —
    // a probe scan can only look at rows that exist.
    const folders = settings().libraryFolders;
    if (folders.length) {
      try {
        const r = syncLibrary(db, folders, { log });
        if (r.added || r.removed || r.updated) {
          log(`Library scan: ${r.added} added, ${r.updated} changed, ${r.removed} gone — ${r.seen} file(s) on disk.`);
        }
      } catch (e) {
        // Never fatal. A scan that fails must not stop the work already queued.
        log('Library scan failed — ' + e.message);
      }
    }

    // Scanning is cheap — it reads headers, not whole files — so the library
    // stays up to date around the clock. Only the encoding is scheduled.
    await engine.runProbeScan(db, { log });

    if (!withinWindow(workWindow())) return;

    for (;;) {
      if (!withinWindow(workWindow())) { log('outside the working hours — stopping for tonight'); return; }
      if (await someoneWatching() === true) { log('someone is watching — standing down'); return; }
      // The two halves of this program get SEPARATE budgets.
      //
      // They shared one, and storage always filled it: there are 1,445 storage
      // jobs and they were queued first, so the 771 files that force a friend's
      // TV to transcode sat behind all of them. Weeks of waiting for the work
      // this program was actually built to do. Not one addaudio job had ever
      // been created.
      //
      // Compatibility gets the larger share on purpose. It is additive — it adds
      // a playable track and copies the video untouched, proving that with a
      // bitstream hash — so it cannot fail a quality gate, cannot lose picture,
      // and is the only profile allowed near a 4K HDR file. It is also minutes
      // per file where a video re-encode is hours.
      const { items } = engine.analyze(db, policy);
      let storageQueued = 0;
      let compatQueued = 0;

      if (profiles.includes('addaudio')) {
        for (const it of engine.compatibilityCandidates(db)) {
          if (compatQueued >= COMPAT_PER_CYCLE) break;
          if (engine.enqueueAddAudio(db, it.kind, it.fileId).jobId) compatQueued++;
        }
      }
      for (const it of items.filter((i) => profiles.includes(i.profile))) {
        if (storageQueued >= STORAGE_PER_CYCLE) break;
        if (engine.enqueue(db, it.kind, it.fileId, policy).jobId) storageQueued++;
      }

      const queued = storageQueued + compatQueued;
      if (!queued) return;
      log(`queued ${queued} job(s) — ${compatQueued} compatibility, ${storageQueued} storage`);
      engine.worker.stop = false;
      // Watch for both reasons to stop mid-job: a viewer appearing, and the
      // window closing. Either returns the file in flight to the queue with its
      // temp cleaned up, so nothing is left half-done at five in the morning.
      const watcher = setInterval(async () => {
        if (!withinWindow(workWindow())) { log('working hours are over — finishing up'); engine.worker.stop = true; return; }
        if (await someoneWatching() === true) engine.worker.stop = true;
      }, 20000);
      try { await engine.runQueue(db, { log, ...policy }); } finally { clearInterval(watcher); }

      // This loop only ends when the queue runs dry, and with a backlog that is
      // weeks away. The probe above therefore ran once per start-up, and a film
      // added afterwards was never read, so it never got its compatible track
      // and went on transcoding for everyone. Look again between batches.
      await engine.runProbeScan(db, { log });
    }
  }

  // Deliberately not awaited: the host has a window to put on screen and must
  // not sit behind a library scan to do it.
  (async () => {
    const w = workWindow();
    log(w.always === true ? 'Working hours: around the clock.' : `Working hours: ${w.from} to ${w.to}.`);
    if (!withinWindow(w)) {
      const mins = minutesUntilOpen(w);
      log(`Outside those hours — next run in ${Math.floor(mins / 60)}h ${mins % 60}m. The window still works regardless.`);
    }
    for (;;) {
      try { await once(); } catch (e) { log('error: ' + (e && e.message ? e.message : e)); }
      // Five minutes, so the start of the window is not missed by much.
      await new Promise((r) => setTimeout(r, 5 * 60 * 1000));
    }
  })();

  return { db, log, port, window: workWindow, withinWindow: () => withinWindow(workWindow()) };
}
