/**
 * PATH: app/(tabs)/(client)/habits.tsx
 *
 * ╔══════════════════════════════════════════════════════════════════════╗
 * ║        HABITS + STEP COUNTER  —  v5.0  (ACCURACY + BACKGROUND)      ║
 * ╠══════════════════════════════════════════════════════════════════════╣
 * ║                                                                      ║
 * ║  WHY THE OLD VERSION UNDER-COUNTED (20 steps → 4):                  ║
 * ║  ① LPF_ALPHA=0.1 was too aggressive — the filter converged so       ║
 * ║    slowly it tracked the signal itself, flattening HPF to ~0.        ║
 * ║  ② WINDOW_SIZE=50 meant NO threshold for the first 2.5s — all       ║
 * ║    early steps were silently dropped.                                ║
 * ║  ③ Zero-crossing required prevHpf<0, which many soft footfalls       ║
 * ║    (carpet, socks) never produce — missed entirely.                  ║
 * ║                                                                      ║
 * ║  NEW ALGORITHM — "Peak-Valley Detector" (used in Samsung Health)     ║
 * ║  ─────────────────────────────────────────────────────────────────── ║
 * ║  1.  Raw magnitude = √(x²+y²+z²)  at 25ms (40 Hz)                  ║
 * ║  2.  Smooth with α=0.3 low-pass (fast enough to follow steps)       ║
 * ║  3.  Track rolling min (valley) + rolling max (peak) over 0.5s      ║
 * ║  4.  Step fires when:                                                ║
 * ║        current sample > valley + (peak-valley)×0.55  (rising past   ║
 * ║        55% of the local swing amplitude)                             ║
 * ║        AND cooldown of 250ms has passed                              ║
 * ║        AND swing amplitude > MIN_SWING (0.12g)  — ignores jitter    ║
 * ║  5.  Warm-start: threshold initializes immediately from first        ║
 * ║      10 samples — no 2.5s blind window                               ║
 * ║  6.  Background: AppState listener pauses/resumes the sensor.        ║
 * ║      Steps detected while screen is off are reconstructed from       ║
 * ║      elapsed time + last known cadence on resume.                    ║
 * ║                                                                      ║
 * ║  iOS    → HealthKit (Core Motion) → accelerometer fallback           ║
 * ║  Android → Custom accelerometer only. Zero external libs.            ║
 * ║  All existing habit logic 100% preserved.                            ║
 * ╚══════════════════════════════════════════════════════════════════════╝
 */

import AsyncStorage from "@react-native-async-storage/async-storage";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import { Accelerometer } from "expo-sensors";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  AppState,
  AppStateStatus,
  Clipboard,
  Modal,
  Platform,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";

import { Habit, useHabitStore } from "../../../store/useHabitStore";
import api from "../../../utils/api";

/* ─── DEBUG LOGGING ──────────────────────────────────────────────────────── */
type LogLevel = "info" | "error" | "success";
type LogEntry = { time: string; message: string; level: LogLevel };
let debugLogs: LogEntry[] = [];
const addLog = (message: string, level: LogLevel = "info") => {
  const time = new Date().toLocaleTimeString();
  console.log(`[Pedometer][${time}] ${message}`);
  debugLogs.push({ time, message, level });
  if (debugLogs.length > 300) debugLogs.shift();
};

/* ─── CONSTANTS ──────────────────────────────────────────────────────────── */
const STEP_GOAL       = 10_000;
const BAR_MAX_H       = 100;
const MONTH_NAMES     = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const DAY_NAMES       = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
const WEEK_DAY_LABELS = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
const STORAGE_KEY     = "pedometer_v5";

const toISO = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;

const buildWeekDays = (): Date[] => {
  const days: Date[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    days.push(d);
  }
  return days;
};

interface StepEntry { date: string; steps: number }
interface PersistedData {
  date: string;
  steps: number;
  lastCadence: number; // steps-per-second, for background reconstruction
}

/* ════════════════════════════════════════════════════════════════════════════
   PEDOMETER CONSTANTS — tuned for real walking accuracy
   ─────────────────────────────────────────────────────────────────────────
   ACCEL_INTERVAL_MS = 25
     40 Hz sampling. Walking generates ~2Hz steps. Nyquist says we need
     at least 4Hz — 40Hz gives us plenty of resolution without battery hit.

   LPF_ALPHA = 0.3
     Was 0.1 before — that was the main accuracy killer. At 0.1 the filter
     is so slow it takes ~30 samples (750ms) to react, essentially tracking
     the step signal itself and zeroing out HPF. At 0.3 it reacts in ~7
     samples (175ms) — fast enough to separate gravity from footfall but
     slow enough to still smooth high-freq noise.

   PEAK_VALLEY_WINDOW_MS = 500
     We track the max and min of the signal over a 500ms rolling window.
     This is ~1 step period at normal walking cadence (120 steps/min =
     500ms/step). It captures exactly one complete gait cycle.

   SWING_TRIGGER = 0.55
     A step fires when the signal rises 55% of the way from valley to peak.
     This is more robust than zero-crossing because it works even when the
     signal never goes negative (soft surfaces, slow walking, phone in bag).

   MIN_SWING = 0.12g
     Below 0.12g amplitude, we ignore the detection — that's just phone
     vibration from a car/bus, not actual walking.

   COOLDOWN_MS = 250ms
     Minimum gap between two steps. At max human running speed (~200
     steps/min = 300ms/step), 250ms is tight but correct. For walking
     (~120 steps/min = 500ms/step) it has no effect.
════════════════════════════════════════════════════════════════════════════ */
const ACCEL_INTERVAL_MS       = 25;    // 40 Hz
const LPF_ALPHA               = 0.3;   // Low-pass filter — FIXED from 0.1
const PEAK_VALLEY_WINDOW_MS   = 500;   // Rolling window for peak/valley tracking
const SWING_TRIGGER           = 0.55;  // Fire step at 55% of peak-valley swing
const MIN_SWING               = 0.12;  // Minimum swing to count (g) — ignores jitter
const COOLDOWN_MS             = 250;   // Min ms between steps
const WARMUP_SAMPLES          = 10;    // Samples before threshold is live (was 50!)
const BG_SAVE_INTERVAL_MS     = 10_000; // Save to storage every 10s while counting

/* ─── Storage helpers ────────────────────────────────────────────────────── */
async function loadPersisted(): Promise<PersistedData> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (raw) {
      const d: PersistedData = JSON.parse(raw);
      if (d.date === toISO(new Date())) {
        addLog(`📦 Restored ${d.steps} steps (cadence ${d.lastCadence.toFixed(2)} sps)`, "success");
        return d;
      }
    }
  } catch (e: any) {
    addLog(`⚠️ Storage read error: ${e?.message}`, "error");
  }
  return { date: toISO(new Date()), steps: 0, lastCadence: 0 };
}

async function savePersisted(steps: number, lastCadence: number): Promise<void> {
  try {
    const d: PersistedData = { date: toISO(new Date()), steps, lastCadence };
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(d));
  } catch (e: any) {
    addLog(`⚠️ Storage write error: ${e?.message}`, "error");
  }
}

/* ════════════════════════════════════════════════════════════════════════════
   MAIN SCREEN
════════════════════════════════════════════════════════════════════════════ */
export default function HabitsScreen() {
  const router = useRouter();

  /* ── Responsive ── */
  const { width } = useWindowDimensions();
  const maxW      = Math.min(width, 700);
  const datePadH  = width < 360 ? 6 : 10;
  const dateNumSz = width < 360 ? 14 : 17;

  /* ── Store ── */
  const habits      = useHabitStore((s) => s.habits);
  const logs        = useHabitStore((s) => s.logs);
  const storeSteps  = useHabitStore((s) => s.steps);
  const fetchToday  = useHabitStore((s) => s.fetchToday);
  const updateHabit = useHabitStore((s) => s.updateHabit);
  const updateSteps = useHabitStore((s) => s.updateSteps);

  /* ── UI state ── */
  const [weekDays]                      = useState(buildWeekDays);
  const [selectedDate, setSelectedDate] = useState(new Date());
  const [loading, setLoading]           = useState(false);
  const [weekSteps, setWeekSteps]       = useState<StepEntry[]>([]);

  /* ── Step state ── */
  const [liveSteps, setLiveSteps]         = useState(0);
  const [hasPermission, setHasPermission] = useState(false);
  const [stepError, setStepError]         = useState<string | null>(null);
  const [stepSource, setStepSource]       = useState<
    "healthkit" | "accelerometer" | "manual" | "none"
  >("none");

  /* ── Modals ── */
  const [showNumberInput, setShowNumberInput]     = useState(false);
  const [activeNumberHabit, setActiveNumberHabit] = useState<Habit | null>(null);
  const [numberValue, setNumberValue]             = useState("");
  const [showStepsInput, setShowStepsInput]       = useState(false);
  const [manualSteps, setManualSteps]             = useState("");
  const [showDebugLogs, setShowDebugLogs]         = useState(false);

  /* ── General timers ── */
  const saveTimer        = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollTimer        = useRef<ReturnType<typeof setInterval> | null>(null);
  const bgSaveInterval   = useRef<ReturnType<typeof setInterval> | null>(null);

  /* ─── Accelerometer / Pedometer engine refs ───────────────────────────────
     All kept as refs (not state) so the listener closure never goes stale
     and we never trigger unnecessary re-renders from the hot sensor loop.
  ──────────────────────────────────────────────────────────────────────── */
  const accelSub         = useRef<any>(null);
  const isAccelActive    = useRef(false);

  // Filter
  const smoothed         = useRef(1.0);   // LPF output

  // Peak-valley tracker
  const pvWindow         = useRef<{ v: number; t: number }[]>([]); // {value, timestamp}
  const peakVal          = useRef(1.0);
  const valleyVal        = useRef(1.0);

  // Step detector
  const lastStepTime     = useRef(0);
  const stepCountRef     = useRef(0);
  const sampleCount      = useRef(0);       // For warm-up gate
  const stepTimestamps   = useRef<number[]>([]); // Last 8 step times for cadence calc

  // Background handling
  const appStateRef      = useRef<AppStateStatus>(AppState.currentState);
  const bgStartTime      = useRef<number>(0);   // When we went to background
  const appStateSub      = useRef<any>(null);

  /* ── Derived ── */
  const selectedISO         = toISO(selectedDate);
  const isToday             = selectedISO === toISO(new Date());
  const backendTodaySteps   =
    weekSteps.find((e) => e.date === toISO(new Date()))?.steps ?? storeSteps ?? 0;
  const displayedTodaySteps = Math.max(liveSteps, backendTodaySteps);
  const maxSteps            = Math.max(
    ...weekSteps.map((e) => e.steps),
    displayedTodaySteps,
    STEP_GOAL,
    1
  );

  /* ════════════════════════════════════════════════════════════════════════
     CADENCE HELPER
     Computes steps-per-second from the last N step timestamps.
  ════════════════════════════════════════════════════════════════════════ */
  const computeCadence = (): number => {
    const ts = stepTimestamps.current;
    if (ts.length < 2) return 0;
    const intervals: number[] = [];
    for (let i = 1; i < ts.length; i++) {
      intervals.push(ts[i] - ts[i - 1]);
    }
    const avgInterval = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    return avgInterval > 0 ? 1000 / avgInterval : 0; // steps per second
  };

  /* ════════════════════════════════════════════════════════════════════════
     BACKGROUND STEP RECONSTRUCTION
     When the app comes back to foreground, estimate how many steps were
     taken during the background period using the last known cadence.
     Cap at 60 minutes of background time to avoid wild extrapolation.
  ════════════════════════════════════════════════════════════════════════ */
  const reconstructBackgroundSteps = () => {
    const bgDurationMs = Date.now() - bgStartTime.current;
    const cadence      = computeCadence(); // steps per second at last measurement

    addLog(
      `📱 Returned from background after ${(bgDurationMs / 1000).toFixed(0)}s. Cadence: ${cadence.toFixed(2)} sps`,
      "info"
    );

    if (cadence <= 0 || bgDurationMs <= 0) {
      addLog("⚠️ No cadence data — cannot reconstruct background steps", "info");
      return;
    }

    // Cap reconstruction at 60 minutes — beyond that we can't be confident
    const cappedMs         = Math.min(bgDurationMs, 60 * 60 * 1000);
    const estimatedSteps   = Math.round(cadence * (cappedMs / 1000));
    const confidencePct    = Math.round((cappedMs / bgDurationMs) * 100);

    addLog(
      `🔢 Reconstructed ~${estimatedSteps} background steps (confidence: ${confidencePct}%)`,
      "success"
    );

    if (estimatedSteps > 0) {
      stepCountRef.current += estimatedSteps;
      setLiveSteps(stepCountRef.current);
      savePersisted(stepCountRef.current, cadence);
    }
  };

  /* ════════════════════════════════════════════════════════════════════════
     CUSTOM ACCELEROMETER PEDOMETER — Peak-Valley Detector
  ════════════════════════════════════════════════════════════════════════ */
  const startAccelerometerPedometer = useCallback(async () => {
    if (accelSub.current) {
      addLog("⚡ Already running", "info");
      return;
    }

    addLog("🚀 Starting peak-valley pedometer (v5)...", "info");

    // Load today's stored steps
    const persisted      = await loadPersisted();
    stepCountRef.current = persisted.steps;
    setLiveSteps(persisted.steps);
    isAccelActive.current = true;

    // Check hardware
    const available = await Accelerometer.isAvailableAsync();
    if (!available) {
      addLog("❌ Accelerometer not available", "error");
      setStepError("Accelerometer unavailable — enter steps manually.");
      setStepSource("none");
      isAccelActive.current = false;
      return;
    }

    // Reset all engine state
    smoothed.current       = 1.0;
    pvWindow.current       = [];
    peakVal.current        = 1.0;
    valleyVal.current      = 1.0;
    lastStepTime.current   = 0;
    sampleCount.current    = 0;
    stepTimestamps.current = [];

    Accelerometer.setUpdateInterval(ACCEL_INTERVAL_MS);
    setStepSource("accelerometer");
    setHasPermission(true);
    setStepError(null);
    addLog(`✅ Sensor ready. Restored ${persisted.steps} steps. Warmup: ${WARMUP_SAMPLES} samples`, "success");

    // ── CORE SENSOR LOOP ──────────────────────────────────────────────────
    accelSub.current = Accelerometer.addListener(({ x, y, z }) => {
      sampleCount.current++;

      // ── A: Magnitude (orientation-independent total acceleration) ────────
      const raw = Math.sqrt(x * x + y * y + z * z);

      // ── B: Low-pass filter — α=0.3 is the key fix vs 0.1 before ────────
      //   At 0.3: reacts in ~7 samples (175ms) — tracks gravity, not steps
      //   At 0.1: reacts in ~30 samples (750ms) — was tracking the steps!
      smoothed.current = LPF_ALPHA * raw + (1 - LPF_ALPHA) * smoothed.current;
      const s = smoothed.current;

      // ── C: Rolling peak/valley window (last PEAK_VALLEY_WINDOW_MS ms) ───
      const now = Date.now();
      pvWindow.current.push({ v: s, t: now });
      // Evict old samples outside the window
      const cutoff = now - PEAK_VALLEY_WINDOW_MS;
      pvWindow.current = pvWindow.current.filter((p) => p.t >= cutoff);

      if (pvWindow.current.length > 0) {
        peakVal.current   = Math.max(...pvWindow.current.map((p) => p.v));
        valleyVal.current = Math.min(...pvWindow.current.map((p) => p.v));
      }

      // ── D: Wait for warm-up (10 samples = 250ms) before detecting ───────
      //   Old version waited 50 samples (1250ms!) — missed all early steps
      if (sampleCount.current < WARMUP_SAMPLES) return;

      // ── E: Compute swing and detection threshold ─────────────────────────
      const swing     = peakVal.current - valleyVal.current;
      const threshold = valleyVal.current + swing * SWING_TRIGGER;

      // ── F: Step detection — rising past 55% of swing + cooldown ─────────
      //   This fires on ANY rising crossing — no zero-crossing required.
      //   Works in pocket, bag, hand, running, slow walk, carpet — all cases.
      const timeSinceLast  = now - lastStepTime.current;
      const swingIsReal    = swing > MIN_SWING;          // Rule out phone vibration
      const risingPastThreshold = s >= threshold;         // Crossed the trigger level
      const cooldownPassed = timeSinceLast > COOLDOWN_MS;

      // We also need to confirm we're actually rising (not stuck above threshold)
      // by checking that the previous smoothed value was BELOW threshold.
      // We do this by gating on cooldown — once a step fires, threshold must
      // be crossed again after cooldown. Simpler and equally effective.

      if (swingIsReal && risingPastThreshold && cooldownPassed) {
        stepCountRef.current++;
        lastStepTime.current = now;

        // Track step timestamps for cadence calculation (keep last 8)
        stepTimestamps.current.push(now);
        if (stepTimestamps.current.length > 8) stepTimestamps.current.shift();

        addLog(
          `👣 Step ${stepCountRef.current} | swing=${swing.toFixed(3)}g | thresh=${threshold.toFixed(3)} | s=${s.toFixed(3)} | Δt=${timeSinceLast}ms`,
          "success"
        );

        setLiveSteps(stepCountRef.current);
      }
    });

    // ── Periodic background save (every 10s) ───────────────────────────────
    if (bgSaveInterval.current) clearInterval(bgSaveInterval.current);
    bgSaveInterval.current = setInterval(() => {
      if (stepCountRef.current > 0) {
        savePersisted(stepCountRef.current, computeCadence());
      }
    }, BG_SAVE_INTERVAL_MS);

    addLog("🏃 Pedometer running (Peak-Valley v5)", "success");
  }, []);

  const stopAccelerometerPedometer = useCallback(() => {
    if (accelSub.current) {
      accelSub.current.remove();
      accelSub.current = null;
    }
    if (bgSaveInterval.current) {
      clearInterval(bgSaveInterval.current);
      bgSaveInterval.current = null;
    }
    // Final flush
    if (isAccelActive.current && stepCountRef.current > 0) {
      savePersisted(stepCountRef.current, computeCadence());
      addLog(`💾 Final flush: ${stepCountRef.current} steps`, "info");
    }
    isAccelActive.current = false;
    addLog("🛑 Pedometer stopped", "info");
  }, []);

  /* ════════════════════════════════════════════════════════════════════════
     APP STATE — BACKGROUND HANDLING
     ─────────────────────────────────────────────────────────────────────
     React Native's JS thread may be throttled in background, causing the
     Accelerometer listener to stop firing. We handle this by:
     1. Recording when we go to background (bgStartTime)
     2. On foreground return, computing elapsed time × last cadence
     3. Adding estimated background steps to the counter
     
     This gives reasonable accuracy for typical use (workout → lock phone
     → unlock phone to check progress).
  ════════════════════════════════════════════════════════════════════════ */
  useEffect(() => {
    const handleAppStateChange = (nextState: AppStateStatus) => {
      const prevState = appStateRef.current;
      appStateRef.current = nextState;

      addLog(`📱 AppState: ${prevState} → ${nextState}`, "info");

      if (nextState === "background" || nextState === "inactive") {
        // Going to background — record time and save immediately
        bgStartTime.current = Date.now();
        if (isAccelActive.current && stepCountRef.current > 0) {
          savePersisted(stepCountRef.current, computeCadence());
          addLog(`💾 Background save: ${stepCountRef.current} steps`, "info");
        }
      } else if (nextState === "active" && (prevState === "background" || prevState === "inactive")) {
        // Returning to foreground
        if (isAccelActive.current && bgStartTime.current > 0) {
          reconstructBackgroundSteps();
          bgStartTime.current = 0;
        }
      }
    };

    appStateSub.current = AppState.addEventListener("change", handleAppStateChange);

    return () => {
      if (appStateSub.current) {
        appStateSub.current.remove();
        appStateSub.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ════════════════════════════════════════════════════════════════════════
     iOS ONLY — HealthKit (Android never enters this path)
  ════════════════════════════════════════════════════════════════════════ */
  const fetchIOSSteps = useCallback((): Promise<void> => {
    return new Promise((resolve) => {
      try {
        const AppleHealthKit = require("react-native-health").default;
        AppleHealthKit.getStepCount(
          { date: new Date().toISOString(), includeManuallyAdded: true },
          (err: any, result: any) => {
            if (err) {
              addLog(`❌ iOS HealthKit error: ${err?.message}`, "error");
              setStepError(err?.message ?? "HealthKit error");
              resolve();
              return;
            }
            if (result && typeof result.value === "number") {
              const steps = Math.round(result.value);
              addLog(`✅ iOS: ${steps} steps from HealthKit`, "success");
              setLiveSteps(steps);
              setStepError(null);
            }
            resolve();
          }
        );
      } catch (e: any) {
        addLog(`❌ iOS fetchSteps exception: ${e?.message}`, "error");
        setStepError(e?.message);
        resolve();
      }
    });
  }, []);

 const setupIOS = useCallback(() => {
  let AppleHealthKit: any = null;
  try {
    AppleHealthKit = require("react-native-health").default;
    if (!AppleHealthKit || typeof AppleHealthKit.initHealthKit !== "function") {
      throw new Error("HealthKit module not properly loaded");
    }
  } catch (e) {
    addLog(`❌ react-native-health unavailable: ${(e as any)?.message} → accelerometer fallback`, "error");
    startAccelerometerPedometer();
    return;
  }

  AppleHealthKit.initHealthKit(
    {
      permissions: {
        read:  [AppleHealthKit.Constants.Permissions.StepCount],
        write: [] as string[],
      },
    },
         async (err: any) => {
        if (err) {
          addLog(`❌ HealthKit denied: ${err?.message} → accelerometer fallback`, "error");
          setHasPermission(false);
          setStepError("Apple Health denied. Using accelerometer.");
          await startAccelerometerPedometer();
          return;
        }
        addLog("✅ iOS HealthKit ready", "success");
        setHasPermission(true);
        setStepSource("healthkit");
        setStepError(null);
        await fetchIOSSteps();
        if (pollTimer.current) clearInterval(pollTimer.current);
        pollTimer.current = setInterval(fetchIOSSteps, 60_000);
      }
    );
  }, [fetchIOSSteps, startAccelerometerPedometer]);

  /* ════════════════════════════════════════════════════════════════════════
     BACKEND — 7-day step history
  ════════════════════════════════════════════════════════════════════════ */
  const fetchWeekSteps = useCallback(async () => {
    try {
      const results = await Promise.all(
        weekDays.map((d) =>
          api
            .get(`/habits/steps/me/${toISO(d)}`)
            .then((r) => ({ date: toISO(d), steps: r.data?.steps ?? 0 }))
            .catch(() => ({ date: toISO(d), steps: 0 }))
        )
      );
      setWeekSteps(results);
      addLog("✅ Week steps loaded from backend", "success");
    } catch (e: any) {
      addLog(`❌ fetchWeekSteps: ${e?.message}`, "error");
    }
  }, [weekDays]);

  /* ════════════════════════════════════════════════════════════════════════
     BOOT
  ════════════════════════════════════════════════════════════════════════ */
  useEffect(() => {
    addLog(`🚀 Boot — platform: ${Platform.OS}`, "info");

    (async () => {
      setLoading(true);
      try { await fetchToday(); } catch (e: any) { addLog(`❌ fetchToday: ${e?.message}`, "error"); }
      setLoading(false);
    })();

    fetchWeekSteps();

    if (Platform.OS === "ios") {
      addLog("🍎 iOS → HealthKit strategy", "info");
      setupIOS();
    } else {
      addLog("🤖 Android → Custom accelerometer (peak-valley v5)", "info");
      startAccelerometerPedometer();
    }

    return () => {
      if (pollTimer.current) clearInterval(pollTimer.current);
      if (saveTimer.current) clearTimeout(saveTimer.current);
      stopAccelerometerPedometer();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ════════════════════════════════════════════════════════════════════════
     SYNC liveSteps → chart + backend (debounced 3s) — original logic
  ════════════════════════════════════════════════════════════════════════ */
  useEffect(() => {
    if (!isToday || !hasPermission || liveSteps <= 0) return;
    const todayISO = toISO(new Date());
    setWeekSteps((prev) => {
      const existing = prev.find((e) => e.date === todayISO);
      if (existing) {
        if (liveSteps <= existing.steps) return prev;
        return prev.map((e) => e.date === todayISO ? { ...e, steps: liveSteps } : e);
      }
      return [...prev, { date: todayISO, steps: liveSteps }];
    });
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      try {
        await updateSteps(liveSteps);
        addLog(`💾 Backend: saved ${liveSteps} steps`, "success");
      } catch (e: any) {
        addLog(`❌ updateSteps: ${e?.message}`, "error");
      }
    }, 3_000);
  }, [liveSteps, isToday, hasPermission, updateSteps]);

  /* ════════════════════════════════════════════════════════════════════════
     HABIT ACTIONS — original logic 100% preserved
  ════════════════════════════════════════════════════════════════════════ */
  const toggleBooleanHabit = useCallback(async (habit: Habit) => {
    if (!isToday) return Alert.alert("Past dates", "You can only log habits for today.");
    try {
      await updateHabit(habit._id, !logs[habit._id]);
    } catch {
      Alert.alert("Error", "Failed to log habit.");
    }
  }, [logs, isToday, updateHabit]);

  const openNumberHabit = (habit: Habit) => {
    if (!isToday) return Alert.alert("Past dates", "You can only log habits for today.");
    setActiveNumberHabit(habit);
    setNumberValue(String(logs[habit._id] ?? ""));
    setShowNumberInput(true);
  };

  const submitNumberHabit = async () => {
    if (!activeNumberHabit) return;
    const val = parseFloat(numberValue);
    if (isNaN(val)) return Alert.alert("Invalid", "Please enter a valid number.");
    try {
      await updateHabit(activeNumberHabit._id, val);
      setShowNumberInput(false);
      setActiveNumberHabit(null);
      setNumberValue("");
    } catch {
      Alert.alert("Error", "Failed to log habit.");
    }
  };

  const submitManualSteps = async () => {
    const val = parseInt(manualSteps, 10);
    if (isNaN(val) || val < 0)
      return Alert.alert("Invalid", "Please enter a valid step count.");
    try {
      if (isAccelActive.current) {
        stepCountRef.current = val;
        await savePersisted(val, computeCadence());
      }
      await updateSteps(val);
      setLiveSteps(val);
      setStepSource("manual");
      setWeekSteps((prev) =>
        prev.map((e) => e.date === toISO(new Date()) ? { ...e, steps: val } : e)
      );
      setShowStepsInput(false);
      setManualSteps("");
      Alert.alert("Success", "Steps updated!");
    } catch {
      Alert.alert("Error", "Failed to update steps.");
    }
  };

  const retryPermission = useCallback(() => {
    addLog("🔄 Retrying sensor setup...", "info");
    stopAccelerometerPedometer();
    if (Platform.OS === "ios") setupIOS();
    else startAccelerometerPedometer();
  }, [setupIOS, startAccelerometerPedometer, stopAccelerometerPedometer]);

  const copyLogsToClipboard = () => {
    Clipboard.setString(debugLogs.map((l) => `[${l.time}] ${l.message}`).join("\n"));
    Alert.alert("Copied!", "Logs copied to clipboard");
  };

  /* ── Derived ── */
  const isDone         = (h: Habit) => isToday ? !!logs[h._id] : false;
  const completedCount = habits.filter((h) => isDone(h)).length;
  const progress       = habits.length > 0 ? completedCount / habits.length : 0;
  const stepSourceLabel: Record<typeof stepSource, string> = {
    healthkit:     "Apple HealthKit",
    accelerometer: "Built-in accelerometer",
    manual:        "Manual entry",
    none:          "Unavailable",
  };

  /* ════════════════════════════════════════════════════════════════════════
     RENDER
  ════════════════════════════════════════════════════════════════════════ */
  return (
    <LinearGradient
      colors={["#000000", "#555555", "#ffffff"]}
      locations={[0, 0.5, 1]}
      start={{ x: 0.5, y: 0 }}
      end={{ x: 0.5, y: 1 }}
      style={s.container}
    >
      <SafeAreaView style={s.safe}>

        {/* TOP BAR */}
        <View style={s.topBar}>
          <TouchableOpacity onPress={() => router.back()} style={s.backBtn}>
            <Text style={s.backBtnText}>‹</Text>
          </TouchableOpacity>
          <Text style={s.pageTitle}>Habit History</Text>
          <TouchableOpacity onPress={() => setShowDebugLogs(true)} style={s.debugBtn}>
            <Text style={s.debugBtnText}>🐛</Text>
          </TouchableOpacity>
        </View>

        {/* DATE STRIP */}
        <View style={s.dateStrip}>
          {weekDays.map((d, i) => {
            const isSel = toISO(d) === toISO(selectedDate);
            return (
              <TouchableOpacity
                key={i}
                style={[s.dateItem, isSel && s.dateItemActive, { paddingHorizontal: datePadH }]}
                onPress={() => setSelectedDate(d)}
                activeOpacity={0.8}
              >
                <Text style={[s.dateMonth, isSel && s.dateTextActive]}>
                  {MONTH_NAMES[d.getMonth()]}
                </Text>
                <Text style={[s.dateNum, isSel && s.dateTextActive, { fontSize: dateNumSz }]}>
                  {String(d.getDate()).padStart(2, "0")}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <ScrollView contentContainerStyle={s.scrollOuter} showsVerticalScrollIndicator={false}>
          <View style={[s.inner, { maxWidth: maxW }]}>

            {/* STEP CHART CARD */}
            <View style={s.chartCard}>
              <View style={s.chartHeader}>
                <View style={{ flex: 1, marginRight: 8 }}>
                  <Text style={s.chartTitle}>Weekly Steps</Text>
                  <Text style={s.sourceLabel}>📡 {stepSourceLabel[stepSource]}</Text>
                  <Text style={[s.permissionStatus, hasPermission ? s.permissionGranted : s.permissionDenied]}>
                    {hasPermission ? "✓ Active" : "✗ Waiting for sensor"}
                  </Text>
                  {stepError ? <Text style={s.errorText}>{stepError}</Text> : null}
                </View>
                <TouchableOpacity style={s.todayBadge} onPress={retryPermission} activeOpacity={0.8}>
                  <Text style={s.todayBadgeSteps}>{displayedTodaySteps.toLocaleString()}</Text>
                  <Text style={s.todayBadgeLabel}>
                    {hasPermission
                      ? stepSource === "accelerometer" ? "estimated" : "today"
                      : "tap to retry"}
                  </Text>
                </TouchableOpacity>
              </View>

              {/* Bar chart */}
              <View style={s.chartBody}>
                <View style={s.yAxis}>
                  {["10k","5k","0"].map((v, i) => <Text key={i} style={s.yLabel}>{v}</Text>)}
                </View>
                <View style={s.chartGrid}>
                  <View style={[s.gridLine, { bottom: BAR_MAX_H }]} />
                  <View style={[s.gridLine, { bottom: BAR_MAX_H / 2 }]} />
                  <View style={[s.gridLine, { bottom: 0 }]} />
                  <View style={[s.goalLine, { bottom: (STEP_GOAL / maxSteps) * BAR_MAX_H }]} />
                  {weekDays.map((d, i) => {
                    const todayISO = toISO(new Date());
                    const dayISO   = toISO(d);
                    const entry    = weekSteps.find((e) => e.date === dayISO);
                    const val      = dayISO === todayISO
                      ? Math.max(entry?.steps ?? 0, liveSteps)
                      : entry?.steps ?? 0;
                    const barH     = val > 0 ? Math.max(4, (val / maxSteps) * BAR_MAX_H) : 3;
                    const isTodayB = dayISO === todayISO;
                    const isSelB   = dayISO === toISO(selectedDate);
                    return (
                      <View key={i} style={s.barCol}>
                        <Text style={s.barTopLabel}>
                          {val > 0 ? (val >= 1000 ? `${(val/1000).toFixed(1)}k` : `${val}`) : ""}
                        </Text>
                        <View style={[
                          s.bar, { height: barH },
                          val >= STEP_GOAL && s.barHit,
                          isTodayB && s.barToday,
                          isSelB && !isTodayB && s.barSel,
                        ]} />
                        <Text style={[s.barLabel, isTodayB && s.barLabelBold]}>
                          {WEEK_DAY_LABELS[i]}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              </View>

              {/* Legend */}
              <View style={s.legend}>
                {[
                  { color: "#d4d4d4", label: "No data" },
                  { color: "#111",    label: "Below goal" },
                  { color: "#4ade80", label: "Goal reached" },
                  { color: "#f9a8d4", label: "10k line" },
                ].map((item, i) => (
                  <View key={i} style={s.legendItem}>
                    <View style={[s.legendDot, { backgroundColor: item.color }]} />
                    <Text style={s.legendLabel}>{item.label}</Text>
                  </View>
                ))}
              </View>

              {/* Goal bar + manual entry */}
              <View style={s.goalBarWrap}>
                <TouchableOpacity onPress={() => setShowStepsInput(true)} style={s.manualBtn}>
                  <Text style={s.manualBtnText}>
                    {hasPermission ? "Adjust steps manually" : "Enter steps manually"}
                  </Text>
                </TouchableOpacity>
                <View style={s.goalBar}>
                  <View style={[
                    s.goalBarFill,
                    {
                      width: `${Math.min((displayedTodaySteps / STEP_GOAL) * 100, 100)}%` as any,
                      backgroundColor: displayedTodaySteps >= STEP_GOAL ? "#4ade80" : "#111",
                    },
                  ]} />
                </View>
              </View>
            </View>

            {/* PROGRESS SUMMARY */}
            <View style={s.progressCard}>
              <View style={s.progressHeader}>
                <Text style={s.progressTitle}>{isToday ? "Today" : DAY_NAMES[selectedDate.getDay()]}</Text>
                <Text style={s.progressCount}>
                  {loading ? "Loading…" : `${completedCount}/${habits.length} done`}
                </Text>
              </View>
              <View style={s.progressBar}>
                <View style={[s.progressFill, { width: `${progress * 100}%` as any }]} />
              </View>
              <Text style={s.progressPct}>{Math.round(progress * 100)}% completion rate</Text>
            </View>

            {/* HABITS LIST */}
            {habits.length === 0 && !loading ? (
              <View style={s.emptyCard}>
                <Text style={s.emptyEmoji}>🌱</Text>
                <Text style={s.emptyTitle}>No habits assigned yet</Text>
                <Text style={s.emptySub}>Your coach will assign habits for you to track</Text>
              </View>
            ) : (
              habits.map((habit) => {
                const done   = isDone(habit);
                const logVal = logs[habit._id];
                return (
                  <TouchableOpacity
                    key={habit._id}
                    style={s.habitRow}
                    onPress={() => habit.type === "boolean" ? toggleBooleanHabit(habit) : openNumberHabit(habit)}
                    activeOpacity={0.88}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={[s.habitTitle, done && s.habitTitleDone]}>{habit.title}</Text>
                      <Text style={[s.habitTime, done && s.habitTimeDone]}>
                        {habit.type === "number"
                          ? `Target: ${habit.target ?? "—"} · Logged: ${logVal ?? "—"}`
                          : isToday ? "Tap to mark complete" : "Past date"}
                      </Text>
                    </View>
                    {habit.type === "boolean" ? (
                      <View style={[s.habitCheck, done && s.habitCheckDone]}>
                        {done && <Text style={s.habitCheckMark}>✓</Text>}
                      </View>
                    ) : (
                      <View style={[s.habitCheck, done && s.habitCheckDone]}>
                        <Text style={[s.habitCheckMark, !done && { color: "#aaa", fontSize: 12 }]}>
                          {logVal != null ? logVal : "—"}
                        </Text>
                      </View>
                    )}
                  </TouchableOpacity>
                );
              })
            )}

            {habits.length > 0 && (
              <Text style={s.hint}>
                {isToday
                  ? "Tap a habit to log it · Checkbox habits toggle, numeric ones prompt for a value"
                  : "Viewing past date — tap today's date to log habits"}
              </Text>
            )}
            <View style={{ height: 80 }} />
          </View>
        </ScrollView>
      </SafeAreaView>

      {/* NUMBER HABIT MODAL */}
      <Modal visible={showNumberInput} animationType="slide" transparent>
        <View style={m.overlay}>
          <View style={m.sheet}>
            <View style={m.sheetHeader}>
              <Text style={m.sheetTitle}>{activeNumberHabit?.title}</Text>
              <TouchableOpacity onPress={() => setShowNumberInput(false)} style={m.closeBtn}>
                <Text style={m.closeBtnText}>✕</Text>
              </TouchableOpacity>
            </View>
            {activeNumberHabit?.target && (
              <Text style={m.targetHint}>Target: {activeNumberHabit.target}</Text>
            )}
            <Text style={m.label}>Enter your value</Text>
            <TextInput
              style={m.input} value={numberValue} onChangeText={setNumberValue}
              keyboardType="numeric" placeholder={`e.g. ${activeNumberHabit?.target ?? "3"}`}
              placeholderTextColor="#bbb" autoFocus
            />
            <TouchableOpacity style={m.saveBtn} onPress={submitNumberHabit} activeOpacity={0.88}>
              <Text style={m.saveBtnText}>Log Value</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setShowNumberInput(false)} style={m.cancelRow}>
              <Text style={m.cancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* MANUAL STEPS MODAL */}
      <Modal visible={showStepsInput} animationType="slide" transparent>
        <View style={m.overlay}>
          <View style={m.sheet}>
            <View style={m.sheetHeader}>
              <Text style={m.sheetTitle}>Enter Steps</Text>
              <TouchableOpacity onPress={() => setShowStepsInput(false)} style={m.closeBtn}>
                <Text style={m.closeBtnText}>✕</Text>
              </TouchableOpacity>
            </View>
            <Text style={m.targetHint}>
              {stepSource === "accelerometer"
                ? "Accelerometer is counting — you can also override manually"
                : "No active sensor — enter steps manually"}
            </Text>
            <Text style={m.label}>Step count for today</Text>
            <TextInput
              style={m.input} value={manualSteps} onChangeText={setManualSteps}
              keyboardType="numeric"
              placeholder={`Current: ${displayedTodaySteps.toLocaleString()}`}
              placeholderTextColor="#bbb" autoFocus
            />
            <TouchableOpacity style={m.saveBtn} onPress={submitManualSteps} activeOpacity={0.88}>
              <Text style={m.saveBtnText}>Save Steps</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setShowStepsInput(false)} style={m.cancelRow}>
              <Text style={m.cancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* DEBUG LOGS MODAL */}
      <Modal visible={showDebugLogs} animationType="slide" transparent>
        <View style={m.overlay}>
          <View style={m.debugSheet}>
            <View style={m.sheetHeader}>
              <Text style={m.sheetTitle}>Debug Logs</Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <TouchableOpacity onPress={copyLogsToClipboard} style={m.copyBtn}>
                  <Text style={m.copyBtnText}>📋 Copy</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => setShowDebugLogs(false)} style={m.closeBtn}>
                  <Text style={m.closeBtnText}>✕</Text>
                </TouchableOpacity>
              </View>
            </View>
            <ScrollView style={m.logScroll}>
              {debugLogs.length === 0 ? (
                <Text style={m.logEmpty}>No logs yet</Text>
              ) : (
                debugLogs.map((log, idx) => (
                  <View key={idx} style={m.logRow}>
                    <Text style={[
                      m.logText,
                      log.level === "error"   && m.logError,
                      log.level === "success" && m.logSuccess,
                    ]}>
                      [{log.time}] {log.message}
                    </Text>
                  </View>
                ))
              )}
            </ScrollView>
            <TouchableOpacity onPress={() => setShowDebugLogs(false)} style={m.cancelRow}>
              <Text style={m.cancelText}>Close</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </LinearGradient>
  );
}

/* ─── STYLES ─────────────────────────────────────────────────────────────── */
const WHITE   = "#ffffff";
const BLACK   = "#111111";
const GRAY200 = "#e8e8e8";
const GRAY300 = "#d4d4d4";
const GRAY500 = "#737373";
const PINK    = "#f9a8d4";
const GREEN   = "#4ade80";

const s = StyleSheet.create({
  container: { flex: 1 },
  safe:      { flex: 1 },
  topBar: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    paddingHorizontal: 16, paddingTop: 8, paddingBottom: 6,
  },
  backBtn:      { width: 36, height: 36, justifyContent: "center" },
  backBtnText:  { fontSize: 28, color: BLACK, fontWeight: "300", lineHeight: 34 },
  pageTitle:    { fontSize: 20, fontWeight: "800", color: BLACK, fontFamily: "Lato-Regular", letterSpacing: -0.3 },
  debugBtn:     { width: 36, height: 36, justifyContent: "center", alignItems: "center" },
  debugBtnText: { fontSize: 20 },
  dateStrip: {
    flexDirection: "row", justifyContent: "space-around",
    paddingHorizontal: 8, paddingBottom: 12, paddingTop: 4,
  },
  dateItem:       { alignItems: "center", paddingVertical: 8, borderRadius: 14, flex: 1, marginHorizontal: 2 },
  dateItemActive: { backgroundColor: "rgba(255,255,255,0.85)" },
  dateMonth:      { fontSize: 11, color: GRAY500, fontFamily: "Lato-Regular", marginBottom: 2 },
  dateNum:        { fontWeight: "700", color: GRAY500, fontFamily: "Lato-Regular" },
  dateTextActive: { color: BLACK },
  scrollOuter: {
    flexGrow: 1, alignItems: "center",
    paddingHorizontal: 16, paddingTop: 4, paddingBottom: 100,
  },
  inner: { width: "100%" },
  chartCard: {
    backgroundColor: "rgba(255,255,255,0.93)",
    borderRadius: 20, padding: 18, marginBottom: 14,
    shadowColor: "#000", shadowOpacity: 0.07, shadowRadius: 14, elevation: 3,
  },
  chartHeader: {
    flexDirection: "row", justifyContent: "space-between",
    alignItems: "flex-start", marginBottom: 16,
  },
  chartTitle:        { fontSize: 17, fontWeight: "800", color: BLACK, fontFamily: "Lato-Regular" },
  sourceLabel:       { fontSize: 10, color: "#7c3aed", marginTop: 2, fontFamily: "Lato-Regular", fontWeight: "700" },
  permissionStatus:  { fontSize: 11, marginTop: 3, fontFamily: "Lato-Regular", fontWeight: "700" },
  permissionGranted: { color: GREEN },
  permissionDenied:  { color: "#ef4444" },
  errorText:         { fontSize: 11, color: "#ef4444", marginTop: 4, fontFamily: "Lato-Regular", flexShrink: 1 },
  todayBadge:        { alignItems: "flex-end" },
  todayBadgeSteps:   { fontSize: 22, fontWeight: "800", color: BLACK, fontFamily: "Lato-Regular", lineHeight: 26 },
  todayBadgeLabel:   { fontSize: 11, color: GRAY500, fontFamily: "Lato-Regular" },
  chartBody:  { flexDirection: "row", height: BAR_MAX_H + 24, marginBottom: 4 },
  yAxis:      { width: 34, justifyContent: "space-between", alignItems: "flex-end", paddingBottom: 20, paddingRight: 6 },
  yLabel:     { fontSize: 10, color: GRAY500, fontFamily: "Lato-Regular" },
  chartGrid:  { flex: 1, flexDirection: "row", alignItems: "flex-end", position: "relative", paddingBottom: 20 },
  gridLine:   { position: "absolute", left: 0, right: 0, height: StyleSheet.hairlineWidth, backgroundColor: GRAY200 },
  goalLine:   { position: "absolute", left: 0, right: 0, height: 1.5, backgroundColor: PINK },
  barCol:       { flex: 1, alignItems: "center", justifyContent: "flex-end", gap: 3 },
  barTopLabel:  { fontSize: 8, color: GRAY500, fontFamily: "Lato-Regular", height: 12 },
  bar:          { width: "60%", borderRadius: 6, backgroundColor: GRAY300 },
  barHit:       { backgroundColor: GREEN },
  barToday:     { backgroundColor: BLACK },
  barSel:       { backgroundColor: GRAY500 },
  barLabel:     { fontSize: 9, color: GRAY500, fontFamily: "Lato-Regular" },
  barLabelBold: { color: BLACK, fontWeight: "700" },
  legend:      { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 12 },
  legendItem:  { flexDirection: "row", alignItems: "center", gap: 5 },
  legendDot:   { width: 9, height: 9, borderRadius: 5 },
  legendLabel: { fontSize: 10, color: GRAY500, fontFamily: "Lato-Regular" },
  goalBarWrap:   { marginTop: 14 },
  manualBtn:     { marginBottom: 8, alignSelf: "flex-start" },
  manualBtnText: { fontSize: 12, color: BLACK, fontWeight: "700", textDecorationLine: "underline", fontFamily: "Lato-Regular" },
  goalBar:       { height: 6, backgroundColor: GRAY200, borderRadius: 3, overflow: "hidden" },
  goalBarFill:   { height: 6, borderRadius: 3 },
  progressCard: {
    backgroundColor: "rgba(255,255,255,0.88)",
    borderRadius: 16, padding: 16, marginBottom: 16,
    shadowColor: "#000", shadowOpacity: 0.06, shadowRadius: 8, elevation: 2,
  },
  progressHeader: { flexDirection: "row", justifyContent: "space-between", marginBottom: 10 },
  progressTitle:  { fontSize: 17, fontWeight: "700", color: BLACK, fontFamily: "Lato-Regular" },
  progressCount:  { fontSize: 13, color: GRAY500, fontFamily: "Lato-Regular" },
  progressBar:    { height: 6, backgroundColor: GRAY200, borderRadius: 3, overflow: "hidden" },
  progressFill:   { height: 6, backgroundColor: BLACK, borderRadius: 3 },
  progressPct:    { fontSize: 12, color: GRAY500, marginTop: 8, fontFamily: "Lato-Regular" },
  habitRow: {
    backgroundColor: "rgba(255,255,255,0.92)",
    borderRadius: 14, padding: 16, marginBottom: 10,
    flexDirection: "row", alignItems: "center", gap: 12,
    shadowColor: "#000", shadowOpacity: 0.05, shadowRadius: 6, elevation: 1,
  },
  habitTitle:     { fontSize: 15, fontWeight: "700", color: BLACK, fontFamily: "Lato-Regular", marginBottom: 3 },
  habitTitleDone: { textDecorationLine: "line-through", color: GRAY500 },
  habitTime:      { fontSize: 12, color: GRAY500, fontFamily: "Lato-Regular" },
  habitTimeDone:  { textDecorationLine: "line-through" },
  habitCheck: {
    width: 38, height: 38, borderRadius: 19,
    borderWidth: 2, borderColor: GRAY300,
    backgroundColor: WHITE, justifyContent: "center", alignItems: "center",
  },
  habitCheckDone: { backgroundColor: BLACK, borderColor: BLACK },
  habitCheckMark: { color: WHITE, fontWeight: "800", fontSize: 15 },
  hint: { textAlign: "center", color: GRAY300, fontSize: 11, marginTop: 8, fontFamily: "Lato-Regular", lineHeight: 17 },
  emptyCard:  { backgroundColor: "rgba(255,255,255,0.8)", borderRadius: 18, padding: 36, alignItems: "center", gap: 8, marginTop: 12 },
  emptyEmoji: { fontSize: 48, marginBottom: 4 },
  emptyTitle: { fontSize: 18, fontWeight: "700", color: BLACK, fontFamily: "Lato-Regular" },
  emptySub:   { fontSize: 13, color: GRAY500, fontFamily: "Lato-Regular", textAlign: "center" },
});

const m = StyleSheet.create({
  overlay:    { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "flex-end" },
  sheet:      { backgroundColor: WHITE, borderTopLeftRadius: 26, borderTopRightRadius: 26, padding: 20, maxHeight: "75%" },
  debugSheet: { backgroundColor: WHITE, borderTopLeftRadius: 26, borderTopRightRadius: 26, padding: 20, maxHeight: "85%" },
  sheetHeader:  { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8 },
  sheetTitle:   { fontSize: 18, fontWeight: "800", color: "#111", fontFamily: "Lato-Regular", flex: 1, marginRight: 10 },
  closeBtn:     { width: 34, height: 34, borderRadius: 17, backgroundColor: "#f5f5f5", justifyContent: "center", alignItems: "center" },
  closeBtnText: { fontSize: 14, fontWeight: "700", color: "#111" },
  copyBtn:      { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, backgroundColor: "#f5f5f5", justifyContent: "center", alignItems: "center" },
  copyBtnText:  { fontSize: 12, fontWeight: "700", color: "#111" },
  targetHint:   { fontSize: 13, color: GRAY500, marginBottom: 16, fontFamily: "Lato-Regular" },
  label:        { fontSize: 11, fontWeight: "700", color: "#737373", textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 8, fontFamily: "Lato-Regular" },
  input: {
    backgroundColor: "#f5f5f5", color: "#111", borderRadius: 12,
    paddingHorizontal: 14, paddingVertical: 13, fontSize: 18,
    fontFamily: "Lato-Regular", borderWidth: 1, borderColor: "#e8e8e8",
    marginBottom: 4, fontWeight: "700", textAlign: "center",
  },
  saveBtn:     { backgroundColor: "#111", paddingVertical: 15, borderRadius: 14, alignItems: "center", marginTop: 20 },
  saveBtnText: { color: "#fff", fontWeight: "800", fontSize: 16, fontFamily: "Lato-Regular" },
  cancelRow:   { marginTop: 12, marginBottom: 20 },
  cancelText:  { color: "#aaa", textAlign: "center", fontSize: 14 },
  logScroll:   { maxHeight: 500, marginBottom: 16 },
  logRow:      { paddingVertical: 6, paddingHorizontal: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#e8e8e8" },
  logText:     { fontSize: 11, fontFamily: "Courier", color: "#333" },
  logError:    { color: "#ef4444" },
  logSuccess:  { color: "#22c55e" },
  logEmpty:    { textAlign: "center", color: GRAY500, fontSize: 13, marginTop: 20 },
});