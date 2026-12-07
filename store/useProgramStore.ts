import api from "@/utils/api";
import { create } from "zustand";

/* =======================
   TYPES
======================= */

export interface Program {
  _id: string;
  title: string;
  description?: string;
  difficulty: "beginner" | "intermediate" | "advanced";
  durationWeeks?: number;
  coverImage?: string;
  exercises: any[];
  enrolledClients?: string[];
  createdBy?: string;
}

export interface DailyProgress {
  _id: string;
  user: string;
  program: string;
  date: string;
  exercises: any[];
}

/* =======================
   STORE STATE
======================= */

interface ProgramStore {
  loading: boolean;
  error: string | null;

  // shared
  programs: Program[];
  progress: DailyProgress[];

  // coach
  clients: any[];

  // actions
  getClients: () => Promise<void>;
  createProgram: (data: FormData) => Promise<void>;
  updateProgram: (programId: string, data: FormData) => Promise<void>;
  getCoachPrograms: () => Promise<void>;
  deleteProgram: (programId: string) => Promise<void>;
  getCoachProgress: () => Promise<void>;

  // client
  getClientPrograms: (userId: string) => Promise<void>;
  getClientProgress: (programId: string) => Promise<void>;
  updateClientProgress: (
    progressId: string,
    exercises: any[]
  ) => Promise<void>;

  getClientDashboard: () => Promise<any>;
}

/* =======================
   ZUSTAND STORE
======================= */

const useProgramStore = create<ProgramStore>((set, get) => ({
  loading: false,
  error: null,

  programs: [],
  progress: [],
  clients: [],

  /* =======================
     COACH ACTIONS
  ======================= */

  getClients: async () => {
    try {
      set({ loading: true, error: null });
      console.log("📥 Fetching clients...");
      const res = await api.get("/programs/clients");
      set({ clients: res.data });
      console.log("✅ Clients loaded:", res.data.length);
    } catch (err: any) {
      const errorMsg = err.response?.data?.msg || err.message || "Failed to load clients";
      set({ error: errorMsg });
      console.error("❌ getClients error:", errorMsg);
    } finally {
      set({ loading: false });
    }
  },

  createProgram: async (data) => {
    try {
      set({ loading: true, error: null });
      console.log("📤 Creating program with FormData");
      
      const res = await api.post("/programs/coach/programs/create", data, {
        headers: { "Content-Type": "multipart/form-data" },
      });

      set((state) => ({
        programs: [...state.programs, res.data],
      }));
      console.log("✅ Program created successfully, ID:", res.data._id);
    } catch (err: any) {
      const errorMsg = err.response?.data?.msg || err.message || "Failed to create program";
      set({ error: errorMsg });
      console.error("❌ createProgram error:", errorMsg);
      throw new Error(errorMsg);
    } finally {
      set({ loading: false });
    }
  },

  updateProgram: async (programId, data) => {
    try {
      set({ loading: true, error: null });
      console.log("📝 STORE: Updating program:", programId);
      
      // FIX: Ensure proper API call
      const response = await api.put(
        `/programs/coach/programs/${programId}`,
        data,
        {
          headers: { "Content-Type": "multipart/form-data" },
        }
      );

      console.log("✅ STORE: Update API response status:", response.status);
      console.log("✅ STORE: Update response data:", response.data);

      // FIX: Update state immediately
      set((state) => {
        const updatedPrograms = state.programs.map((p) =>
          p._id === programId ? response.data : p
        );
        console.log("✅ STORE: Programs state updated, count:", updatedPrograms.length);
        return { programs: updatedPrograms };
      });

      console.log("✅ STORE: Program updated in state successfully");
      return response.data;
    } catch (err: any) {
      console.error("❌ STORE: updateProgram error:");
      console.error("   Status:", err.response?.status);
      console.error("   Status Text:", err.response?.statusText);
      console.error("   Message:", err.response?.data?.msg);
      console.error("   Full error:", err.response?.data);
      console.error("   Error message:", err.message);
      
      const errorMsg = err.response?.data?.msg || err.message || "Failed to update program";
      set({ error: errorMsg });
      throw new Error(errorMsg);
    } finally {
      set({ loading: false });
    }
  },

  getCoachPrograms: async () => {
    try {
      set({ loading: true, error: null });
      console.log("📥 Fetching coach programs");
      
      const res = await api.get("/programs/coach/programs");
      console.log("✅ Fetched programs from API, count:", res.data.length);
      
      set({ programs: res.data });
      console.log("✅ Coach programs loaded:", res.data.length);
    } catch (err: any) {
      const errorMsg = err.response?.data?.msg || err.message || "Failed to load programs";
      set({ error: errorMsg });
      console.error("❌ getCoachPrograms error:", errorMsg);
    } finally {
      set({ loading: false });
    }
  },




deleteProgram: async (programId) => {
  try {
    set({ loading: true, error: null });
    
    const response = await api.delete(`/programs/coach/programs/${programId}`);

    set((state) => ({
      programs: state.programs.filter((p) => p._id !== programId),
    }));
    
    return response.data;
    
  } catch (err: any) {
    const errorMsg = err.response?.data?.msg || err.message || "Failed to delete program";
    set({ error: errorMsg });
    throw new Error(errorMsg);
  } finally {
    set({ loading: false });
  }
},

  getCoachProgress: async () => {
    try {
      set({ loading: true, error: null });
      console.log("📊 Fetching coach progress");
      
      const res = await api.get("/programs/coach/progress");
      set({ progress: res.data });
      console.log("✅ Coach progress loaded");
    } catch (err: any) {
      const errorMsg = err.response?.data?.msg || err.message || "Failed to load progress";
      set({ error: errorMsg });
      console.error("❌ getCoachProgress error:", errorMsg);
    } finally {
      set({ loading: false });
    }
  },

  /* =======================
     CLIENT ACTIONS
  ======================= */

  getClientPrograms: async (userId) => {
    try {
      set({ loading: true, error: null });
      const res = await api.get(`/programs/client/programs/${userId}`);
      set({ programs: res.data });
    } catch (err: any) {
      const errorMsg = err.response?.data?.msg || err.message || "Failed to load programs";
      set({ error: errorMsg });
    } finally {
      set({ loading: false });
    }
  },

  getClientProgress: async (programId) => {
    try {
      set({ loading: true, error: null });
      const res = await api.get(`/programs/client/progress/${programId}`);
      set({ progress: res.data });
    } catch (err: any) {
      const errorMsg = err.response?.data?.msg || err.message || "Failed to load progress";
      set({ error: errorMsg });
    } finally {
      set({ loading: false });
    }
  },

  updateClientProgress: async (progressId, exercises) => {
    try {
      set({ loading: true, error: null });

      const res = await api.put(`/programs/client/progress/${progressId}`, {
        exercises,
      });

      set((state) => ({
        progress: state.progress.map((p) =>
          p._id === progressId ? res.data : p
        ),
      }));
    } catch (err: any) {
      const errorMsg = err.response?.data?.msg || err.message || "Failed to update progress";
      set({ error: errorMsg });
    } finally {
      set({ loading: false });
    }
  },

  getClientDashboard: async () => {
    try {
      set({ loading: true, error: null });
      const res = await api.get("/programs/client/dashboard");
      return res.data;
    } catch (err: any) {
      const errorMsg = err.response?.data?.msg || err.message || "Failed to load dashboard";
      set({ error: errorMsg });
      return null;
    } finally {
      set({ loading: false });
    }
  },
}));

export default useProgramStore;