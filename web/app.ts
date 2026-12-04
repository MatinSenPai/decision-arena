// Router and theme. Each page is a module with render(main, params) that may return a cleanup function.
import { $, $$, LOGO, icon } from "./ui.ts";
import * as runPage from "./run.ts";
import * as resultsPage from "./results.ts";
import * as modelsPage from "./models.ts";
import * as questionsPage from "./questions.ts";

type Cleanup = void | (() => void);
const ROUTES: [RegExp, string, (main: HTMLElement, m: RegExpMatchArray) => Promise<Cleanup> | Cleanup][] = [
  [/^#\/run$/, "run", main => runPage.render(main)],
  [/^#\/runs$/, "runs", main => resultsPage.renderList(main)],
  [/^#\/runs\/([\w.-]+)$/, "runs", (main, m) => resultsPage.render(main, m[1])],
  [/^#\/models$/, "models", main => modelsPage.render(main)],
  [/^#\/questions$/, "questions", main => questionsPage.render(main)],
  [/^#\/questions\/([\w.-]+)$/, "questions", (main, m) => questionsPage.render(main, m[1])],
];

let cleanup: Cleanup;
async function route() {
  const hash = location.hash || "#/run";
  const hit = ROUTES.find(([re]) => re.test(hash));
  if (!hit) { location.replace("#/run"); return; }
  if (typeof cleanup === "function") cleanup();
  cleanup = undefined;
  for (const a of $$("[data-nav]")) {
    if (a.dataset.nav === hit[1]) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  const main = $("#main");
  main.innerHTML = '<div class="skeleton" aria-hidden="true"></div>';
  cleanup = await hit[2](main, hash.match(hit[0])!);
  main.focus({ preventScroll: true });
}

function theme() {
  const saved = localStorage.getItem("theme");
  const cur = saved ?? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
  document.documentElement.dataset.theme = cur;
  const btn = $<HTMLButtonElement>("#theme");
  const next = cur === "dark" ? "light" : "dark";
  btn.innerHTML = icon(cur === "dark" ? "sun" : "moon");
  btn.setAttribute("aria-label", `Switch to ${next} theme`);
  btn.title = `Switch to ${next} theme`;
}

$("#brand").innerHTML = `${LOGO}<span>Decision Arena</span>`;
$("#theme").addEventListener("click", () => {
  localStorage.setItem("theme", document.documentElement.dataset.theme === "dark" ? "light" : "dark");
  theme();
});
theme();
addEventListener("hashchange", route);
route();
