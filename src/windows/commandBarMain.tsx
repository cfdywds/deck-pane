import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CommandBarApp } from "./CommandBarApp";
import "../index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CommandBarApp />
  </StrictMode>,
);
