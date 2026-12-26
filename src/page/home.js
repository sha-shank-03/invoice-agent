// The two screens, and what came up. Everything from a bill or a request is shown as text, never as HTML.
import { $, calm, el, mark, plural } from "./kit.js";
import { isFlagged } from "./filter.js";

const NAMES_IN_TILE = 2, TILES = 6;
const SAID = { stop: "Stop", check: "Check" };

/** What needs a look, grouped by the main reason. The most common comes first, then the most serious. */
export function reasons(items) {
  const flagged = items.filter(isFlagged);
  const stops = (group) => group.items.filter((i) => i.kind === "stop").length;
  return [...new Set(flagged.map((i) => i.why))].map((title) => ({ title, items: flagged.filter((i) => i.why === title) }))
    .sort((a, b) => b.items.length - a.items.length || stops(b) - stops(a));
}
export const viewOf = (hash) => (hash === "#desk" ? "desk" : "home");
export const reviewing = () => viewOf(location.hash) === "desk";
export const goReview = () => { if (!reviewing()) location.hash = "desk"; };

/** The address holds which screen is open, so Back and a reload work as people expect. `item` is the part that shows the open bill or request. */
export function followView({ item, skipTo, changed }) {
  const show = (moved) => {
    const desk = reviewing();
    document.body.classList.toggle("reviewing", desk);
    $("home").hidden = desk;
    $("workspace").hidden = !desk;
    $("skip").textContent = desk ? skipTo : "Skip to the overview";
    document.querySelectorAll(".views a").forEach((a) => { if (viewOf(a.hash) === viewOf(location.hash)) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
    changed();
    if (!moved) return;
    window.scrollTo(0, 0);
    $(desk ? "desk" : "home").focus({ preventScroll: true });
  };
  // The address must stay as it is, or skipping would change the screen.
  $("skip").onclick = (e) => { e.preventDefault(); (reviewing() ? [item, "list"] : ["home"]).map($).find((node) => node.offsetParent)?.focus(); };
  addEventListener("hashchange", () => show(true));
  show(false);
}

/** The reasons things were flagged, as tiles. Each one opens the list with only those in it, and an empty reason opens all of them. */
export function drawReasons(items, { one, look }) {
  const groups = reasons(items), more = $("more"), all = $("all-reasons");
  $("reasons").hidden = more.hidden = !groups.length;
  more.onclick = () => { $("reasons").scrollIntoView({ behavior: calm() ? "auto" : "smooth" }); $("tiles").firstChild.focus({ preventScroll: true }); };
  all.hidden = groups.length <= TILES;
  all.textContent = `See all ${plural(groups.length, "reason")}`;
  all.onclick = () => look("");
  $("tiles").replaceChildren(...groups.slice(0, TILES).map(({ title, items: same }) => {
    const names = same.slice(0, NAMES_IN_TILE).map((i) => el("span", { className: "slot" }, el("span", { textContent: i.who }), el("span", { className: "sum", textContent: i.sum })));
    const rest = same.length - names.length, kind = same.some((i) => i.kind === "stop") ? "stop" : "check";
    return el("button", { type: "button", className: `tile ${kind}`, onclick: () => look(title) }, el("span", { className: "tile-top" }, mark(kind), el("span", { className: "sr-only", textContent: `${SAID[kind]}: ` }), el("small", { textContent: plural(same.length, one) })),
      el("b", { textContent: title }), el("span", { className: "slots" }, names, rest > 0 ? el("small", { textContent: `and ${rest} more` }) : null));
  }));
}

/** A heading whose words rise into place one after another. A screen reader gets the plain sentence. */
export function rise(node, text) {
  if (node.dataset.text === text) return;
  node.dataset.text = text;
  const words = text.split(" ").flatMap((word, i) => { const inner = el("i", { textContent: word }); inner.style.setProperty("--i", i); return [el("span", { className: "w" }, inner), " "]; });
  const shown = el("span", {}, words);
  shown.setAttribute("aria-hidden", "true");
  node.classList.remove("in");
  node.replaceChildren(el("span", { className: "sr-only", textContent: text }), shown);
  node.getBoundingClientRect(); // The words have to be drawn once in their first place, or they won't rise.
  node.classList.add("in");
}
