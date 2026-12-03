// 边缘抽屉窗口入口挂载文件
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../index.css";
import { DrawerApp } from "./DrawerApp";

const rootElement = document.getElementById("root");

if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <DrawerApp />
    </StrictMode>,
  );
}
