/**
 * Home page entry point.
 * Content is fully present in the HTML; everything here is progressive enhancement.
 */
import { initChrome, initActiveSection } from "./site.js";
import { typewriter, revealOnScroll, animateCounters, cardLighting, timeline, heroPipeline } from "./animations.js";
import { initPreviews } from "./previews.js";

initChrome();
initActiveSection();

const typed = document.querySelector(".typed");
if (typed) {
  let phrases = [];
  try { phrases = JSON.parse(typed.dataset.phrases); } catch { /* keep static heading */ }
  typewriter(typed, document.querySelector(".typed__cursor"), phrases);
}

heroPipeline(document.getElementById("hero-pipeline"));
revealOnScroll();
animateCounters();
cardLighting();
timeline(document.getElementById("timeline"));

// Experience cards: expandable extra highlights
document.querySelectorAll(".tl-toggle").forEach((btn) => {
  const panel = document.getElementById(btn.getAttribute("aria-controls"));
  const label = btn.querySelector("span");
  const closedText = label.textContent;
  btn.addEventListener("click", () => {
    const open = btn.getAttribute("aria-expanded") !== "true";
    btn.setAttribute("aria-expanded", String(open));
    panel.hidden = !open;
    label.textContent = open ? "Show less" : closedText;
  });
});

initPreviews();
