import { create } from "zustand";
import api from "../utils/api";

/* ===============================
   TYPES
================================ */

export interface Ingredient {
  name: string;
  quantity: number;
  unit: string;
}

export interface Recipe {
  _id: string;
  dishName: string;
  mealType: "breakfast" | "lunch" | "dinner" | "snacks";
  ingredients: Ingredient[];
  description?: string;
  steps?: string[];
  coach?: { name: string };
  createdAt?: string;
}

interface RecipeState {
  recipes: Recipe[];
  loading: boolean;
  error: string | null;

  /* Coach actions */
  createRecipe: (
    dishName: string,
    mealType: "breakfast" | "lunch" | "dinner" | "snacks",
    ingredients: Ingredient[],
    description?: string,
    steps?: string[]
  ) => Promise<Recipe | void>;

  updateRecipe: (
    id: string,
    dishName: string,
    mealType: "breakfast" | "lunch" | "dinner" | "snacks",
    ingredients: Ingredient[],
    description?: string,
    steps?: string[]
  ) => Promise<Recipe | void>;

  deleteRecipe: (id: string) => Promise<void>;

  /* Fetch actions */
  fetchCoachRecipes: () => Promise<void>;
  fetchAllRecipes: () => Promise<void>;
}

/* ===============================
   STORE
================================ */

export const useRecipeStore = create<RecipeState>((set, get) => ({
  recipes: [],
  loading: false,
  error: null,

  /* ─── COACH CREATE ──────────────────────────────────────── */
  createRecipe: async (dishName, mealType, ingredients, description, steps) => {
    try {
      set({ loading: true, error: null });

      // ✅ DEBUG: Log what we're sending
      console.log("🔵 Creating recipe with payload:", {
        dishName,
        mealType,
        ingredients,
        description,
        steps,
      });

      const res = await api.post("/recipes", {
        dishName,
        mealType,
        ingredients,
        description: description || "",
        steps: steps && steps.length > 0 ? steps : [], // ✅ Ensure array is sent
      });

      console.log("✅ Recipe created successfully:", res.data);

      set((state) => ({
        recipes: [res.data, ...state.recipes],
        loading: false,
      }));

      return res.data;
    } catch (err: any) {
      const errorMsg = err?.response?.data?.msg || "Failed to create recipe";
      console.error("❌ Create recipe error:", errorMsg, err?.response?.data);
      set({
        loading: false,
        error: errorMsg,
      });
      throw err;
    }
  },

  /* ─── COACH UPDATE ──────────────────────────────────────── */
  updateRecipe: async (id, dishName, mealType, ingredients, description, steps) => {
    try {
      set({ loading: true, error: null });

      // ✅ DEBUG: Log what we're sending
      console.log("🔵 Updating recipe with payload:", {
        id,
        dishName,
        mealType,
        ingredients,
        description,
        steps,
      });

      const res = await api.put(`/recipes/${id}`, {
        dishName,
        mealType,
        ingredients,
        description: description || "",
        steps: steps && steps.length > 0 ? steps : [], // ✅ Ensure array is sent
      });

      console.log("✅ Recipe updated successfully:", res.data);

      set((state) => ({
        recipes: state.recipes.map((r) => (r._id === id ? res.data : r)),
        loading: false,
      }));

      return res.data;
    } catch (err: any) {
      const errorMsg = err?.response?.data?.msg || "Failed to update recipe";
      console.error("❌ Update recipe error:", errorMsg, err?.response?.data);
      set({
        loading: false,
        error: errorMsg,
      });
      throw err;
    }
  },

  /* ─── COACH DELETE ──────────────────────────────────────── */
  deleteRecipe: async (id) => {
    try {
      set({ loading: true, error: null });

      await api.delete(`/recipes/${id}`);

      console.log("✅ Recipe deleted successfully");

      set((state) => ({
        recipes: state.recipes.filter((r) => r._id !== id),
        loading: false,
      }));
    } catch (err: any) {
      const errorMsg = err?.response?.data?.msg || "Failed to delete recipe";
      console.error("❌ Delete recipe error:", errorMsg);
      set({
        loading: false,
        error: errorMsg,
      });
      throw err;
    }
  },

  /* ─── COACH FETCH (flat array) ──────────────────────────── */
  fetchCoachRecipes: async () => {
    try {
      set({ loading: true });
      const res = await api.get("/recipes/coach");
      console.log("✅ Fetched coach recipes:", res.data);
      set({ recipes: Array.isArray(res.data) ? res.data : [], loading: false });
    } catch (err) {
      console.error("❌ Fetch coach recipes error:", err);
      set({ loading: false });
    }
  },

  /* ─── CLIENT FETCH (grouped object) ────────────────────── */
  /* NOTE: Returns { breakfast: [], lunch: [], dinner: [], snacks: [] }
     The client recipes page reads this as-is via:
       const grouped = rawRecipes as unknown as Record<MealType, Recipe[]>
     Do NOT change the shape of the response here — it will break the client page. */
  fetchAllRecipes: async () => {
    try {
      set({ loading: true });
      const res = await api.get("/recipes");
      console.log("✅ Fetched all recipes (grouped):", res.data);
      set({ recipes: res.data, loading: false });
    } catch (err) {
      console.error("❌ Fetch all recipes error:", err);
      set({ loading: false });
    }
  },
}));