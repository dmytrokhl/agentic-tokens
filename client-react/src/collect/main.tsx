import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../index.css";
import { CollectPage } from "./CollectPage";
import { selectDemoProfile } from "../api";

selectDemoProfile(new URLSearchParams(window.location.search).get("flow") === "visa-v2-europe" ? "eu" : "default");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CollectPage />
  </StrictMode>,
);
