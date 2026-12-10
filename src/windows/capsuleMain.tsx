import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CapsuleApp } from "./CapsuleApp";
import "../index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CapsuleApp />
  </StrictMode>,
);
