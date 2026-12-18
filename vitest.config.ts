// Vitest 单元测试配置
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    // DesktopApp 等集成型 jsdom 用例含大模块首次加载/动态 import，并行构建时给足超时避免抖动
    testTimeout: 15000,
    hookTimeout: 15000,
  },
});
