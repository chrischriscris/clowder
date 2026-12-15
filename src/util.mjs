import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

export const run = promisify(execFile);

// Where the hub keeps its own files: hub.json, the repo list, the port assignments.
export const HOME = process.env.CLOWDER_HOME || path.join(os.homedir(), ".clowder");

// A folder or repo name as a DNS label.
export function slug(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

export function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

// The last KEY=value in a dotenv file, or undefined when the file or the key is missing.
export function envValue(file, key) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  let value;
  const re = new RegExp(`^(?:export\\s+)?${key.replace(/[^A-Za-z0-9_]/g, "")}\\s*=\\s*(.*)$`);
  for (const line of text.split("\n")) {
    const m = line.match(re);
    if (m) value = m[1].trim().replace(/^["']|["']$/g, "");
  }
  return value;
}

// A port from "3000", "http://localhost:3000" or "postgres://u:p@localhost:5432/db".
export function portIn(value) {
  if (value == null) return null;
  const text = String(value).trim();
  if (/^\d+$/.test(text)) return Number(text);
  try {
    return Number(new URL(text).port) || null;
  } catch {
    return null;
  }
}

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function tildify(p) {
  const home = os.homedir();
  return p === home || p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p;
}
