"use client";

import React from "react";
import ReactDOM from "react-dom/client";
import { KinloFooter } from "../components/ui/footer-demo";
import "../styles/globals.css";

const mountEl = document.getElementById("nexus-footer-root");
if (mountEl) {
  const root = ReactDOM.createRoot(mountEl);
  root.render(
    <React.StrictMode>
      <KinloFooter className="border-t border-slate-200 bg-white pt-16 pb-10" />
    </React.StrictMode>
  );
}

export { KinloFooter };
export default KinloFooter;
