import axios from "axios";
import { Storage } from "./storage";

const api = axios.create({
  baseURL: "https://api.sculptbyashton.com/api",
  // baseURL: "http://localhost:5000/api",
});

api.interceptors.request.use(
  async (config) => {
    const token = await Storage.get("token");
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    
    // 🔥 CRITICAL FIX: For FormData, set multipart/form-data explicitly
    if (config.data instanceof FormData) {
      config.headers["Content-Type"] = "multipart/form-data";
    }
    
    return config;
  },
  (error) => Promise.reject(error)
);

api.interceptors.response.use(
  (response) => response,
  (error) => {
    console.error("🔴 API Error:", {
      url: error?.config?.url,
      status: error?.response?.status,
      data: error?.response?.data,
      code: error?.code,
      message: error?.message,
    });
    return Promise.reject(error);
  }
);

export default api;