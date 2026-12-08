import { createContext, useContext, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { loadState, saveState, clearState, subscribeToStorageChanges, getDataHash } from "../lib/storage.js";
import { rootReducer, seedRoot, activeBook, dataHash, lockError, isEventLocked, closedThrough } from "./kopriStore.js";
import { toast } from "../components/ui.jsx";
import {
  ensureBackupMeta,
  takeSnapshot,
  requestPersistentStorage,
  markBackedUp,
  getAutoSaveHandle,
  autoSavePermission,
  chooseAutoSaveFile,
  stopAutoSave as forgetAutoSave,
  writeAutoSave,
} from "../lib/backup.js";
import { translate } from "../lib/i18n.js";

const KopriContext = createContext(null);

function init() {
  const stored = loadState();
  return stored || seedRoot();
}

// ---------------------------------------------------------------------------
export function KopriProvider({ children }) {
  const [root, dispatch] = useReducer(rootReducer, undefined, init);
  const [ready, setReady] = useState(false);
  const rootRef = useRef(root);

  // The active Kopri's book merged with global settings.
  // Every page reads `state.members`, `state.rules`, `state.yearEnds`,
  // `state.settings.theme`, … — so they keep working unchanged across Kopris.
  const state = useMemo(() => {
    const book = activeBook(root);
    if (!book) return null;
    return { ...book, settings: root.settings };
  }, [root]);

  // Persist on every change (localStorage + session cookie)
  useEffect(() => {
    rootRef.current = root;
    try {
      saveState(root);
    } catch {
      /* storage may be unavailable (private mode) — app still works in-memory */
    }
  }, [root]);

  // Data saver: ask the browser to keep our storage, start the backup
  // reminder clock, and find a backup file chosen earlier (computers only).
  const [autoSave, setAutoSave] = useState({ handle: null, status: "off" }); // off | on | paused | error
  const [persisted, setPersisted] = useState("unknown");
  useEffect(() => {
    requestPersistentStorage().then(setPersisted);
    ensureBackupMeta(rootRef.current);
    takeSnapshot(rootRef.current, "daily");
    getAutoSaveHandle().then(async (handle) => {
      if (!handle) return;
      const perm = await autoSavePermission(handle);
      setAutoSave({ handle, status: perm === "granted" ? "on" : "paused" });
    });
  }, []);

  // After changes settle: keep today's copy on this device, and update the
  // auto-backup file if one is set up.
  useEffect(() => {
    const t = setTimeout(async () => {
      takeSnapshot(root, "daily");
      if (autoSave.status === "on" && autoSave.handle) {
        try {
          await writeAutoSave(autoSave.handle, root);
          markBackedUp(root, "auto");
        } catch {
          setAutoSave((a) => ({ ...a, status: "error" }));
        }
      }
    }, 1500);
    return () => clearTimeout(t);
  }, [root, autoSave]);

  // Cross-tab sync
  useEffect(() => {
    const unsub = subscribeToStorageChanges((otherRoot) => {
      if (otherRoot && getDataHash(otherRoot) !== getDataHash(rootRef.current)) {
        dispatch({ type: "LOAD_FROM_TAB", root: otherRoot });
      }
    });
    setReady(true);
    return unsub;
  }, []);

  // Apply theme class on <html>
  useEffect(() => {
    const theme = root.settings?.theme || "light";
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    // Match the phone's status bar / browser chrome to the app background.
    const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", bg || (theme === "dark" ? "#0f1117" : "#f4f5f9"));
    document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.setAttribute("content", theme === "dark" ? "black" : "default");
  }, [root.settings?.theme]);

  useEffect(() => {
    document.documentElement.lang = root.settings?.lang || "en";
  }, [root.settings?.lang]);

  // Kopri list for the switcher UI
  const kopris = useMemo(
    () =>
      root.kopris.map((k) => ({
        id: k.id,
        name: k.name,
        members: k.members.length,
        loans: k.loans.length,
        events: k.events.length,
        active: k.id === root.activeKopriId,
      })),
    [root]
  );

  // Kopri-scoped changes go through the closed-year check first. A refused
  // change shows why (after any "Saved" message the form shows) and returns false.
  const book = activeBook(root);
  const guarded = (action) => {
    const err = lockError(book, action);
    if (err) {
      setTimeout(() => toast(err, { duration: 7000 }), 60);
      return false;
    }
    dispatch(action);
    return true;
  };

  const value = useMemo(
    () => ({
      state,
      root,
      dispatch,
      ready,
      kopris,
      activeKopriId: root.activeKopriId,
      dataHash: dataHash(root),

      // --- Tenant management ---
      addKopri: (name, template = "empty") => dispatch({ type: "ADD_KOPRI", name, template }),
      switchKopri: (id) => dispatch({ type: "SET_ACTIVE_KOPRI", id }),
      renameKopri: (id, name) => dispatch({ type: "RENAME_KOPRI", id, name }),
      deleteKopri: (id) => dispatch({ type: "DELETE_KOPRI", id }),
      resetKopriDemo: (id) => dispatch({ type: "RESET_KOPRI_DEMO", id: id ?? root.activeKopriId }),
      wipeAll: () => {
        clearState();
        dispatch({ type: "WIPE_ALL" });
      },

      // --- Active-book helpers (route to the active Kopri automatically) ---
      resetDemo: () => dispatch({ type: "RESET_KOPRI_DEMO", id: root.activeKopriId }),
      clearAll: () => {
        clearState();
        dispatch({ type: "WIPE_ALL" });
      },
      addMember: (member, openingContribution) => dispatch({ type: "ADD_MEMBER", member, openingContribution }),
      updateMember: (id, patch, effectiveFrom) => guarded({ type: "UPDATE_MEMBER", id, patch, effectiveFrom }),
      deleteMember: (id) => dispatch({ type: "DELETE_MEMBER", id }),
      addLoan: (loan, disbursement) => guarded({ type: "ADD_LOAN", loan, disbursement }),
      updateLoan: (id, patch) => guarded({ type: "UPDATE_LOAN", id, patch }),
      addEvent: (event) => guarded({ type: "ADD_EVENT", event }),
      deleteEvent: (id) => guarded({ type: "DELETE_EVENT", id }),
      updateEvent: (id, patch) => guarded({ type: "UPDATE_EVENT", id, patch }),
      updateRules: (rules, effectiveFrom) => guarded({ type: "UPDATE_RULES", rules, effectiveFrom }),
      saveYearEnd: (yearEnd) => guarded({ type: "SAVE_YEAR_END", yearEnd }),
      reopenYearEnd: (year) => guarded({ type: "REOPEN_YEAR_END", year }),
      // Closed years: the last locked date ("" if none) and a per-entry check.
      closedThrough: closedThrough(book),
      isLocked: (e) => isEventLocked(book, e),
      settleYearEnd: (year, date) => dispatch({ type: "SETTLE_YEAR_END", year, date }),
      setTheme: (theme) => dispatch({ type: "SET_THEME", theme }),

      // --- Backup and restore ---
      persisted,
      autoSave: autoSave.status,
      restoreBackup: (incoming) => {
        takeSnapshot(root, "before-restore");
        dispatch({ type: "RESTORE_ROOT", root: incoming });
      },
      startAutoSave: async () => {
        const handle = await chooseAutoSaveFile();
        await writeAutoSave(handle, root);
        markBackedUp(root, "auto");
        setAutoSave({ handle, status: "on" });
      },
      resumeAutoSave: async () => {
        const perm = await autoSavePermission(autoSave.handle, true);
        if (perm !== "granted") return false;
        await writeAutoSave(autoSave.handle, root);
        markBackedUp(root, "auto");
        setAutoSave((a) => ({ ...a, status: "on" }));
        return true;
      },
      stopAutoSave: async () => {
        await forgetAutoSave();
        setAutoSave({ handle: null, status: "off" });
      },
      setSettings: (patch) => dispatch({ type: "SET_SETTINGS", patch }),

      // --- Language: app screens and WhatsApp messages can differ ---
      lang: root.settings?.lang || "en",
      msgLang: root.settings?.msgLang || root.settings?.lang || "en",
      t: (text, vars) => translate(root.settings?.lang || "en", text, vars),
    }),
    [state, root, kopris, autoSave, persisted]
  );

  return <KopriContext.Provider value={value}>{children}</KopriContext.Provider>;
}

// Translator for the current app language: t("Paid {amt}", { amt })
export function useT() {
  const ctx = useContext(KopriContext);
  return ctx?.t || ((text, vars) => translate("en", text, vars));
}

export function useKopri() {
  const ctx = useContext(KopriContext);
  if (!ctx) throw new Error("useKopri must be used inside <KopriProvider>");
  return ctx;
}