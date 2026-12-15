// Builds demo.html from demo.src.html: inlines the animated logo for the end card, timed to
// start when the end card does and to play faster than in the README.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const loop = ".hl,.hr,.e{animation:8s infinite both}";
let logo = fs.readFileSync(path.join(here, "../logo-animated-dark.svg"), "utf8");
if (!logo.includes(loop)) throw new Error("the animated logo changed; update build.mjs");
logo = logo.replace(loop, ".hl,.hr,.e{animation:5s 23.2s 1 both}").replace('width="638" height="132"', 'width="520" height="108"');
const html = fs.readFileSync(path.join(here, "demo.src.html"), "utf8").replace("{{ENDLOGO}}", logo);
fs.writeFileSync(path.join(here, "demo.html"), html);
console.log("wrote demo.html");
