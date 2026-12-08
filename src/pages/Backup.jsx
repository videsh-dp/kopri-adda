import { useEffect, useRef, useState } from "react";
import { useKopri } from "../state/KopriContext.jsx";
import { Card, Button, Modal, toast } from "../components/ui.jsx";
import { formatDate } from "../lib/format.js";
import {
  parseBackup,
  saveBackupFile,
  markBackedUp,
  readBackupMeta,
  listSnapshots,
  autoSaveSupported,
} from "../lib/backup.js";

const daysAgo = (iso) => Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
const whenText = (iso) => {
  const d = daysAgo(iso);
  return `${formatDate(iso.slice(0, 10))} (${d === 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`})`;
};
const countText = (s) =>
  `${s.kopris} Kopri${s.kopris === 1 ? "" : "s"} · ${s.members} people · ${s.loans} loans · ${s.entries} entries`;
const REASON = { daily: "Daily copy", "before-restore": "Before a restore" };

// Re-read the backup notes whenever a backup is saved anywhere in the app.
export function useBackupMeta() {
  const [meta, setMeta] = useState(readBackupMeta);
  useEffect(() => {
    const on = () => setMeta(readBackupMeta());
    window.addEventListener("kopri-backup-meta", on);
    window.addEventListener("storage", on);
    return () => {
      window.removeEventListener("kopri-backup-meta", on);
      window.removeEventListener("storage", on);
    };
  }, []);
  return meta;
}

// One tap: save a backup file and remember that it was done.
export async function saveBackupNow(root) {
  const how = await saveBackupFile(root);
  if (how === "cancelled") return false;
  markBackedUp(root, how);
  toast(how === "shared" ? "Backup ready. Keep the file somewhere safe." : "Backup file saved to your downloads.");
  return true;
}

export default function Backup() {
  const { root, restoreBackup, persisted, autoSave, startAutoSave, resumeAutoSave, stopAutoSave } = useKopri();
  const meta = useBackupMeta();
  const fileRef = useRef(null);
  const [pending, setPending] = useState(null); // { root, savedAt, summary, from }
  const [error, setError] = useState("");
  const [snapshots, setSnapshots] = useState(listSnapshots);
  useEffect(() => setSnapshots(listSnapshots()), [root]);

  const lastBackup = meta && !meta.never ? meta.at : "";

  const pickFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError("");
    try {
      const parsed = parseBackup(await file.text());
      setPending({ ...parsed, from: file.name });
    } catch (err) {
      setError(err.message);
    }
  };

  const doRestore = () => {
    restoreBackup(pending.root);
    markBackedUp(pending.root, "restore");
    setPending(null);
    toast("Backup restored. Your earlier data was kept as a copy on this device.", { duration: 6000 });
  };

  const autoOn = async () => {
    try {
      await startAutoSave();
      toast("Auto-backup is on. The file updates after every change.");
    } catch (err) {
      if (err?.name !== "AbortError") toast("Could not set up the backup file.");
    }
  };

  return (
    <div className="stack backup-page">
      <div className="page-head">
        <div>
          <div className="page-title">Backup</div>
          <div className="page-sub">Your data is kept only on this device. Save a backup file every week so nothing is lost.</div>
        </div>
      </div>

      <Card title="Save a backup" sub="One small file with all your Kopris, people, loans and entries" pad>
        <div className="backup-status">
          {lastBackup ? (
            <>
              Last backup: <b>{whenText(lastBackup)}</b>
              {meta.how === "auto" ? " (auto-backup file)" : ""}
            </>
          ) : (
            <b>No backup saved yet.</b>
          )}
        </div>
        <Button variant="primary" className="backup-main-btn" onClick={() => saveBackupNow(root)}>
          Save backup now
        </Button>
        <div className="small muted" style={{ marginTop: 10 }}>
          On a phone, choose Google Drive or Files, or send it to yourself on WhatsApp. On a computer it goes to your Downloads folder. Keep a
          few old files too.
        </div>

        {autoSaveSupported() && (
          <div className="backup-auto">
            <div style={{ fontWeight: 700 }}>Auto-backup on this computer</div>
            {autoSave === "on" && (
              <>
                <div className="small muted">On. Your backup file updates by itself after every change.</div>
                <Button size="sm" onClick={stopAutoSave}>
                  Turn off
                </Button>
              </>
            )}
            {(autoSave === "paused" || autoSave === "error") && (
              <>
                <div className="small muted">
                  {autoSave === "error" ? "The backup file could not be updated." : "Paused since the app was opened."} Tap to carry on.
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={async () => {
                      if (!(await resumeAutoSave())) toast("The browser did not allow it. Choose the file again.");
                    }}
                  >
                    Continue auto-backup
                  </Button>
                  <Button size="sm" onClick={stopAutoSave}>
                    Turn off
                  </Button>
                </div>
              </>
            )}
            {autoSave === "off" && (
              <>
                <div className="small muted">Pick a file once (for example in your Google Drive folder) and the app keeps it up to date.</div>
                <Button size="sm" onClick={autoOn}>
                  Choose backup file
                </Button>
              </>
            )}
          </div>
        )}

        <div className="small muted backup-persist">
          {persisted === "granted"
            ? "✓ This browser has agreed to keep the app's data, even when the device is low on space."
            : "This browser may clear the app's data if the device runs low on space. Backups keep you safe."}
        </div>
      </Card>

      <Card title="Restore from a backup" sub="Use this on a new phone, or if your data was lost" pad>
        <input ref={fileRef} type="file" accept=".json,application/json" onChange={pickFile} hidden aria-label="Backup file" />
        <Button onClick={() => fileRef.current?.click()}>Choose backup file</Button>
        {error && (
          <div className="alert alert-red" style={{ marginTop: 10 }}>
            {error}
          </div>
        )}
        <div className="small muted" style={{ marginTop: 10 }}>
          Restoring replaces the data on this device with the backup. Your current data is kept as a copy below first.
        </div>
      </Card>

      <Card title="Copies on this device" sub="Made automatically once a day. Lost if the browser's data is cleared." pad={false}>
        {snapshots.length === 0 ? (
          <div className="small muted" style={{ padding: 14 }}>
            No copies yet.
          </div>
        ) : (
          <div className="pay-list">
            {snapshots
              .slice()
              .reverse()
              .map((s) => (
                <div key={s.at} className="pay-item">
                  <div className="pay-item-main">
                    <div className="pay-item-title">
                      {REASON[s.reason] || "Copy"} · {whenText(s.at)}
                    </div>
                    <div className="small muted">{countText(s.summary)}</div>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => {
                      try {
                        setPending({ ...parseBackup(JSON.stringify(s.data)), savedAt: s.at, from: REASON[s.reason] || "Copy" });
                      } catch (err) {
                        setError(err.message);
                      }
                    }}
                  >
                    Restore
                  </Button>
                </div>
              ))}
          </div>
        )}
      </Card>

      <Modal
        open={!!pending}
        onClose={() => setPending(null)}
        title="Replace the data on this device?"
        footer={
          <>
            <Button onClick={() => setPending(null)}>Cancel</Button>
            <Button variant="danger" onClick={doRestore}>
              Restore backup
            </Button>
          </>
        }
      >
        {pending && (
          <div className="stack" style={{ gap: 8 }}>
            <div>
              This backup{pending.savedAt ? ` was saved ${whenText(pending.savedAt)}` : ""} and has:
            </div>
            <div className="backup-summary">
              <b>{countText(pending.summary)}</b>
              <div className="small muted">{pending.summary.names.join(", ")}</div>
              {pending.summary.lastEntry && <div className="small muted">Newest entry: {formatDate(pending.summary.lastEntry)}</div>}
            </div>
            <div className="small muted">
              Everything on this device now is replaced by this backup. A copy of your current data is kept under "Copies on this device", so you
              can go back.
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
