/**
 * PATH: app/video-call.tsx  (FIXED VERSION)
 *
 * ✅ REMOTE VIDEO FIX for Android:
 *  - Store BOTH remoteStreamURL AND remoteStream object
 *  - ontrack now properly sets the stream object → forces re-render
 *  - RTCView uses streamURL with key prop to force updates
 *  - Added stream validation before rendering
 */

import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Clipboard,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useChatStore } from "../../store/useMessagingStore";

useEffect(() => {
  if (Platform.OS === "android") {
    const { registerGlobals } = require("react-native-webrtc");
    registerGlobals();
  }
}, []);

/* ── Lazy-load native WebRTC (not available on web) ── */
let RTCView: any            = null;
let RTCPeerConnection: any  = null;
let RTCIceCandidate: any    = null;
let RTCSessionDescription: any = null;
let mediaDevices: any       = null;
let MediaStream: any        = null;

if (Platform.OS !== "web") {
  try {
    const webrtc = require("react-native-webrtc");
    RTCView              = webrtc.RTCView;
    RTCPeerConnection    = webrtc.RTCPeerConnection;
    RTCIceCandidate      = webrtc.RTCIceCandidate;
    RTCSessionDescription = webrtc.RTCSessionDescription;
    mediaDevices         = webrtc.mediaDevices;
    MediaStream          = webrtc.MediaStream;
  } catch (e) {
    console.error("react-native-webrtc not installed:", e);
  }
}

/* ─── ICE config ─────────────────────────────────────── */
const PC_CONFIG = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    {
      urls: "turn:openrelay.metered.ca:80",
      username: "openrelayproject",
      credential: "openrelayproject",
    },
    {
      urls: "turn:openrelay.metered.ca:443",
      username: "openrelayproject",
      credential: "openrelayproject",
    },
    {
      urls: "turn:openrelay.metered.ca:443?transport=tcp",
      username: "openrelayproject",
      credential: "openrelayproject",
    },
  ],
  iceCandidatePoolSize: 10,
};

/* ════════════════════════════════════════════════════════
   SCREEN
════════════════════════════════════════════════════════ */
export default function VideoCallScreen(props: any) {
  const router       = useRouter();
  const searchParams = useLocalSearchParams();

  const emitOffer      = useChatStore((s) => s.emitOffer);
  const emitAnswer     = useChatStore((s) => s.emitAnswer);
  const emitIce        = useChatStore((s) => s.emitIce);
  const emitCallEnd    = useChatStore((s) => s.emitCallEnd);
  const clearCallSignals = useChatStore((s) => s.clearCallSignals);

  const lastOffer    = useChatStore((s) => s.lastOffer);
  const lastAnswer   = useChatStore((s) => s.lastAnswer);
  const lastIce      = useChatStore((s) => s.lastIce);
  const incomingCall = useChatStore((s) => s.incomingCall);

  /* ── Param resolution ── */
  const [partnerId, setPartnerId]     = useState("");
  const [isCaller, setIsCaller]       = useState(false);
  const [partnerName, setPartnerName] = useState("");
  const [initialized, setInitialized] = useState(false);

  /* ── WebRTC refs ── */
  const pcRef           = useRef<any>(null);
  const localStreamRef  = useRef<any>(null);
  const remoteStreamRef = useRef<any>(null);  // ✅ NEW: Keep remote stream in ref for tracking
  const pendingIceRef   = useRef<any[]>([]);
  const startedRef      = useRef(false);
  const answeredRef     = useRef(false);
  const endedRef        = useRef(false);
  const mountedRef      = useRef(true);

  /* ── UI state ── */
  const [localStreamURL, setLocalStreamURL]   = useState("");
  const [remoteStreamURL, setRemoteStreamURL] = useState("");
  const [remoteStream, setRemoteStream]       = useState<any>(null);  // ✅ NEW: Store actual stream object
  const [facing, setFacing]                   = useState<"user"|"environment">("user");
  const [connected, setConnected]             = useState(false);
  const [ringing, setRinging]                 = useState(false);
  const [callError, setCallError]             = useState("");

  /* ── Debug log ── */
  const [logs, setLogs] = useState<string[]>([]);
  const log = useCallback((msg: string) => {
    const ts = new Date().toLocaleTimeString();
    const line = `[${ts}] ${msg}`;
    console.log(line);
    setLogs((prev) => [line, ...prev].slice(0, 40));
  }, []);

  const copyLogs = () => {
    Clipboard.setString(logs.join("\n"));
    Alert.alert("Copied", "All logs copied to clipboard.");
  };

  const isWeb = Platform.OS === "web";

  /* ════ Resolve params ════ */
  useEffect(() => {
    mountedRef.current = true;
    let pid   = searchParams?.partnerId as string;
    let isc   = searchParams?.isCaller  as string;
    let pname = searchParams?.partnerName as string;

    if (!pid && props?.params?.partnerId) {
      pid   = props.params.partnerId;
      isc   = props.params.isCaller;
      pname = props.params.partnerName;
    }
    if (!pid && incomingCall?.from) {
      pid   = incomingCall.from;
      isc   = "false";
      pname = pname || incomingCall.name || "Unknown";
    }
    if (!pid) {
      Alert.alert("Call Error", "No partner ID found.", [{ text: "OK", onPress: () => router.back() }]);
      return;
    }

    const callerBool = isc === true || isc === "true";
    log(`✅ Params resolved — partner: ${pid}, caller: ${callerBool}`);
    setPartnerId(pid);
    setIsCaller(callerBool);
    setPartnerName(pname || "Unknown");
    setInitialized(true);

    return () => { mountedRef.current = false; };
  }, []);

  /* ════ Get local stream ════ */
  const getLocalStream = useCallback(async () => {
    if (localStreamRef.current) return localStreamRef.current;

    log("📹 Requesting camera/mic...");
    try {
      if (isWeb) {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
          video: { facingMode: facing === "user" ? "user" : "environment" },
        });
        localStreamRef.current = stream;
        log("✅ Local stream (web) ready");
        return stream;
      } else {
        if (!mediaDevices) throw new Error("react-native-webrtc not loaded");
        const stream = await mediaDevices.getUserMedia({
          audio: true,
          video: { facingMode: facing, frameRate: 30 },
        });
        localStreamRef.current = stream;
        const url = stream.toURL();
        setLocalStreamURL(url);
        log(`✅ Local stream (native) ready — URL: ${url.slice(0, 30)}...`);
        return stream;
      }
    } catch (e: any) {
      log(`❌ getUserMedia failed: ${e.message}`);
      setCallError(`Camera/Mic error: ${e.message}`);
      Alert.alert("Permission Error", "Camera or microphone access denied.");
      throw e;
    }
  }, [isWeb, facing, log]);

  /* ════ Build peer connection ════
   *
   * KEY FIX: use addTrack / ontrack instead of addStream / onaddstream.
   * addStream was removed in react-native-webrtc v106+.
   *
   * ✅ ontrack now stores BOTH URL and stream object for Android compatibility
   */
  const buildPC = useCallback(async () => {
    if (pcRef.current) { log("♻️ Reusing PC"); return pcRef.current; }

    log("🔌 Creating RTCPeerConnection...");

    let pc: any;
    if (isWeb) {
      pc = new window.RTCPeerConnection(PC_CONFIG);
    } else {
      if (!RTCPeerConnection) throw new Error("RTCPeerConnection unavailable");
      pc = new RTCPeerConnection(PC_CONFIG);
    }

    /* ── ICE candidate handling ── */
    pc.onicecandidate = (e: any) => {
      if (e.candidate) {
        log(`🧊 ICE candidate: ${e.candidate.type}`);
        if (partnerId) emitIce(partnerId, e.candidate);
      }
    };

    pc.oniceconnectionstatechange = () => {
      log(`🔌 ICE state: ${pc.iceConnectionState}`);
      if (pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed") {
        setConnected(true);
        setRinging(false);
      } else if (pc.iceConnectionState === "failed") {
        setCallError("ICE connection failed — check network/TURN");
        log("❌ ICE FAILED");
      } else if (pc.iceConnectionState === "disconnected") {
        log("⚠️ ICE disconnected (may recover)");
      }
    };

    pc.onconnectionstatechange   = () => log(`🔌 Connection: ${pc.connectionState}`);
    pc.onsignalingstatechange    = () => log(`📡 Signaling: ${pc.signalingState}`);

    /* ── REMOTE STREAM — UNIFIED PLAN (v106+) ── */
    // ✅ FIX: Store BOTH the URL and the stream object
    // This ensures RTCView has the data it needs and forces proper re-renders
    if (isWeb) {
      pc.ontrack = (ev: any) => {
        log(`📺 ontrack (web): ${ev.track.kind}`);
        if (ev.streams?.[0]) {
          if (document.querySelector("#remote-video")) {
            (document.querySelector("#remote-video") as any).srcObject = ev.streams[0];
          }
        }
      };
    } else {
      // ✅ ANDROID FIX: Store stream object AND URL, validate before use
      pc.ontrack = (ev: any) => {
        log(`📺 ontrack (native): ${ev.track.kind}`);
        if (!ev.streams || ev.streams.length === 0) {
          log("⚠️ ontrack fired but no streams attached");
          return;
        }
        const remoteStream = ev.streams[0];
        
        // ✅ Store in ref for tracking
        remoteStreamRef.current = remoteStream;

        // ✅ Get URL and validate it
        const url = remoteStream.toURL ? remoteStream.toURL() : "";
        if (!url) {
          log("⚠️ Remote stream has no URL!");
          return;
        }

        log(`📺 Remote stream URL: ${url.slice(0, 30)}...`);
        log(`📺 Stream ID: ${remoteStream.id}`);
        log(`📺 Stream active: ${remoteStream.active}`);
        
        // ✅ Set BOTH state and stream object
        // This double-setting ensures React re-renders even if URL is same
        setRemoteStream(remoteStream);
        setRemoteStreamURL(url);

        // ✅ Force a key update to trigger RTCView re-mount (if needed)
        log("✅ Remote stream ready for display");
      };
    }

    /* ── ADD LOCAL TRACKS — UNIFIED PLAN (v106+) ── */
    // ✅ addTrack(track, stream) — not addStream(stream)
    const localStream = await getLocalStream();
    const tracks = localStream.getTracks
      ? localStream.getTracks()
      : [...(localStream.getAudioTracks?.() ?? []), ...(localStream.getVideoTracks?.() ?? [])];

    log(`➕ Adding ${tracks.length} local tracks via addTrack...`);
    tracks.forEach((track: any) => {
      pc.addTrack(track, localStream);
      log(`  ➕ Added track: ${track.kind}`);
    });

    pcRef.current = pc;

    /* Drain buffered ICE candidates */
    if (pendingIceRef.current.length > 0) {
      log(`🧊 Draining ${pendingIceRef.current.length} buffered ICE candidates`);
      for (const c of pendingIceRef.current) {
        if (pc.remoteDescription) {
          try {
            const IceCls = isWeb ? window.RTCIceCandidate : RTCIceCandidate;
            await pc.addIceCandidate(new IceCls(c));
          } catch (e: any) {
            log(`⚠️ ICE drain fail: ${e.message}`);
          }
        }
      }
      pendingIceRef.current = [];
    }

    log("✅ PC ready");
    return pc;
  }, [isWeb, partnerId, getLocalStream, emitIce, log]);

  /* ════ Initiate call (caller side) ════ */
  const startCall = useCallback(async () => {
    if (!partnerId || startedRef.current) return;
    startedRef.current = true;
    setRinging(true);
    log(`📞 Calling ${partnerId}...`);
    try {
      const pc = await buildPC();
      log("📝 Creating offer...");
      const offer = await pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: true,
      });
      log("📝 Setting local description...");
      await pc.setLocalDescription(offer);
      log("📤 Emitting offer");
      emitOffer(partnerId, offer);
    } catch (e: any) {
      log(`❌ startCall error: ${e.message}`);
      setRinging(false);
      Alert.alert("Call error", e.message || "Could not start call");
    }
  }, [partnerId, buildPC, emitOffer, log]);

  /* ════ Teardown ════ */
  const teardown = useCallback(async (notify = true) => {
    if (endedRef.current) return;
    endedRef.current = true;
    log("🔌 Tearing down...");
    try {
      if (notify && partnerId) emitCallEnd(partnerId);
      pcRef.current?.close();
      pcRef.current = null;
      localStreamRef.current?.getTracks?.().forEach((t: any) => t.stop());
      localStreamRef.current = null;
      remoteStreamRef.current = null;
      setLocalStreamURL("");
      setRemoteStreamURL("");
      setRemoteStream(null);
    } catch (e: any) {
      log(`⚠️ Teardown error: ${e.message}`);
    } finally {
      clearCallSignals();
      router.back();
    }
  }, [partnerId, emitCallEnd, clearCallSignals, router, log]);

  /* ════ Handle incoming offer (callee side) ════ */
  useEffect(() => {
    if (!lastOffer || answeredRef.current) return;
    if (lastOffer.from !== partnerId) return;
    answeredRef.current = true;
    log(`📥 Received offer from ${lastOffer.from}`);

    (async () => {
      try {
        const pc = await buildPC();
        const SDP = isWeb ? window.RTCSessionDescription : RTCSessionDescription;
        log("📝 setRemoteDescription (offer)...");
        await pc.setRemoteDescription(new SDP(lastOffer.offer));
        log("📝 createAnswer...");
        const answer = await pc.createAnswer();
        log("📝 setLocalDescription (answer)...");
        await pc.setLocalDescription(answer);
        log("📤 Emitting answer");
        emitAnswer(lastOffer.from, answer);
        setRinging(false);
      } catch (e: any) {
        log(`❌ Answer error: ${e.message}`);
        setCallError(e.message);
      }
    })();
  }, [lastOffer, partnerId]);

  /* ════ Handle answer (caller side) ════ */
  useEffect(() => {
    if (!lastAnswer || !partnerId) return;
    if (lastAnswer.from !== partnerId) return;
    log(`📥 Received answer from ${lastAnswer.from}`);

    (async () => {
      try {
        if (!pcRef.current) { log("⚠️ No PC when answer arrived"); return; }
        const SDP = isWeb ? window.RTCSessionDescription : RTCSessionDescription;
        log("📝 setRemoteDescription (answer)...");
        await pcRef.current.setRemoteDescription(new SDP(lastAnswer.answer));
        setRinging(false);
        log("✅ Answer processed");
      } catch (e: any) {
        log(`❌ Answer processing: ${e.message}`);
        setCallError(e.message);
      }
    })();
  }, [lastAnswer, partnerId]);

  /* ════ Handle ICE ════ */
  useEffect(() => {
    if (!lastIce || !partnerId) return;
    if (lastIce.from !== partnerId) return;

    (async () => {
      try {
        const IceCls = isWeb ? window.RTCIceCandidate : RTCIceCandidate;
        if (pcRef.current?.remoteDescription) {
          await pcRef.current.addIceCandidate(new IceCls(lastIce.candidate));
          log("✅ ICE added");
        } else {
          log("⏳ Buffering ICE (no remote description yet)");
          pendingIceRef.current.push(lastIce.candidate);
        }
      } catch (e: any) {
        log(`⚠️ ICE add failed: ${e.message}`);
      }
    })();
  }, [lastIce, partnerId]);

  /* ════ Auto-start as caller ════ */
  useEffect(() => {
    if (initialized && isCaller && partnerId && !startedRef.current) {
      log("🚀 Auto-starting call (caller)");
      setTimeout(startCall, 500);
    }
  }, [initialized, isCaller, partnerId]);

  /* ════ Cleanup on unmount ════ */
  useEffect(() => {
    return () => {
      log("🧹 Unmounting...");
      mountedRef.current = false;
      try {
        pcRef.current?.close();
        localStreamRef.current?.getTracks?.().forEach((t: any) => t.stop());
      } catch {}
    };
  }, []);

  /* ════ Camera flip ════
   * react-native-webrtc v106+: use _switchCamera() on the video track.
   */
  const flipCamera = async () => {
    log("🔄 Flipping camera...");
    try {
      if (isWeb) {
        const newFacing = facing === "user" ? "environment" : "user";
        setFacing(newFacing);
        localStreamRef.current?.getTracks?.().forEach((t: any) => t.stop());
        localStreamRef.current = null;
        const newStream = await mediaDevices.getUserMedia({
          audio: true,
          video: { facingMode: newFacing },
        });
        localStreamRef.current = newStream;
        if (pcRef.current) {
          const senders = pcRef.current.getSenders?.() ?? [];
          const vTrack  = newStream.getVideoTracks()[0];
          const sender  = senders.find((s: any) => s.track?.kind === "video");
          if (sender && vTrack) await sender.replaceTrack(vTrack);
        }
      } else {
        const local = localStreamRef.current;
        if (!local) { log("⚠️ No local stream"); return; }
        const videoTracks = local.getVideoTracks?.() ?? [];
        if (videoTracks.length === 0) { log("⚠️ No video tracks"); return; }
        const vt = videoTracks[0];
        if (typeof vt._switchCamera === "function") {
          vt._switchCamera();
          setFacing((p) => (p === "user" ? "environment" : "user"));
          log("✅ Camera flipped via _switchCamera()");
        } else {
          log("⚠️ _switchCamera missing — falling back to full restart");
          const newFacing = facing === "user" ? "environment" : "user";
          setFacing(newFacing);
          local.getTracks?.().forEach((t: any) => t.stop());
          localStreamRef.current = null;
          const newStream = await mediaDevices.getUserMedia({
            audio: true,
            video: { facingMode: newFacing },
          });
          localStreamRef.current = newStream;
          setLocalStreamURL(newStream.toURL());
          if (pcRef.current) {
            const senders = pcRef.current.getSenders?.() ?? [];
            const nvt = newStream.getVideoTracks()[0];
            const sender = senders.find((s: any) => s.track?.kind === "video");
            if (sender && nvt) await sender.replaceTrack(nvt);
          }
        }
      }
    } catch (e: any) {
      log(`❌ Flip failed: ${e.message}`);
      Alert.alert("Camera Error", `Failed to flip: ${e.message}`);
    }
  };

  /* ─────────────────────────── RENDER ──────────────────────── */
  if (!initialized) {
    return (
      <View style={st.container}>
        <ActivityIndicator size="large" color="#fff" />
        <Text style={{ color: "#fff", marginTop: 12 }}>Initializing call...</Text>
      </View>
    );
  }

  return (
    <View style={st.container}>

      {/* ── VIDEO AREA ── */}
      <View style={st.videoContainer}>
        {/* REMOTE */}
        {isWeb ? (
          <video id="remote-video" autoPlay playsInline style={st.remoteVideo as any} />
        ) : RTCView ? (
          // ✅ FIX: Add key based on remoteStreamURL to force re-render
          // Also show loading state only if remoteStream is NOT ready
          remoteStream && remoteStreamURL ? (
            <RTCView
              key={remoteStreamURL}  // ✅ Force re-mount when URL changes
              streamURL={remoteStreamURL}
              style={st.remoteVideo}
              objectFit="cover"
              zOrder={0}
            />
          ) : (
            <View style={[st.remoteVideo, st.center]}>
              <ActivityIndicator size="large" color="#fff" />
              <Text style={st.waitText}>Waiting for {partnerName}...</Text>
            </View>
          )
        ) : (
          <View style={[st.remoteVideo, st.center]}>
            <Text style={{ color: "#fff" }}>react-native-webrtc not loaded</Text>
          </View>
        )}

        {/* LOCAL (small thumbnail) */}
        {isWeb ? (
          <video
            id="local-video"
            autoPlay
            muted
            playsInline
            style={st.localVideo as any}
          />
        ) : RTCView && localStreamURL ? (
          <RTCView
            streamURL={localStreamURL}
            style={st.localVideo}
            objectFit="cover"
            mirror={facing === "user"}
            zOrder={1}
          />
        ) : null}
      </View>

      {/* ── ERROR OVERLAY ── */}
      {callError ? (
        <View style={st.errorOverlay}>
          <Text style={st.errorText}>{callError}</Text>
        </View>
      ) : null}

      {/* ── STATUS OVERLAYS ── */}
      {ringing && (
        <View style={st.statusBanner}>
          <ActivityIndicator size="small" color="#fff" />
          <Text style={st.statusText}>  Calling {partnerName}...</Text>
        </View>
      )}
      {connected && !callError && (
        <View style={[st.statusBanner, { backgroundColor: "rgba(0,180,0,0.8)" }]}>
          <Text style={st.statusText}>✅ Connected</Text>
        </View>
      )}

      {/* ── INCOMING CALL ── */}
      {!isCaller && incomingCall && incomingCall.from === partnerId && !answeredRef.current ? (
        <View style={st.incomingBox}>
          <Text style={st.incomingName}>📞 {partnerName}</Text>
          <View style={{ flexDirection: "row", gap: 12, marginTop: 14 }}>
            <TouchableOpacity
              style={st.acceptBtn}
              onPress={() => { log("✅ Accepted"); setRinging(false); }}
            >
              <Text style={st.btnLabel}>Accept</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={st.rejectBtn}
              onPress={() => { log("❌ Rejected"); if (partnerId) emitCallEnd(partnerId); teardown(false); }}
            >
              <Text style={st.btnLabel}>Decline</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}

      {/* ── CONTROLS ── */}
      <View style={st.controls}>
        <TouchableOpacity style={st.controlBtn} onPress={flipCamera}>
          <Text style={st.controlText}>🔄 Flip</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[st.controlBtn, st.endBtn]} onPress={() => teardown(true)}>
          <Text style={st.controlText}>📞 End</Text>
        </TouchableOpacity>
      </View>

      {/* ── DEBUG LOG PANEL ── */}
      <View style={st.debugPanel}>
        <View style={st.debugHeader}>
          <Text style={st.debugTitle}>
            {`L:${localStreamURL ? "✅" : "❌"} R:${remoteStreamURL ? "✅" : "❌"} S:${remoteStream ? "✅" : "❌"} ICE:${connected ? "✅" : "⏳"} Cam:${facing}`}
          </Text>
          <TouchableOpacity onPress={copyLogs} style={st.copyBtn}>
            <Text style={st.copyBtnText}>📋 Copy Logs</Text>
          </TouchableOpacity>
        </View>
        <ScrollView style={st.logScroll} nestedScrollEnabled>
          {logs.map((l, i) => (
            <Text key={i} style={st.logLine}>{l}</Text>
          ))}
        </ScrollView>
      </View>

    </View>
  );
}

/* ─── styles ─────────────────────────────────────────── */
const st = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#000",
  },
  videoContainer: {
    flex: 1,
    backgroundColor: "#000",
  },
  remoteVideo: {
    width: "100%",
    height: "100%",
    backgroundColor: "#111",
  },
  localVideo: {
    position: "absolute",
    width: 130,
    height: 190,
    right: 12,
    top: 56,
    borderRadius: 10,
    overflow: "hidden",
    backgroundColor: "#222",
    borderWidth: 2,
    borderColor: "#fff",
  },
  center: {
    alignItems: "center",
    justifyContent: "center",
  },
  waitText: {
    color: "#fff",
    marginTop: 12,
    fontSize: 15,
  },

  /* Overlays */
  errorOverlay: {
    position: "absolute",
    top: 60,
    alignSelf: "center",
    backgroundColor: "rgba(220,30,30,0.9)",
    padding: 14,
    borderRadius: 10,
    maxWidth: "85%",
  },
  errorText: {
    color: "#fff",
    textAlign: "center",
    fontSize: 13,
    fontWeight: "600",
  },
  statusBanner: {
    position: "absolute",
    top: 60,
    alignSelf: "center",
    backgroundColor: "rgba(0,0,0,0.7)",
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 20,
    flexDirection: "row",
    alignItems: "center",
  },
  statusText: { color: "#fff", fontSize: 14, fontWeight: "600" },

  /* Incoming call */
  incomingBox: {
    position: "absolute",
    top: 80,
    alignSelf: "center",
    backgroundColor: "rgba(0,0,0,0.88)",
    padding: 24,
    borderRadius: 18,
    minWidth: 280,
    alignItems: "center",
  },
  incomingName: { color: "#fff", fontSize: 20, fontWeight: "700" },
  acceptBtn: {
    backgroundColor: "#4ade80",
    paddingVertical: 12,
    paddingHorizontal: 28,
    borderRadius: 10,
    minWidth: 110,
    alignItems: "center",
  },
  rejectBtn: {
    backgroundColor: "#ff5555",
    paddingVertical: 12,
    paddingHorizontal: 28,
    borderRadius: 10,
    minWidth: 110,
    alignItems: "center",
  },
  btnLabel: { color: "#fff", fontWeight: "700", fontSize: 15 },

  /* Controls */
  controls: {
    position: "absolute",
    bottom: 170,
    width: "100%",
    flexDirection: "row",
    justifyContent: "center",
    gap: 16,
  },
  controlBtn: {
    backgroundColor: "rgba(60,60,60,0.9)",
    paddingVertical: 14,
    paddingHorizontal: 26,
    borderRadius: 32,
    minWidth: 110,
    alignItems: "center",
  },
  endBtn: { backgroundColor: "rgba(200,30,30,0.9)" },
  controlText: { color: "#fff", fontWeight: "700", fontSize: 15 },

  /* Debug */
  debugPanel: {
    position: "absolute",
    bottom: 0,
    width: "100%",
    height: 145,
    backgroundColor: "rgba(0,0,0,0.82)",
    borderTopWidth: 1,
    borderTopColor: "#333",
  },
  debugHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 10,
    paddingTop: 6,
    paddingBottom: 3,
  },
  debugTitle: {
    color: "#4ade80",
    fontSize: 11,
    fontFamily: Platform.OS === "ios" ? "Courier" : "monospace",
    flex: 1,
  },
  copyBtn: {
    backgroundColor: "#333",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
    marginLeft: 8,
  },
  copyBtnText: { color: "#fff", fontSize: 11, fontWeight: "700" },
  logScroll: { flex: 1, paddingHorizontal: 10 },
  logLine: {
    color: "#ccc",
    fontSize: 9.5,
    fontFamily: Platform.OS === "ios" ? "Courier" : "monospace",
    lineHeight: 13,
  },
});