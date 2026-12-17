import "../styles/app.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { initTheme } from "../shared/theme.tsx";
import { Security } from "./Security.tsx";

initTheme();

// Like the landing page: stay hidden until the fonts are ready (at most 800 ms), so text
// never swaps from a fallback font and shifts. No intro animation on this page.
const html = document.documentElement;
html.classList.add("fonts-wait");
const show = () => html.classList.remove("fonts-wait");
void document.fonts.ready.then(show);
window.setTimeout(show, 800);

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Security />
    </StrictMode>,
  );
}
