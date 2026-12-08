// ---------------------------------------------------------------------------
// Backup and restore — a temporary data saver until there is a server.
//
// Everything lives in this browser's localStorage, which a phone can wipe
// (clearing site data, a new phone, a broken browser). So the manager can:
//   - save a backup: one small JSON file with every Kopri in it
//   - restore from such a file (the current data is kept as a safety copy)
//   - keep a few automatic daily copies on this device (undo a bad restore
//     or a big mistake)
//   - on computers whose browser allows it (Chrome / Edge), keep one backup
//     file on the computer updated automatically after every change
// The app also asks the browser to keep its storage ("persistent storage"),
// so it is not cleared when the device runs low on space.
//
// The pure parts (making, reading and checking a backup) have no browser
// calls, so the tests run them in Node.
// ---------------------------------------------------------------------------

import { sanitizeRoot, migrateRoot } from "../state/kopriStore.js";

export const BACKUP_APP = "kopri-manager";
export const BACKUP_KIND = "kopri-backup";
export const BACKUP_FORMAT = 1;
export const REMIND_AFTER_DAYS = 7;

// --- Pure helpers ------------------------------------------------------------

// A cheap fingerprint of the books (not settings), to tell whether anything
// changed since the last backup.
export function contentHash(root) {
  const s = JSON.stringify(root?.kopris || []);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return `${s.length.toString(36)}-${h.toString(36)}`;
}

export function summarize(root) {
  const kopris = root?.kopris || [];
  return {
    kopris: kopris.length,
    names: kopris.map((k) => k.name),
    members: kopris.reduce((a, k) => a + (k.members?.length || 0), 0),
    loans: kopris.reduce((a, k) => a + (k.loans?.length || 0), 0),
    entries: kopris.reduce((a, k) => a + (k.events?.length || 0), 0),
    lastEntry: kopris.flatMap((k) => (k.events || []).map((e) => e.date || "")).reduce((a, d) => (d > a ? d : a), ""),
  };
}

export function makeBackup(root, now = new Date()) {
  return {
    app: BACKUP_APP,
    kind: BACKUP_KIND,
    format: BACKUP_FORMAT,
    savedAt: now.toISOString(),
    summary: summarize(root),
    data: { version: root.version, activeKopriId: root.activeKopriId, kopris: root.kopris },
  };
}

export function backupFileName(now = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `kopri-backup-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.json`;
}

export function backupText(root, now = new Date()) {
  return JSON.stringify(makeBackup(root, now), null, 1);
}

// Reads a backup file's text. Returns { root, savedAt, summary } or throws an
// Error with a message a manager can understand.
export function parseBackup(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("This file is not a Kopri backup (it could not be read).");
  }
  // Our backup file, or the raw saved state (older exports / copied storage).
  const data = raw && raw.kind === BACKUP_KIND ? raw.data : raw;
  if (raw && raw.kind === BACKUP_KIND && Number(raw.format) > BACKUP_FORMAT) {
    throw new Error("This backup was made by a newer version of the app. Update the app, then try again.");
  }
  const root = migrateRoot(data);
  if (!root) throw new Error("This file is not a Kopri backup (no Kopri data found in it).");
  for (const k of root.kopris) {
    if (!Array.isArray(k.members) || !Array.isArray(k.loans) || !Array.isArray(k.events)) {
      throw new Error(`The backup looks damaged: "${k.name}" is missing members, loans or entries.`);
    }
  }
  return { root, savedAt: raw?.savedAt || "", summary: summarize(root) };
}

// The restored books with this device's own settings (theme, language) kept.
export function restoredRoot(current, incoming) {
  const clean = sanitizeRoot(incoming);
  if (!clean) return current;
  return { ...clean, settings: { ...(clean.settings || {}), ...(current?.settings || {}) } };
}

// Should the app nudge the manager to save a backup?
//   meta = { at, hash } of the last backup (or of when the app first saw the data)
export function backupReminder(meta, root, now = new Date()) {
  if (!meta || !meta.at) return null;
  if (contentHash(root) === meta.hash) return null;
  const days = Math.floor((now.getTime() - new Date(meta.at).getTime()) / 86400000);
  if (days < REMIND_AFTER_DAYS) return null;
  return { days, never: !!meta.never };
}

// --- Browser storage (backup notes and daily copies on this device) ----------

const META_KEY = "kopri:backup:meta";
const SNAP_KEY = "kopri:snapshots";
const MAX_SNAPSHOTS = 5;

export function readBackupMeta() {
  try {
    return JSON.parse(localStorage.getItem(META_KEY) || "null");
  } catch {
    return null;
  }
}

export function writeBackupMeta(meta) {
  try {
    localStorage.setItem(META_KEY, JSON.stringify(meta));
  } catch {
    /* storage full or blocked: the reminder just shows again */
  }
  window.dispatchEvent(new Event("kopri-backup-meta"));
}

export function markBackedUp(root, how = "file") {
  writeBackupMeta({ ...(readBackupMeta() || {}), at: new Date().toISOString(), hash: contentHash(root), never: false, how });
}

// First run on this device: start the reminder clock now, so a brand-new
// install is not nagged straight away.
export function ensureBackupMeta(root) {
  if (!readBackupMeta()) writeBackupMeta({ at: new Date().toISOString(), hash: contentHash(root), never: true });
}

export function listSnapshots() {
  try {
    const list = JSON.parse(localStorage.getItem(SNAP_KEY) || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function writeSnapshots(list) {
  // Drop the oldest copies until it fits in the browser's storage.
  let l = list.slice(-MAX_SNAPSHOTS);
  while (l.length) {
    try {
      localStorage.setItem(SNAP_KEY, JSON.stringify(l));
      return true;
    } catch {
      l = l.slice(1);
    }
  }
  try {
    localStorage.removeItem(SNAP_KEY);
  } catch {
    /* ignore */
  }
  return false;
}

// Keep one automatic copy per day (and one before every restore).
export function takeSnapshot(root, reason = "daily") {
  if (!root?.kopris?.length) return;
  const list = listSnapshots();
  const today = new Date().toISOString().slice(0, 10);
  const hash = contentHash(root);
  if (reason === "daily" && list.some((s) => s.at.slice(0, 10) === today)) return;
  if (list.length && list[list.length - 1].hash === hash) return;
  writeSnapshots([...list, { at: new Date().toISOString(), reason, hash, summary: summarize(root), data: { version: root.version, activeKopriId: root.activeKopriId, kopris: root.kopris } }]);
}

// --- Saving a file -------------------------------------------------------------

const isPhone = () => typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;

// Phone: open the share sheet (save to Files / Drive, or send on WhatsApp).
// Computer (or if sharing is not possible): download the file.
// Returns "shared" | "downloaded" | "cancelled".
export async function saveBackupFile(root) {
  const now = new Date();
  const name = backupFileName(now);
  const text = backupText(root, now);
  const file = new File([text], name, { type: "application/json" });
  if (isPhone() && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: "Kopri backup" });
      return "shared";
    } catch (err) {
      if (err?.name === "AbortError") return "cancelled";
      /* sharing failed: fall back to a download */
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return "downloaded";
}

// Ask the browser not to clear this app's storage when space runs low.
export async function requestPersistentStorage() {
  try {
    if (!navigator.storage?.persist) return "unsupported";
    if (await navigator.storage.persisted()) return "granted";
    return (await navigator.storage.persist()) ? "granted" : "denied";
  } catch {
    return "unsupported";
  }
}

// --- Auto-save to one file (Chrome / Edge on a computer) ------------------------
// The browser lets the app write to a file the manager picked. The file
// handle is kept in the browser's small built-in key store so it survives a
// reload; after a reload the browser asks once more before writing.

export const autoSaveSupported = () => typeof window !== "undefined" && "showSaveFilePicker" in window && !isPhone();

const IDB_NAME = "kopri-files";
const IDB_STORE = "handles";

function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbDo(mode, fn) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, mode);
    const req = fn(tx.objectStore(IDB_STORE));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAutoSaveHandle() {
  if (!autoSaveSupported()) return null;
  try {
    return (await idbDo("readonly", (s) => s.get("backup"))) || null;
  } catch {
    return null;
  }
}

export async function chooseAutoSaveFile() {
  const handle = await window.showSaveFilePicker({
    suggestedName: "kopri-backup-auto.json",
    types: [{ description: "Kopri backup", accept: { "application/json": [".json"] } }],
  });
  await idbDo("readwrite", (s) => s.put(handle, "backup"));
  return handle;
}

export async function stopAutoSave() {
  try {
    await idbDo("readwrite", (s) => s.delete("backup"));
  } catch {
    /* ignore */
  }
}

// "granted" | "prompt" | "denied"
export async function autoSavePermission(handle, ask = false) {
  if (!handle) return "denied";
  const opts = { mode: "readwrite" };
  try {
    const state = await handle.queryPermission(opts);
    if (state === "granted" || !ask) return state;
    return await handle.requestPermission(opts);
  } catch {
    return "denied";
  }
}

export async function writeAutoSave(handle, root) {
  const w = await handle.createWritable();
  await w.write(backupText(root));
  await w.close();
}
