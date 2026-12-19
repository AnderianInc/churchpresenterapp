import { useState, useEffect, useCallback, useRef, useMemo, createContext, useContext } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { buildScriptureLowerThird } from '../utils/lowerThird';
import { storage, migrateLegacyStorage, validateSongsArray, validateScheduleArray, validateSettings, TEXT_SIZE_DEFAULTS } from './persistence';
import defaultSongs from '../data/defaultSongs';
import { writeLiveState } from './liveStateSync';

// Single canonical channel name and payload wrapper used by sender AND all receivers
export const BROADCAST_CHANNEL = 'cp_presentation';
export const makeBroadcastMsg = (type, payload) => ({ type, payload });

// Settings that affect how output windows render. Changes to these are pushed
// live over BroadcastChannel so open outputs update without a restart.
export const OUTPUT_SETTINGS_KEYS = ['outputTextScale'];

export function normalizeLiveSource(source = {}) {
  return {
    sourceType: source?.sourceType || 'camera',
    sourceId: source?.sourceId ?? source?.cameraDeviceId ?? null,
    label: source?.label || 'Camera',
    cameraDeviceId: source?.cameraDeviceId ?? null,
    captureSourceId: source?.captureSourceId ?? null,
    ...source,
  };
}

export function buildLiveSourceSlide(source) {
  const liveSource = normalizeLiveSource(source);
  const bgValue = liveSource.cameraDeviceId || liveSource.captureSourceId || liveSource.sourceId || 'live-source';

  return {
    id: `live-source-${liveSource.sourceType}-${liveSource.sourceId || Date.now()}`,
    sourceType: liveSource.sourceType,
    sourceId: liveSource.sourceId,
    label: liveSource.label,
    type: 'live-source',
    item: {
      title: liveSource.label,
      background: {
        type: liveSource.sourceType === 'stream' ? 'stream' : 'camera',
        value: bgValue,
        name: liveSource.label,
      },
    },
    // No overlay text on the live feed itself — Bible lower-thirds / custom text
    // are a separate layer added in the next phase.
    lines: '',
  };
}

export function buildLiveSourceScheduleItem(source = {}) {
  const liveSource = normalizeLiveSource(source);
  const slide = buildLiveSourceSlide(liveSource);
  return {
    id: `live-source-item-${liveSource.sourceType}-${liveSource.sourceId || Date.now()}`,
    type: 'live-source',
    title: liveSource.label || 'Live Source',
    sourceType: liveSource.sourceType,
    liveSource,
    slides: [slide],
    background: {
      type: liveSource.sourceType === 'stream' ? 'stream' : 'camera',
      value: liveSource.cameraDeviceId || liveSource.captureSourceId || liveSource.sourceId || 'live-source',
      name: liveSource.label || 'Live Source',
    },
    author: liveSource.sourceType === 'stream' ? 'Live feed' : 'Camera',
  };
}

const AppContext = createContext(null);

export function AppProvider({ children }) {
  const [songs, setSongs] = useState([]);
  const [schedule, setSchedule] = useState([]);
  const [settings, setSettings] = useState({ ...TEXT_SIZE_DEFAULTS, theme: 'dark', defaultFontSize: 44, defaultFont: 'Georgia' });
  const [activeScheduleIdx, setActiveScheduleIdx] = useState(0);
  const [activeSlideIdx, setActiveSlideIdx] = useState(0);
  /** Audience / main projector output */
  const [liveProgram, setLiveProgram] = useState(null);
  /** Stage monitor output (may mirror program or show a different slide) */
  const [liveStage, setLiveStage] = useState(null);
  /** When true, sending to program also pushes the same slide to stage */
  const [stageMirrorProgram, setStageMirrorProgram] = useState(true);
  const [isLive, setIsLive] = useState(false);
  const [isBlackout, setIsBlackout] = useState(false);
  const [isClear, setIsClear] = useState(false);          // hide foreground (text)
  const [hideBackground, setHideBackground] = useState(false); // hide screen background, keep text
  const [presentationOpen, setPresentationOpen] = useState(false);
  const [stageOpen, setStageOpen] = useState(false);
  const [streamOpen, setStreamOpen] = useState(false);
  const [selectedLiveSource, setSelectedLiveSource] = useState({
    sourceType: 'camera',
    sourceId: null,
    label: 'Camera',
    cameraDeviceId: null,
    captureSourceId: null,
  });
  const [lowerThird, setLowerThirdState] = useState({ active: false, text: '', label: '', source: '' });
  const [outputWindows, setOutputWindows] = useState([]);
  const [liveOutputs, setLiveOutputs] = useState({});
  const [liveRoleSlides, setLiveRoleSlides] = useState({});
  const [displays, setDisplays] = useState([]);
  const outputWindowRefs = useRef({});
  // Output windows closed via stopLive() are "soft closed" — kept in outputWindows
  // (isOpen:false) for reuse instead of deleted. Ids queued here tell the
  // onOutputWindowClosed listener to mark-closed rather than remove.
  const softClosingIdsRef = useRef(new Set());
  const [activeView, setActiveView] = useState('schedule');
  const [loaded, setLoaded] = useState(false);
  const [saveStatus, setSaveStatus] = useState('saved'); // 'saved' | 'saving' | 'error'
  const [recoveryData, setRecoveryData] = useState(null); // unsaved session snapshot detected on startup

  // ── Schedule undo/redo history ────────────────────────────────────────────
  const scheduleHistoryRef = useRef([]);
  const historyIdxRef = useRef(-1);
  const [ffmpegAvailable, setFfmpegAvailable] = useState(null); // null=unchecked, true/false
  const [settingsOpen, setSettingsOpen] = useState(false);

  // ── Sermon assist — shared between SermonAssistPanel and StreamPanel ──────
  const [sermonTranscript, setSermonTranscript] = useState('');
  const [sermonInterim, setSermonInterim] = useState('');
  const [sermonReferences, setSermonReferences] = useState([]);
  const [sermonSuggestions, setSermonSuggestions] = useState([]);
  const [sermonListening, setSermonListening] = useState(false);
  const [sermonSuggesting, setSermonSuggesting] = useState(false);
  const clearSermon = useCallback(() => {
    setSermonTranscript(''); setSermonInterim('');
    setSermonReferences([]); setSermonSuggestions([]);
  }, []);

  const isElectron = !!window.electronAPI;
  const path = window.location.pathname + window.location.hash;
  const isOutputView = path.includes('/presentation') || path.includes('/stage') || path.includes('/output') || path.includes('/stream') || path.includes('#/presentation') || path.includes('#/stage') || path.includes('#/output') || path.includes('#/stream');

  // ── Schedule history helper ───────────────────────────────────────────────
  const pushScheduleHistory = useCallback((snap) => {
    const newH = scheduleHistoryRef.current.slice(0, historyIdxRef.current + 1);
    newH.push(snap);
    if (newH.length > 20) newH.shift();
    scheduleHistoryRef.current = newH;
    historyIdxRef.current = newH.length - 1;
  }, []);

  const undoSchedule = useCallback(async () => {
    if (historyIdxRef.current <= 0) return;
    historyIdxRef.current -= 1;
    const snap = scheduleHistoryRef.current[historyIdxRef.current];
    setSchedule(snap);
    setSaveStatus('saving');
    try {
      if (isElectron) {
        const ok = await window.electronAPI.writeFile('schedules', snap);
        setSaveStatus(ok ? 'saved' : 'error');
      } else {
        storage.save('cp_schedule', snap);
        setSaveStatus('saved');
      }
    } catch { setSaveStatus('error'); }
  }, [isElectron]);

  const redoSchedule = useCallback(async () => {
    if (historyIdxRef.current >= scheduleHistoryRef.current.length - 1) return;
    historyIdxRef.current += 1;
    const snap = scheduleHistoryRef.current[historyIdxRef.current];
    setSchedule(snap);
    setSaveStatus('saving');
    try {
      if (isElectron) {
        const ok = await window.electronAPI.writeFile('schedules', snap);
        setSaveStatus(ok ? 'saved' : 'error');
      } else {
        storage.save('cp_schedule', snap);
        setSaveStatus('saved');
      }
    } catch { setSaveStatus('error'); }
  }, [isElectron]);

  // ── Load data ─────────────────────────────────────────────────────────────
  useEffect(() => {
    const load = async () => {
      let loadedSongs, loadedSchedule, loadedSettings;
      if (isElectron) {
        const [s, sch, st] = await Promise.all([
          window.electronAPI.readFile('songs'),
          window.electronAPI.readFile('schedules'),
          window.electronAPI.readFile('settings'),
        ]);
        loadedSongs = validateSongsArray(s) ?? defaultSongs;
        loadedSchedule = validateScheduleArray(sch);
        loadedSettings = validateSettings(st);
      } else {
        migrateLegacyStorage();
        loadedSongs = storage.load('cp_songs', validateSongsArray, defaultSongs);
        loadedSchedule = storage.load('cp_schedule', validateScheduleArray, []);
        loadedSettings = storage.load('cp_settings', validateSettings, { ...TEXT_SIZE_DEFAULTS, theme: 'dark', defaultFontSize: 44, defaultFont: 'Georgia' });
      }
      setSongs(loadedSongs);
      setSchedule(loadedSchedule);
      setSettings(loadedSettings);

      // Seed undo history with the loaded schedule
      scheduleHistoryRef.current = [loadedSchedule];
      historyIdxRef.current = 0;

      // Crash-safe recovery: check if there's a snapshot newer than last save
      try {
        const raw = localStorage.getItem('cp_recovery_snapshot');
        if (raw) {
          const snap = JSON.parse(raw);
          const schedMatch = JSON.stringify(snap.schedule) === JSON.stringify(loadedSchedule);
          const songsMatch = JSON.stringify(snap.songs) === JSON.stringify(loadedSongs);
          if (!schedMatch || !songsMatch) {
            setRecoveryData(snap);
          } else {
            localStorage.removeItem('cp_recovery_snapshot');
          }
        }
      } catch {}

      setLoaded(true);
    };
    load();
  }, [isElectron]);

  // Persist songs
  const saveSongs = useCallback(async (newSongs) => {
    setSongs(newSongs);
    setSaveStatus('saving');
    try {
      if (isElectron) {
        const ok = await window.electronAPI.writeFile('songs', newSongs);
        setSaveStatus(ok ? 'saved' : 'error');
      } else {
        storage.save('cp_songs', newSongs);
        setSaveStatus('saved');
      }
    } catch { setSaveStatus('error'); }
  }, [isElectron]);

  const saveSchedule = useCallback(async (newSchedule) => {
    setSchedule(newSchedule);
    setSaveStatus('saving');
    try {
      if (isElectron) {
        const ok = await window.electronAPI.writeFile('schedules', newSchedule);
        setSaveStatus(ok ? 'saved' : 'error');
      } else {
        storage.save('cp_schedule', newSchedule);
        setSaveStatus('saved');
      }
    } catch { setSaveStatus('error'); }
  }, [isElectron]);

  const saveSettings = useCallback(async (partial) => {
    const next = { ...settings, ...partial };
    setSettings(next);
    // Push output-rendering settings to already-open output windows. Only a
    // whitelist is sent so one window's full settings never overwrite another's.
    const liveKeys = OUTPUT_SETTINGS_KEYS.filter(k => k in partial);
    if (liveKeys.length && typeof BroadcastChannel !== 'undefined') {
      const payload = Object.fromEntries(liveKeys.map(k => [k, partial[k]]));
      const ch = new BroadcastChannel(BROADCAST_CHANNEL);
      ch.postMessage({ type: 'settings-update', payload });
      ch.close();
    }
    setSaveStatus('saving');
    try {
      if (isElectron) {
        const ok = await window.electronAPI.writeFile('settings', next);
        setSaveStatus(ok ? 'saved' : 'error');
      } else {
        storage.save('cp_settings', next);
        setSaveStatus('saved');
      }
    } catch { setSaveStatus('error'); }
  }, [settings, isElectron]);

  // Receive live output-setting changes from the operator window. Applies to
  // local state only — never writes to storage, so output windows can't clobber
  // the operator's saved settings.
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return undefined;
    const ch = new BroadcastChannel(BROADCAST_CHANNEL);
    ch.onmessage = (e) => {
      if (e.data?.type !== 'settings-update' || !e.data.payload) return;
      const incoming = e.data.payload;
      const accepted = Object.fromEntries(OUTPUT_SETTINGS_KEYS.filter(k => k in incoming).map(k => [k, incoming[k]]));
      if (Object.keys(accepted).length) setSettings(prev => ({ ...prev, ...accepted }));
    };
    return () => ch.close();
  }, []);

  // Electron listeners
  useEffect(() => {
    if (!isElectron) return;
    const offs = [
      window.electronAPI.onPresentationClosed(() => setPresentationOpen(false)),
      window.electronAPI.onStageClosed(() => setStageOpen(false)),
      window.electronAPI.onStreamClosed(() => setStreamOpen(false)),
      window.electronAPI.onOutputWindowClosed((id) => {
        if (softClosingIdsRef.current.has(id)) {
          softClosingIdsRef.current.delete(id);
          setOutputWindows(prev => prev.map(w => w.id === id ? { ...w, isOpen: false, mediaSourceId: null } : w));
        } else {
          setOutputWindows(prev => prev.filter(w => w.id !== id));
        }
      }),
    ];
    window.electronAPI.getOutputWindows()
      .then(windows => setOutputWindows(windows.map(w => ({ ...w, isOpen: true }))))
      .catch(() => {});
    window.electronAPI.getDisplays().then(setDisplays).catch(() => {});
    // Check FFmpeg availability for social streaming
    window.electronAPI.checkFfmpeg().then(r => setFfmpegAvailable(r?.available ?? false)).catch(() => setFfmpegAvailable(false));
    return () => offs.forEach(f => f());
  }, [isElectron]);

  useEffect(() => {
    if (isElectron) return;
    return () => {
      Object.values(outputWindowRefs.current).forEach(win => win?.close?.());
      outputWindowRefs.current = {};
    };
  }, [isElectron]);

  // Restore previously-created (but not currently open) outputs from settings once,
  // so outputs survive an app restart or a soft-close instead of vanishing.
  const restoredSavedOutputsRef = useRef(false);
  useEffect(() => {
    if (!loaded || restoredSavedOutputsRef.current) return;
    restoredSavedOutputsRef.current = true;
    const saved = settings.savedOutputs;
    if (!Array.isArray(saved) || saved.length === 0) return;
    setOutputWindows(prev => {
      const liveIds = new Set(prev.map(w => w.id));
      const closedOnes = saved
        .filter(w => w && w.id && !liveIds.has(w.id))
        .map(w => ({ ...w, isOpen: false }));
      return [...prev, ...closedOnes];
    });
  }, [loaded, settings.savedOutputs]);

  // Persist output metadata (not isOpen — that's runtime-only) whenever outputs
  // are created, renamed, moved, or deleted, so they survive across restarts.
  const outputsSignatureRef = useRef('');
  useEffect(() => {
    if (!loaded) return;
    const minimal = outputWindows.map(({ id, role, displayIdx, title }) => ({ id, role, displayIdx, title }));
    const sig = JSON.stringify(minimal);
    if (sig === outputsSignatureRef.current) return;
    outputsSignatureRef.current = sig;
    saveSettings({ savedOutputs: minimal });
  }, [outputWindows, loaded, saveSettings]);

  // Song CRUD
  const addSong = useCallback((song) => {
    const newSong = { ...song, id: uuidv4() };
    saveSongs([...songs, newSong]);
    return newSong;
  }, [songs, saveSongs]);

  const updateSong = useCallback((id, updates) => {
    const updated = songs.map(s => s.id === id ? { ...s, ...updates } : s);
    saveSongs(updated);
  }, [songs, saveSongs]);

  const deleteSong = useCallback((id) => {
    saveSongs(songs.filter(s => s.id !== id));
  }, [songs, saveSongs]);

  // Schedule ops
  const addToSchedule = useCallback((item) => {
    const entry = { ...item, scheduleId: uuidv4() };
    const newSch = [...schedule, entry];
    pushScheduleHistory(newSch);
    saveSchedule(newSch);
    setActiveScheduleIdx(newSch.length - 1);
    setActiveSlideIdx(0);
    return entry;
  }, [schedule, saveSchedule, pushScheduleHistory]);

  const addLiveSourceToSchedule = useCallback((source) => {
    const liveSource = normalizeLiveSource(source);
    const item = buildLiveSourceScheduleItem(liveSource);
    return addToSchedule(item);
  }, [addToSchedule]);

  const removeFromSchedule = useCallback((scheduleId) => {
    const idx = schedule.findIndex(s => s.scheduleId === scheduleId);
    if (idx === -1) return;
    const newSch = schedule.filter(s => s.scheduleId !== scheduleId);
    pushScheduleHistory(newSch);
    saveSchedule(newSch);
    if (idx < activeScheduleIdx) {
      setActiveScheduleIdx(Math.max(0, activeScheduleIdx - 1));
    } else if (idx === activeScheduleIdx) {
      setActiveScheduleIdx(Math.min(activeScheduleIdx, Math.max(0, newSch.length - 1)));
    }
    setActiveSlideIdx(0);
  }, [schedule, saveSchedule, activeScheduleIdx, pushScheduleHistory]);

  const updateScheduleItem = useCallback((scheduleId, patch) => {
    const newSch = schedule.map(s => s.scheduleId === scheduleId ? { ...s, ...patch } : s);
    pushScheduleHistory(newSch);
    saveSchedule(newSch);
  }, [schedule, saveSchedule, pushScheduleHistory]);

  const reorderSchedule = useCallback((newOrder) => {
    pushScheduleHistory(newOrder);
    saveSchedule(newOrder);
  }, [saveSchedule, pushScheduleHistory]);

  // ── Saved Service Orders ──────────────────────────────────────────────────
  const saveServiceOrder = useCallback((name) => {
    const savedServices = settings.savedServices || [];
    const entry = {
      id: uuidv4(),
      name: (name || '').trim() || 'Service',
      savedAt: new Date().toISOString(),
      items: schedule,
    };
    saveSettings({ savedServices: [...savedServices, entry] });
  }, [schedule, settings, saveSettings]);

  const loadServiceOrder = useCallback((savedService) => {
    const newSch = savedService.items.map(item => ({ ...item, scheduleId: uuidv4() }));
    pushScheduleHistory(newSch);
    saveSchedule(newSch);
    setActiveScheduleIdx(0);
    setActiveSlideIdx(0);
  }, [saveSchedule, pushScheduleHistory]);

  const deleteSavedService = useCallback((id) => {
    const savedServices = (settings.savedServices || []).filter(s => s.id !== id);
    saveSettings({ savedServices });
  }, [settings, saveSettings]);

  const clearSchedule = useCallback(() => {
    pushScheduleHistory([]);
    saveSchedule([]);
    setActiveScheduleIdx(0);
    setActiveSlideIdx(0);
    // Reset all live outputs to standby
    setLiveProgram(null);
    setLiveStage(null);
    setLiveOutputs({});
    setLiveRoleSlides({});
    setIsLive(false);
    setIsBlackout(false);
    setIsClear(false);
    setHideBackground(false);
    if (isElectron) {
      window.electronAPI.sendSlideProgram(null);
      window.electronAPI.sendSlideStage(null);
      window.electronAPI.sendBlackout(false);
      window.electronAPI.sendClear(false);
      window.electronAPI.sendOutputState({
        programSlide: null, stageSlide: null,
        stageMirror: true, isBlackout: false, isClear: false,
        outputs: {}, roleSlides: {},
      });
    } else {
      writeLiveState({
        programSlide: null, stageSlide: null,
        stageMirror: true, isBlackout: false, isClear: false,
        outputs: {}, roleSlides: {},
      });
      broadcastRef.current?.postMessage(makeBroadcastMsg('state-sync', {
        programSlide: null, stageSlide: null,
        stageMirror: true, isBlackout: false, isClear: false,
        outputs: {}, roleSlides: {},
      }));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saveSchedule, pushScheduleHistory, isElectron]);

  // Crash-safe autosave — write snapshot to localStorage every 60s
  // Uses refs so the interval doesn't restart on every schedule/songs change
  const scheduleSnapRef = useRef(schedule);
  const songsSnapRef = useRef(songs);
  useEffect(() => { scheduleSnapRef.current = schedule; }, [schedule]);
  useEffect(() => { songsSnapRef.current = songs; }, [songs]);
  useEffect(() => {
    if (!loaded) return;
    const id = setInterval(() => {
      try {
        localStorage.setItem('cp_recovery_snapshot', JSON.stringify({
          schedule: scheduleSnapRef.current,
          songs: songsSnapRef.current,
          timestamp: Date.now(),
        }));
      } catch {}
    }, 60000);
    return () => clearInterval(id);
  }, [loaded]);

  const restoreRecovery = useCallback(async (snap) => {
    if (snap.songs) await saveSongs(snap.songs);
    await saveSchedule(snap.schedule);
    localStorage.removeItem('cp_recovery_snapshot');
    setRecoveryData(null);
  }, [saveSongs, saveSchedule]);

  // Derived next-slide for confidence/stage monitors — computed reactively so
  // sendOutputState and broadcast payloads always carry the current value.
  const liveNextSlide = useMemo(() => {
    const currentItemSlides = schedule[activeScheduleIdx]?.slides || [];
    if (activeSlideIdx < currentItemSlides.length - 1) {
      const s = currentItemSlides[activeSlideIdx + 1];
      return s ? { ...s, item: schedule[activeScheduleIdx] } : null;
    }
    if (activeScheduleIdx < schedule.length - 1) {
      const nextItem = schedule[activeScheduleIdx + 1];
      const s = nextItem?.slides?.[0];
      return s ? { ...s, item: nextItem } : null;
    }
    return null;
  }, [schedule, activeScheduleIdx, activeSlideIdx]);

  // Stable BroadcastChannel ref for browser mode
  const broadcastRef = useRef(null);
  useEffect(() => {
    if (!isElectron && typeof BroadcastChannel !== 'undefined') {
      broadcastRef.current = new BroadcastChannel(BROADCAST_CHANNEL);
      broadcastRef.current.onmessage = (e) => {
        const { type } = e.data || {};
        if (type !== 'state-request' || isOutputView) return;
        const payload = {
          programSlide: liveProgram,
          stageSlide: liveStage,
          stageMirror: stageMirrorProgram,
          isBlackout,
          isClear,
          hideBackground,
          outputs: liveOutputs,
          roleSlides: liveRoleSlides,
          nextSlide: liveNextSlide,
        };
        broadcastRef.current?.postMessage(makeBroadcastMsg('state-sync', payload));
      };
    }
    return () => { broadcastRef.current?.close(); broadcastRef.current = null; };
  // liveOutputs/liveRoleSlides intentionally omitted — adding them would
  // tear down and recreate the BroadcastChannel on every live state change
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isElectron, isOutputView, liveProgram, liveStage, stageMirrorProgram, isBlackout, isClear, hideBackground, liveNextSlide]);

  const broadcast = useCallback((type, payload) => {
    broadcastRef.current?.postMessage(makeBroadcastMsg(type, payload));
  }, []);

  const persistBrowserLive = useCallback((overrides = {}) => {
    writeLiveState({
      programSlide: liveProgram,
      stageSlide: liveStage,
      stageMirror: stageMirrorProgram,
      isBlackout,
      isClear,
      hideBackground,
      outputs: { ...liveOutputs, ...(overrides.outputs || {}) },
      roleSlides: { ...liveRoleSlides, ...(overrides.roleSlides || {}) },
      selectedLiveSource: selectedLiveSource || overrides.selectedLiveSource || null,
      ...overrides,
    });
  }, [liveProgram, liveStage, stageMirrorProgram, isBlackout, isClear, hideBackground, liveOutputs, liveRoleSlides, selectedLiveSource]);

  const sendOutputState = useCallback((overrideProgram, overrideStage) => {
    if (!isElectron) return;
    const effectiveProgram = overrideProgram !== undefined ? overrideProgram : liveProgram;
    const effectiveStage = overrideStage !== undefined ? overrideStage : liveStage;
    const outputs = outputWindows.reduce((acc, output) => {
      const slide = liveOutputs[output.id]
        ?? liveRoleSlides[output.role]
        ?? (output.role === 'stage'
          ? (stageMirrorProgram ? effectiveProgram : effectiveStage)
          : effectiveProgram);
      acc[output.id] = { role: output.role, slide };
      return acc;
    }, {});
    window.electronAPI.sendOutputState({
      programSlide: effectiveProgram,
      stageSlide: effectiveStage,
      stageMirror: stageMirrorProgram,
      isBlackout,
      isClear,
      hideBackground,
      outputs,
      roleSlides: liveRoleSlides,
      nextSlide: liveNextSlide,
      selectedLiveSource,
    });
  }, [isElectron, liveProgram, liveStage, stageMirrorProgram, isBlackout, isClear, hideBackground, outputWindows, liveOutputs, liveRoleSlides, liveNextSlide, selectedLiveSource]);

  const pushLowerThird = useCallback((data) => {
    setLowerThirdState(data);
    if (isElectron) {
      window.electronAPI.sendLowerThird(data);
    } else {
      broadcast('lower-third', data);
    }
  }, [isElectron, broadcast]);

  const sendStreamConfig = useCallback((config) => {
    const normalised = normalizeLiveSource(config);
    setSelectedLiveSource((prev) => ({ ...prev, ...normalised }));
    if (isElectron) {
      window.electronAPI.sendStreamConfig(normalised);
    } else {
      broadcast('stream-config', normalised);
    }
  }, [isElectron, broadcast]);

  const goLiveProgram = useCallback((slide) => {
    const scriptureLowerThird = buildScriptureLowerThird(slide);
    if (scriptureLowerThird) pushLowerThird(scriptureLowerThird);

    setLiveProgram(slide);
    setIsBlackout(false);
    setIsClear(false);
    setHideBackground(false);
    const newStage = stageMirrorProgram ? slide : liveStage;
    if (stageMirrorProgram) setLiveStage(slide);
    const stageWithNext = { ...newStage, nextSlide: liveNextSlide };
    if (isElectron) {
      window.electronAPI.sendSlideProgram(slide);
      window.electronAPI.sendSlideStage(stageWithNext);
      sendOutputState(slide, newStage);
    } else {
      const sentAt = Date.now();
      persistBrowserLive({
        programSlide: slide,
        stageSlide: stageMirrorProgram ? slide : liveStage,
        isBlackout: false,
        isClear: false,
      });
      broadcast('slide-program', slide ? { ...slide, _sentAt: sentAt } : slide);
      broadcast('slide-stage', stageWithNext ? { ...stageWithNext, _sentAt: sentAt } : stageWithNext);
    }
  }, [isElectron, broadcast, stageMirrorProgram, liveStage, persistBrowserLive, sendOutputState, liveNextSlide, pushLowerThird]);

  /** Send a different slide to the stage output (ignored while stage mirrors program) */
  const goLiveStage = useCallback((slide) => {
    if (stageMirrorProgram) return;
    setLiveStage(slide);
    if (isElectron) {
      window.electronAPI.sendSlideStage(slide);
      sendOutputState(undefined, slide);
    } else {
      persistBrowserLive({ stageSlide: slide });
      broadcast('slide-stage', slide);
    }
  }, [isElectron, broadcast, stageMirrorProgram, persistBrowserLive, sendOutputState]);

  const goLiveOutput = useCallback((idOrRole, slide) => {
    const scriptureLowerThird = buildScriptureLowerThird(slide);
    if (scriptureLowerThird) pushLowerThird(scriptureLowerThird);

    const isOpenOutput = outputWindows.some((output) => output.id === idOrRole);
    if (isOpenOutput) {
      setLiveOutputs((prev) => ({ ...prev, [idOrRole]: slide }));
    } else {
      setLiveRoleSlides((prev) => ({ ...prev, [idOrRole]: slide }));
    }
    setIsBlackout(false);
    setIsClear(false);
    setHideBackground(false);
    if (isElectron) {
      sendOutputState();
    } else {
      if (isOpenOutput) {
        persistBrowserLive({ outputs: { [idOrRole]: slide } });
        broadcast('output-target', { id: idOrRole, slide });
      } else {
        persistBrowserLive({ roleSlides: { [idOrRole]: slide } });
        broadcast('output-role-target', { role: idOrRole, slide });
      }
    }
  }, [isElectron, outputWindows, persistBrowserLive, sendOutputState, broadcast, pushLowerThird]);

  const goLiveAll = useCallback((slide) => {
    const scriptureLowerThird = buildScriptureLowerThird(slide);
    if (scriptureLowerThird) pushLowerThird(scriptureLowerThird);

    const outputs = outputWindows.reduce((acc, output) => ({
      ...acc,
      [output.id]: slide,
    }), {});

    setLiveProgram(slide);
    setLiveStage(slide);
    setLiveOutputs(outputs);
    setLiveRoleSlides((prev) => ({
      ...prev,
      announcement: slide,
      background: slide,
      confidence: slide,
    }));
    setIsBlackout(false);
    setIsClear(false);
    setHideBackground(false);

    const stageWithNext = { ...slide, nextSlide: liveNextSlide };
    if (isElectron) {
      window.electronAPI.sendSlideProgram(slide);
      window.electronAPI.sendSlideStage(stageWithNext);
      sendOutputState(slide, slide);
    } else {
      persistBrowserLive({
        programSlide: slide,
        stageSlide: slide,
        outputs,
        roleSlides: { announcement: slide, background: slide, confidence: slide },
        isBlackout: false,
        isClear: false,
      });
      broadcast('slide-program', slide);
      broadcast('slide-stage', stageWithNext);
      Object.keys(outputs).forEach((id) => broadcast('output-target', { id, slide }));
      ['announcement', 'background', 'confidence'].forEach((role) => broadcast('output-role-target', { role, slide }));
    }
  }, [isElectron, outputWindows, persistBrowserLive, sendOutputState, broadcast, liveNextSlide, pushLowerThird]);

  const goLiveSource = useCallback((source) => {
    const safeSource = normalizeLiveSource(source);
    setSelectedLiveSource(safeSource);
    sendStreamConfig(safeSource);
    goLiveProgram(buildLiveSourceSlide(safeSource));
  }, [sendStreamConfig, goLiveProgram]);

  const goLive = goLiveProgram;

  /** Marks the console as explicitly "live" — only called from the toolbar Go Live action, never from routing sends */
  const markLive = useCallback(() => setIsLive(true), []);

  const updateStageMirror = useCallback((mirror) => {
    setStageMirrorProgram(mirror);
    if (mirror && liveProgram) {
      setLiveStage(liveProgram);
      if (isElectron) {
        window.electronAPI.sendSlideStage(liveProgram);
        sendOutputState();
      } else {
        persistBrowserLive({ stageMirror: true, stageSlide: liveProgram });
        broadcast('slide-stage', liveProgram);
      }
    } else if (!mirror) {
      setLiveStage((prev) => liveProgram ?? prev);
      const stagePayload = liveProgram ?? liveStage;
      if (isElectron && stagePayload) {
        window.electronAPI.sendSlideStage(stagePayload);
        sendOutputState();
      } else if (!isElectron) {
        persistBrowserLive({ stageMirror: false, stageSlide: liveProgram ?? liveStage });
        if (stagePayload) broadcast('slide-stage', stagePayload);
      }
    }
  }, [liveProgram, liveStage, isElectron, broadcast, persistBrowserLive, sendOutputState]);

  const toggleBlackout = useCallback(() => {
    const next = !isBlackout;
    setIsBlackout(next);
    if (isElectron) {
      window.electronAPI.sendBlackout(next);
      sendOutputState();
    } else {
      persistBrowserLive({ isBlackout: next });
      broadcast('blackout', next);
    }
  }, [isBlackout, isElectron, broadcast, persistBrowserLive, sendOutputState]);

  /**
   * End the live program — blanks all outputs, clears the live indicator, and
   * closes any open output windows. Entries stay in outputWindows (isOpen:false)
   * so they can be reopened later; only deleting from Output Manager removes them.
   */
  const stopLive = useCallback(() => {
    setIsLive(false);
    setIsBlackout(true);
    if (isElectron) {
      outputWindows.forEach((w) => {
        if (w.isOpen !== false) {
          softClosingIdsRef.current.add(w.id);
          window.electronAPI.closeOutputWindow(w.id);
        }
      });
      window.electronAPI.sendBlackout(true);
      sendOutputState();
    } else {
      Object.entries(outputWindowRefs.current).forEach(([id, win]) => {
        win?.close?.();
        delete outputWindowRefs.current[id];
      });
      setOutputWindows(prev => prev.map(w => (w.isOpen !== false ? { ...w, isOpen: false } : w)));
      persistBrowserLive({ isBlackout: true });
      broadcast('blackout', true);
    }
  }, [isElectron, outputWindows, broadcast, persistBrowserLive, sendOutputState]);

  /** Reopen a previously closed (but still saved) output window */
  const reopenOutputWindow = useCallback(async (id) => {
    const w = outputWindows.find(x => x.id === id);
    if (!w) return;
    if (isElectron) {
      const result = await window.electronAPI.openOutputWindow({ id: w.id, role: w.role, displayIndex: w.displayIdx, title: w.title });
      // Reopening spawns a brand-new native window, so its capture source id changes too.
      setOutputWindows(prev => prev.map(x => x.id === id ? { ...x, isOpen: true, mediaSourceId: result?.mediaSourceId || x.mediaSourceId } : x));
    } else {
      const win = window.open(`/output?role=${encodeURIComponent(w.role)}&id=${encodeURIComponent(id)}`, id, 'width=1280,height=720');
      if (win) {
        outputWindowRefs.current[id] = win;
        setOutputWindows(prev => prev.map(x => x.id === id ? { ...x, isOpen: true } : x));
      }
    }
  }, [isElectron, outputWindows]);

  const toggleClear = useCallback(() => {
    const next = !isClear;
    setIsClear(next);
    if (isElectron) {
      window.electronAPI.sendClear(next);
      sendOutputState();
    } else {
      persistBrowserLive({ isClear: next });
      broadcast('clear', next);
    }
  }, [isClear, isElectron, broadcast, persistBrowserLive, sendOutputState]);

  // Hide the screen background (keep the text/foreground). Rides on the output-state
  // payload for Electron (the debounced re-send propagates the change) and a
  // dedicated broadcast for browser outputs.
  const toggleHideBackground = useCallback(() => {
    const next = !hideBackground;
    setHideBackground(next);
    if (isElectron) {
      sendOutputState();
    } else {
      persistBrowserLive({ hideBackground: next });
      broadcast('hide-background', next);
    }
  }, [hideBackground, isElectron, broadcast, persistBrowserLive, sendOutputState]);

  const openPresentation = useCallback(async (displayIdx = 1) => {
    if (isElectron) {
      await window.electronAPI.openPresentation(displayIdx);
      setPresentationOpen(true);
    } else {
      const win = window.open('/presentation', 'presentation', 'width=1280,height=720');
      if (win) setPresentationOpen(true);
    }
  }, [isElectron]);

  const closePresentation = useCallback(async () => {
    if (isElectron) await window.electronAPI.closePresentation();
    setPresentationOpen(false);
  }, [isElectron]);

  const openStage = useCallback(async () => {
    if (isElectron) {
      await window.electronAPI.openStage();
      setStageOpen(true);
    } else {
      const win = window.open('/stage', 'stage', 'width=1024,height=768');
      if (win) setStageOpen(true);
    }
  }, [isElectron]);

  const closeStage = useCallback(async () => {
    if (isElectron) await window.electronAPI.closeStage();
    setStageOpen(false);
  }, [isElectron]);

  const openStream = useCallback(async (displayIdx = 0) => {
    if (isElectron) {
      await window.electronAPI.openStream(displayIdx);
      setStreamOpen(true);
    } else {
      const win = window.open('/stream', 'stream', 'width=1280,height=720');
      if (win) setStreamOpen(true);
    }
  }, [isElectron]);

  const closeStream = useCallback(async () => {
    if (isElectron) await window.electronAPI.closeStream();
    setStreamOpen(false);
  }, [isElectron]);


  const updateDisplayLabel = useCallback((displayIdx, label) => {
    const newLabels = { ...(settings.displayLabels || {}) };
    if (label) newLabels[displayIdx] = label;
    else delete newLabels[displayIdx];
    saveSettings({ displayLabels: newLabels });
  }, [settings, saveSettings]);

  const saveRoutingPreset = useCallback((name) => {
    const preset = {
      id: uuidv4(),
      name,
      outputs: outputWindows.map(w => ({ role: w.role, displayIdx: w.displayIdx, title: w.title })),
    };
    const newPresets = [...(settings.routingPresets || []), preset];
    saveSettings({ routingPresets: newPresets });
  }, [settings, outputWindows, saveSettings]);

  const deleteRoutingPreset = useCallback((presetId) => {
    const newPresets = (settings.routingPresets || []).filter(p => p.id !== presetId);
    saveSettings({ routingPresets: newPresets });
  }, [settings, saveSettings]);

  const createOutputWindow = useCallback(async ({ role, displayIdx = 1, title }) => {
    const id = uuidv4();
    const windowData = { id, role, displayIdx, title: title || role, isOpen: true };
    setOutputWindows(prev => [...prev, windowData]);

    if (isElectron) {
      const result = await window.electronAPI.openOutputWindow({ id, role, displayIndex: displayIdx, title: windowData.title });
      if (result?.mediaSourceId) {
        windowData.mediaSourceId = result.mediaSourceId;
        setOutputWindows(prev => prev.map(w => w.id === id ? { ...w, mediaSourceId: result.mediaSourceId } : w));
      }
      sendOutputState();
    } else {
      const win = window.open(`/output?role=${encodeURIComponent(role)}&id=${encodeURIComponent(id)}`, id, 'width=1280,height=720');
      if (win) outputWindowRefs.current[id] = win;
    }

    return windowData;
  }, [isElectron, sendOutputState]);

  const moveOutputWindow = useCallback(async (id, displayIdx) => {
    setOutputWindows(prev => prev.map((w) => w.id === id ? { ...w, displayIdx } : w));
    if (!isElectron) return;
    const success = await window.electronAPI.moveOutputWindow({ id, displayIndex: displayIdx });
    if (!success) {
      const windows = await window.electronAPI.getOutputWindows().catch(() => []);
      setOutputWindows(windows);
    }
  }, [isElectron]);

  const updateOutputWindowRole = useCallback(async (id, role) => {
    setOutputWindows(prev => prev.map((w) => w.id === id ? { ...w, role, title: role } : w));
    if (!isElectron) return;
    await window.electronAPI.updateOutputWindowRole({ id, role, title: role });
  }, [isElectron]);

  // Rename an output's user-facing title without changing its role/behaviour.
  const renameOutputWindow = useCallback(async (id, rawTitle) => {
    const w = outputWindows.find(x => x.id === id);
    if (!w) return;
    const title = (rawTitle || '').trim() || w.role;
    setOutputWindows(prev => prev.map(x => x.id === id ? { ...x, title } : x));
    if (isElectron) await window.electronAPI.updateOutputWindowRole({ id, role: w.role, title });
  }, [isElectron, outputWindows]);

  /** Permanently delete an output — closes its window (if open) and removes it from the saved list. */
  const closeOutputWindow = useCallback(async (id) => {
    setOutputWindows(prev => prev.filter(w => w.id !== id));
    setLiveOutputs(prev => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    if (isElectron) {
      await window.electronAPI.closeOutputWindow(id);
    } else {
      const win = outputWindowRefs.current[id];
      if (win) {
        win.close();
        delete outputWindowRefs.current[id];
      }
    }
  }, [isElectron]);

  /** Close an output's window but keep it saved in outputWindows (isOpen:false) for later reuse. */
  const closeOutputWindowOnly = useCallback(async (id) => {
    if (isElectron) {
      softClosingIdsRef.current.add(id);
      await window.electronAPI.closeOutputWindow(id);
    } else {
      const win = outputWindowRefs.current[id];
      if (win) {
        win.close();
        delete outputWindowRefs.current[id];
      }
      setOutputWindows(prev => prev.map(w => w.id === id ? { ...w, isOpen: false } : w));
    }
  }, [isElectron]);

  // loadRoutingPreset uses refs to avoid stale closure on outputWindows / callbacks
  const outputWindowsRef = useRef(outputWindows);
  useEffect(() => { outputWindowsRef.current = outputWindows; }, [outputWindows]);
  const closeOutputWindowRef = useRef(closeOutputWindow);
  useEffect(() => { closeOutputWindowRef.current = closeOutputWindow; }, [closeOutputWindow]);
  const createOutputWindowRef = useRef(createOutputWindow);
  useEffect(() => { createOutputWindowRef.current = createOutputWindow; }, [createOutputWindow]);

  const loadRoutingPreset = useCallback(async (preset) => {
    const current = outputWindowsRef.current;
    await Promise.all(current.map(w => closeOutputWindowRef.current(w.id)));
    for (const w of preset.outputs) {
      await createOutputWindowRef.current({ role: w.role, displayIdx: w.displayIdx, title: w.title });
    }
  }, []);

  const sendYouTubeControl = useCallback((func, args = []) => {
    const payload = { func, args };
    if (isElectron) {
      window.electronAPI.sendYouTubeControl(payload);
    } else {
      broadcastRef.current?.postMessage(makeBroadcastMsg('youtube-control', payload));
    }
  }, [isElectron]);

  const sendVideoControl = useCallback((func, args = []) => {
    const payload = { func, args };
    if (isElectron) {
      window.electronAPI.sendVideoControl(payload);
    } else {
      broadcastRef.current?.postMessage(makeBroadcastMsg('video-control', payload));
    }
  }, [isElectron]);

  const currentItem = schedule[activeScheduleIdx] || null;
  const currentSlides = currentItem?.slides || [];
  const currentSlide = currentSlides[activeSlideIdx] || null;

  const nextSlide = useCallback(() => {
    if (activeSlideIdx < currentSlides.length - 1) {
      setActiveSlideIdx(activeSlideIdx + 1);
    } else if (activeScheduleIdx < schedule.length - 1) {
      setActiveScheduleIdx(activeScheduleIdx + 1);
      setActiveSlideIdx(0);
    }
  }, [activeSlideIdx, currentSlides.length, activeScheduleIdx, schedule.length]);

  const prevSlide = useCallback(() => {
    if (activeSlideIdx > 0) {
      setActiveSlideIdx(activeSlideIdx - 1);
    } else if (activeScheduleIdx > 0) {
      const prevItem = schedule[activeScheduleIdx - 1];
      setActiveScheduleIdx(activeScheduleIdx - 1);
      setActiveSlideIdx((prevItem?.slides?.length || 1) - 1);
    }
  }, [activeSlideIdx, activeScheduleIdx, schedule]);

  // Re-broadcast output state when window configuration or routing changes.
  // Debounced so rapid state transitions (e.g. schedule load) don't spam IPC.
  // Only the operator (main) window may push output state — output/stream/stage
  // windows mount the same AppProvider but with empty live state, so letting them
  // run this would blank every other screen the moment one of them opens.
  const sendOutputStateDebounceRef = useRef(null);
  useEffect(() => {
    if (!isElectron || isOutputView) return;
    clearTimeout(sendOutputStateDebounceRef.current);
    sendOutputStateDebounceRef.current = setTimeout(() => sendOutputState(), 50);
    return () => clearTimeout(sendOutputStateDebounceRef.current);
  }, [isElectron, isOutputView, sendOutputState]);

  // When a newly-opened output window requests the current state, the operator
  // re-pushes everything so the new window populates immediately — without this,
  // it would stay blank until the next slide change.
  useEffect(() => {
    if (!isElectron || isOutputView) return undefined;
    return window.electronAPI?.onRequestOutputState?.(() => {
      sendOutputState();
      if (liveProgram) window.electronAPI.sendSlideProgram(liveProgram);
      const stagePayload = stageMirrorProgram ? liveProgram : liveStage;
      if (stagePayload) window.electronAPI.sendSlideStage({ ...stagePayload, nextSlide: liveNextSlide });
      window.electronAPI.sendBlackout(isBlackout);
      window.electronAPI.sendClear(isClear);
    });
  }, [isElectron, isOutputView, sendOutputState, liveProgram, liveStage, stageMirrorProgram, liveNextSlide, isBlackout, isClear]);

  return (
    <AppContext.Provider value={{
      songs, schedule, settings, loaded, saveStatus,
      activeScheduleIdx, setActiveScheduleIdx,
      activeSlideIdx, setActiveSlideIdx,
      liveSlide: liveProgram,
      liveProgram,
      liveStage,
      liveOutputs,
      liveRoleSlides,
      liveNextSlide,
      stageMirrorProgram,
      setStageMirrorProgram: updateStageMirror,
      isLive, isBlackout, isClear, hideBackground,
      presentationOpen, stageOpen,
      streamOpen, lowerThird,
      selectedLiveSource, setSelectedLiveSource,
      displays, outputWindows, createOutputWindow, moveOutputWindow, updateOutputWindowRole, renameOutputWindow, closeOutputWindow, closeOutputWindowOnly, reopenOutputWindow,
      saveSettings, updateDisplayLabel, saveRoutingPreset, loadRoutingPreset, deleteRoutingPreset,
      ffmpegAvailable,
      settingsOpen, setSettingsOpen,
      activeView, setActiveView,
      currentItem, currentSlides, currentSlide,
      isElectron,
      sermonTranscript, setSermonTranscript,
      sermonInterim, setSermonInterim,
      sermonReferences, setSermonReferences,
      sermonSuggestions, setSermonSuggestions,
      sermonListening, setSermonListening,
      sermonSuggesting, setSermonSuggesting,
      clearSermon,
      recoveryData, setRecoveryData, restoreRecovery,
      undoSchedule, redoSchedule,
      addSong, updateSong, deleteSong,
      addToSchedule, addLiveSourceToSchedule, removeFromSchedule, updateScheduleItem, reorderSchedule, clearSchedule,
      saveServiceOrder, loadServiceOrder, deleteSavedService,
      goLive, goLiveSource, goLiveProgram, goLiveStage, goLiveOutput, goLiveAll, markLive, stopLive, toggleBlackout, toggleClear, toggleHideBackground,
      openPresentation, closePresentation, openStage, closeStage,
      openStream, closeStream, pushLowerThird, sendStreamConfig,
      selectedLiveSource,
      sendYouTubeControl,
      sendVideoControl,
      nextSlide, prevSlide,
    }}>
      {children}
    </AppContext.Provider>
  );
}

export const useApp = () => useContext(AppContext);
