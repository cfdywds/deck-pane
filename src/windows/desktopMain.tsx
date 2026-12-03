// 桌面悬浮窗口入口挂载文件
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../index.css";
import { DesktopApp } from "./DesktopApp";

const rootElement = document.getElementById("root");

if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <DesktopApp />
    </StrictMode>,
  );
}
