// 设置与插件中心窗口入口挂载文件
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../index.css";
import { SettingsApp } from "./SettingsApp";

const rootElement = document.getElementById("root");

if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <SettingsApp />
    </StrictMode>,
  );
}
