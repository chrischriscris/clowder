import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { connectHost, declaredPort, listeners, owningCheckout } from "../src/discover.mjs";
import { allowFraming, dropsOrigin, parseHost, shareCookie } from "../src/hub.mjs";
import { repoNames } from "../src/repo.mjs";
import { portIn, slug } from "../src/util.mjs";

test("hosts map to the hub, a main checkout or a worktree", () => {
  expect(parseHost("clowder.localhost")).toEqual({ hub: true });
  expect(parseHost("localhost:8700")).toEqual({ hub: true });
  expect(parseHost("[::1]:80")).toEqual({ hub: true });
  expect(parseHost("shop.localhost")).toEqual({ repo: "shop", instance: "main" });
  expect(parseHost("Fix-UI.shop.localhost:8700")).toEqual({ repo: "shop", instance: "fix-ui" });
  expect(parseHost("a.b.shop.localhost")).toBeNull();
  expect(parseHost("shop.example.com")).toBeNull();
  expect(parseHost("sh_op.localhost")).toBeNull();
});

test("repo names are DNS labels, unique, and never the hub's own", () => {
  const names = repoNames(["/a/My Shop", "/b/my-shop", "/c/clowder", "/d/site.git"]);
  expect([...names.values()]).toEqual(["my-shop", "my-shop-2", "clowder-repo", "site"]);
  expect(slug("feat/Login__flow")).toBe("feat-login-flow");
});

test("shared cookies keep their own Domain and __Host- cookies", () => {
  expect(shareCookie("a=1; Path=/", "shop")).toBe("a=1; Path=/; Domain=shop.localhost");
  expect(shareCookie("a=1; Domain=x.test", "shop")).toBe("a=1; Domain=x.test");
  expect(shareCookie("__Host-a=1; Path=/; Secure", "shop")).toBe("__Host-a=1; Path=/; Secure");
});

test("Origin is dropped only for Next's dev endpoints and only for the hub's own pages", () => {
  const own = (o) => o === "http://a.shop.localhost";
  expect(dropsOrigin("/_next/webpack-hmr", "http://a.shop.localhost", own)).toBe(true);
  expect(dropsOrigin("/__nextjs_restart_dev", "http://evil.example", own)).toBe(false);
  expect(dropsOrigin("/api/data", "http://a.shop.localhost", own)).toBe(false);
});

test("framing is allowed only for the repo's own switcher frames", () => {
  const headers = () => ({ "x-frame-options": "DENY", "content-security-policy": "default-src 'self'; frame-ancestors 'none'" });
  const framed = { "sec-fetch-dest": "iframe", referer: "http://a.shop.localhost/x" };
  let out = headers();
  allowFraming(out, framed, "shop");
  expect(out).toEqual({ "content-security-policy": "default-src 'self'" });
  for (const req of [{ ...framed, referer: "http://a.other.localhost/" }, { ...framed, referer: "https://evil.com/" }, { referer: framed.referer }, { "sec-fetch-dest": "iframe" }]) {
    out = headers();
    allowFraming(out, req, "shop");
    expect(out).toEqual(headers());
  }
  out = { "content-security-policy": "frame-ancestors 'self'" };
  allowFraming(out, framed, "shop");
  expect(out).toEqual({});
});

test("ports from numbers, URLs and dotenv files", () => {
  expect(portIn("3000")).toBe(3000);
  expect(portIn("http://localhost:3005/")).toBe(3005);
  expect(portIn("postgres://u:p@127.0.0.1:5433/db")).toBe(5433);
  expect(portIn("http://localhost/")).toBeNull();

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clowder-unit-"));
  fs.writeFileSync(path.join(dir, ".env.local"), 'APP_URL="http://localhost:3004"\n');
  expect(declaredPort(undefined, dir)).toBeUndefined();
  expect(declaredPort({ env: ".env.local", key: "APP_URL" }, dir)).toBe(3004);
  expect(declaredPort({ env: ".env.missing", key: "APP_URL" }, dir)).toBeNull();
  expect(declaredPort({ env: ".env.local", key: "OTHER", default: 3000 }, dir)).toBe(3000);
  fs.rmSync(dir, { recursive: true });
});

test("a folder belongs to the deepest worktree containing it", () => {
  const trees = ["/r", "/r/.worktrees/a", "/r2"];
  expect(owningCheckout("/r/.worktrees/a/src", trees)).toBe("/r/.worktrees/a");
  expect(owningCheckout("/r/src", trees)).toBe("/r");
  expect(owningCheckout("/r2x", trees)).toBeNull();
  expect(connectHost([{ host: "::1" }])).toBe("::1");
  expect(connectHost([{ host: "::1" }, { host: "127.0.0.1" }])).toBe("127.0.0.1");
  expect(connectHost([{ host: "*" }])).toBe("127.0.0.1");
});

test("the listening sockets leave out clowder's own process", async () => {
  const server = http.createServer().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const { port } = server.address();
  const list = await listeners({ maxAge: 0 });
  server.close();
  expect(list.some((s) => s.port === port)).toBe(false);
});
