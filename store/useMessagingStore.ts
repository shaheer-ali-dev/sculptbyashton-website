import { io, Socket } from "socket.io-client";
import { create } from "zustand";
import api from "../utils/api";

/* ════════════════════════════════════════════════════════
   TYPES
════════════════════════════════════════════════════════ */

export interface Message {
  _id?: string;
  sender: string;
  receiver: string;
  type?: "text" | "voice";
  text?: string;
  audio?: {
    filePath: string;
    duration: number;
  };
  createdAt?: string;
}

export interface CoachProfile {
  coachId: string;
  name: string;
  email: string;
  profileImage?: string | null;
}

interface IncomingCall {
  from: string;
  metadata?: any;
}

interface SignalingOffer {
  from: string;
  offer: any; // SDP
}

interface SignalingAnswer {
  from: string;
  answer: any; // SDP
}

interface SignalingIce {
  from: string;
  candidate: any;
}

/* ════════════════════════════════════════════════════════
   CHAT STATE INTERFACE
════════════════════════════════════════════════════════ */

interface ChatState {
  /* ── Messaging & Socket ── */
  socket: Socket | null;
  currentUserId: string | null;
  messages: Record<string, Message[]>;
  onlineUsers: string[];
  coachProfile: CoachProfile | null;
  clients: { _id: string; name: string }[];
  loading: boolean;
  error: string | null;

  /* ── Call/Signaling State ── */
  incomingCall: IncomingCall | null;
  lastOffer: SignalingOffer | null;
  lastAnswer: SignalingAnswer | null;
  lastIce: SignalingIce | null;
  iceQueue: SignalingIce[];  // ✅ FIX: Buffer all ICE candidates in order

  /* ── Messaging Actions ── */
  getMyId: () => Promise<string | null>;
  initSocket: () => Promise<void>;
  sendMessage: (receiver: string, text: string) => void;
  receiveMessage: (message: Message) => void;
  fetchMessages: (partnerId: string) => Promise<void>;
  fetchClients: () => Promise<void>;
  sendVoiceMessage: (receiver: string, voiceFileUri: string, duration: number) => Promise<void>;
  fetchCoachProfile: () => Promise<void>;
  setOnlineUsers: (users: string[]) => void;

  /* ── Call Signaling Emitters ── */
  emitCallInit: (to: string, metadata?: any) => void;
  emitOffer: (to: string, offer: any) => void;
  emitAnswer: (to: string, answer: any) => void;
  emitIce: (to: string, candidate: any) => void;
  emitCallEnd: (to: string) => void;

  /* ── Call Signaling Helpers ── */
  clearCallSignals: () => void;
  drainIceQueue: () => SignalingIce[];  // ✅ FIX: Helper to process buffered ICE
}

/* ════════════════════════════════════════════════════════
   ZUSTAND STORE
════════════════════════════════════════════════════════ */

export const useChatStore = create<ChatState>((set, get) => ({
  /* ── Initialize State ── */
  socket: null,
  currentUserId: null,
  messages: {},
  onlineUsers: [],
  clients: [],
  loading: false,
  error: null,
  coachProfile: null,

  incomingCall: null,
  lastOffer: null,
  lastAnswer: null,
  lastIce: null,
  iceQueue: [],  // ✅ FIX: Initialize ICE queue

  /* ════ GET MY ID ════ */
  getMyId: async () => {
    try {
      console.log("🔍 getMyId: calling /messages/me");
      const res = await api.get("/messages/me");
      const userId = res?.data?.userId;
      console.log("✅ getMyId response:", userId);
      return userId || null;
    } catch (err: any) {
      console.error("❌ getMyId error:", err?.response?.data || err);
      return null;
    }
  },

  /* ════ INIT SOCKET ════ */
  initSocket: async () => {
    if (get().socket) {
      console.log("ℹ️ initSocket: socket already exists, skipping init.");
      return;
    }

    try {
      const userId = await get().getMyId();
      if (!userId) {
        console.error("❌ initSocket: userId not found");
        return;
      }

      const socket = io("https://api.sculptbyashton.com", {
        transports: ["websocket", "polling"],
        secure: true,
        rejectUnauthorized: false,
      });

      /* ── Socket Connection ── */
      socket.on("connect", () => {
        console.log("✅ Socket connected:", socket.id);
        socket.emit("join", userId);
      });

      /* ── Messaging ── */
      socket.on("receiveMessage", (message: Message) => {
        get().receiveMessage(message);
      });

      socket.on("onlineUsers", (users: string[]) => {
        get().setOnlineUsers(users);
      });

      /* ════ CALL SIGNALING LISTENERS ════ */

      /* Incoming call notification */
      socket.on("call:init", (payload: { from: string; metadata?: any }) => {
        console.log("🔔 incoming call init from:", payload.from);
        set({
          incomingCall: { from: payload.from, metadata: payload.metadata },
        });
      });

      /* Offer received */
      socket.on("call:offer", (payload: { from: string; offer: any }) => {
        console.log("📥 received offer from:", payload.from);
        set({
          lastOffer: { from: payload.from, offer: payload.offer },
        });
        // ✅ FIX: Clear ICE queue on new offer (new call session)
        set({ iceQueue: [] });
      });

      /* Answer received */
      socket.on("call:answer", (payload: { from: string; answer: any }) => {
        console.log("📥 received answer from:", payload.from);
        set({
          lastAnswer: { from: payload.from, answer: payload.answer },
        });
      });

      /* ✅ FIX #1: ICE candidates - queue all of them instead of overwriting ── */
      socket.on("call:ice", (payload: { from: string; candidate: any }) => {
        set((state) => {
          const updatedQueue = [
            ...state.iceQueue,
            { from: payload.from, candidate: payload.candidate },
          ];
          console.log(
            `🧊 buffered ICE candidate (queue length: ${updatedQueue.length})`
          );
          return {
            iceQueue: updatedQueue,
            lastIce: { from: payload.from, candidate: payload.candidate },
          };
        });
      });

      /* Call ended */
      socket.on("call:end", (payload: { from: string }) => {
        console.log("📞 call ended by remote:", payload.from);
        set({
          incomingCall: null,
          lastOffer: null,
          lastAnswer: null,
          lastIce: null,
          iceQueue: [],
        });
      });

      /* Call unavailable */
      socket.on("call:unavailable", (payload: any) => {
        console.warn("⚠️ call unavailable:", payload);
      });

      /* Socket errors */
      socket.on("connect_error", (err) => {
        console.error("❌ Socket connect_error:", err);
      });

      socket.on("disconnect", (reason) => {
        console.warn("⚠️ Socket disconnected:", reason);
      });

      set({ socket, currentUserId: userId });
      console.log("✅ initSocket success with userId:", userId);
    } catch (err) {
      console.error("❌ initSocket error:", err);
    }
  },

  /* ════ SEND MESSAGE ════ */
  sendMessage: (receiver, text) => {
    const { socket, messages, currentUserId } = get();
    if (!socket || !currentUserId) return;

    const message: Message = {
      sender: currentUserId,
      receiver,
      text,
      createdAt: new Date().toISOString(),
    };

    socket.emit("sendMessage", message);
    set({
      messages: {
        ...messages,
        [receiver]: [...(messages[receiver] || []), message],
      },
    });
  },

  /* ════ RECEIVE MESSAGE ════ */
  receiveMessage: (message) => {
    const { messages, currentUserId } = get();
    const partnerId =
      message.sender === currentUserId ? message.receiver : message.sender;

    set({
      messages: {
        ...messages,
        [partnerId]: [...(messages[partnerId] || []), message],
      },
    });
  },

  /* ════ SEND VOICE MESSAGE ════ */
  sendVoiceMessage: async (receiver, voiceFileUri, duration) => {
    const { messages, currentUserId } = get();
    if (!currentUserId) return;

    try {
      const formData = new FormData();
      formData.append("receiver", receiver);
      formData.append("duration", duration.toString());
      formData.append("voice", {
        uri: voiceFileUri,
        type: "audio/mp4",
        name: `voice_${Date.now()}.m4a`,
      } as any);

      const res = await api.post("/messages/send-voice", formData);
      const message: Message = res.data;

      set({
        messages: {
          ...messages,
          [receiver]: [...(messages[receiver] || []), message],
        },
      });
    } catch (err: any) {
      console.error("❌ sendVoiceMessage error:", err?.response?.data || err);
    }
  },

  /* ════ FETCH MESSAGES ════ */
  fetchMessages: async (partnerId) => {
    try {
      set({ loading: true, error: null });
      const res = await api.get(`/messages/conversation/${partnerId}`);
      set((state) => ({
        messages: { ...state.messages, [partnerId]: res.data },
        loading: false,
      }));
    } catch (err: any) {
      set({
        loading: false,
        error: err?.response?.data?.msg || "Failed to fetch messages",
      });
    }
  },

  /* ════ FETCH CLIENTS ════ */
  fetchClients: async () => {
    try {
      set({ loading: true });
      const res = await api.get("/messages/clients");
      set({ clients: res.data, loading: false });
    } catch (err: any) {
      set({ loading: false });
    }
  },

  /* ════ FETCH COACH PROFILE ════ */
  fetchCoachProfile: async () => {
    try {
      set({ loading: true });
      const res = await api.get("/messages/client/coach");
      set({ coachProfile: res.data, loading: false });
    } catch {
      set({ loading: false });
    }
  },

  /* ════ SET ONLINE USERS ════ */
  setOnlineUsers: (users) => set({ onlineUsers: users }),

  /* ════════════════════════════════════════════════════════
     CALL SIGNALING EMITTERS
  ════════════════════════════════════════════════════════ */

  /* ── Emit Call Init (Ring) ── */
  emitCallInit: (to, metadata) => {
    const s = get().socket;
    const from = get().currentUserId;
    if (!s || !from) {
      console.warn("⚠️ emitCallInit: socket or userId missing");
      return;
    }
    console.log(`📞 emitting call:init to ${to}`);
    s.emit("call:init", { to, from, metadata });
  },

  /* ── Emit Offer (Caller) ── */
  emitOffer: (to, offer) => {
    const s = get().socket;
    const from = get().currentUserId;
    if (!s || !from) {
      console.warn("⚠️ emitOffer: socket or userId missing");
      return;
    }
    console.log(`📤 emitting call:offer to ${to}`);
    s.emit("call:offer", { to, from, offer });
  },

  /* ── Emit Answer (Callee) ── */
  emitAnswer: (to, answer) => {
    const s = get().socket;
    const from = get().currentUserId;
    if (!s || !from) {
      console.warn("⚠️ emitAnswer: socket or userId missing");
      return;
    }
    console.log(`📤 emitting call:answer to ${to}`);
    s.emit("call:answer", { to, from, answer });
  },

  /* ── Emit ICE Candidate ── */
  emitIce: (to, candidate) => {
    const s = get().socket;
    const from = get().currentUserId;
    if (!s || !from) {
      console.warn("⚠️ emitIce: socket or userId missing");
      return;
    }
    // Don't spam logs — ICE candidates come frequently
    s.emit("call:ice", { to, from, candidate });
  },

  /* ── Emit Call End ── */
  emitCallEnd: (to) => {
    const s = get().socket;
    const from = get().currentUserId;
    if (!s || !from) {
      console.warn("⚠️ emitCallEnd: socket or userId missing");
      return;
    }
    console.log(`📞 emitting call:end to ${to}`);
    s.emit("call:end", { to, from });
  },

  /* ════════════════════════════════════════════════════════
     CALL SIGNALING HELPERS
  ════════════════════════════════════════════════════════ */

  /* ✅ FIX #2: Drain ICE queue helper ── */
  drainIceQueue: () => {
    const queue = get().iceQueue;
    const queueCopy = [...queue];
    // Clear the queue
    set({ iceQueue: [] });
    console.log(`🧊 drained ${queueCopy.length} ICE candidates from queue`);
    return queueCopy;
  },

  /* ── Clear all call signals (on call end) ── */
  clearCallSignals: () => {
    set({
      incomingCall: null,
      lastOffer: null,
      lastAnswer: null,
      lastIce: null,
      iceQueue: [],
    });
    console.log("🧹 cleared all call signals");
  },
}));