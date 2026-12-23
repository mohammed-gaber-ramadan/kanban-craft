// Applies the saved theme before React renders, to avoid a flash of the wrong
// colours. Only the theme preference is stored in localStorage — never anything
// related to authentication.
const pref = localStorage.getItem("tc-theme");
const dark = pref === "dark" || (pref !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
document.documentElement.classList.toggle("dark", dark);
// Optional colour-blind friendly label patterns (a display preference only).
document.documentElement.classList.toggle("cb-labels", localStorage.getItem("tc-colorblind-labels") === "1");
