import { createRequire } from "node:module";
import { beforeAll, describe, expect, it } from "vitest";

// public/sw.js is a classic script (it runs in the browser's worker scope). Its
// pure routing helpers are exported for Node only so they can be tested here.
type SW = {
  shellFor(url: URL): { key: string; id: string | null } | null;
  swapId(text: string, from: string, to: string): string;
  discoverAssets(html: string): string[];
  isDataRequest(request: { headers: Headers }, url: URL): boolean;
  cacheablePage(response: Response): boolean;
  PLACEHOLDER_ID: string;
  SHELL_KEYS: string[];
};
let sw: SW;

beforeAll(() => {
  (globalThis as unknown as { self: unknown }).self = {
    addEventListener() {},
    location: { origin: "https://paxflow.test" },
    skipWaiting() {},
    clients: { claim() {} },
  };
  sw = createRequire(import.meta.url)("../../public/sw.js") as SW;
});

const u = (path: string) => new URL(path, "https://paxflow.test");
const ID = "8952bda3-5c7b-441e-b555-27379427bd6f";

describe("which cached shell serves which URL (the four offline findings)", () => {
  it("a crossing page of ANY id is served from the one crossing shell, with that id put back", () => {
    const shell = sw.shellFor(u(`/crossings/${ID}`));
    expect(shell).toEqual({ key: `/crossings/${sw.PLACEHOLDER_ID}`, id: ID });
    expect(sw.shellFor(u("/crossings/f3be3335-1111-4222-8333-444455556666"))?.key).toBe(shell?.key);
  });

  it("the new-crossing page of ANY vessel uses one shell (a BIRD never opened online works)", () => {
    expect(sw.shellFor(u(`/crossings/new?vessel=${ID}`))).toEqual({
      key: `/crossings/new?vessel=${sw.PLACEHOLDER_ID}`,
      id: ID,
    });
  });

  it("/crossings/new is NOT mistaken for a crossing id", () => {
    expect(sw.shellFor(u("/crossings/new"))).toBeNull();
  });

  it("Home, History and Profile have their own shells, no id involved", () => {
    for (const p of ["/", "/history", "/profile"]) expect(sw.shellFor(u(p))).toEqual({ key: p, id: null });
  });

  it("anything else (admin screens, junk) has no shell — it gets the offline notice, never another screen", () => {
    for (const p of ["/admin", "/super-admin", "/crossings/not-a-uuid", "/crossings/abc/def", "/login"]) {
      expect(sw.shellFor(u(p))).toBeNull();
    }
  });

  it("refuses odd characters in the vessel parameter instead of injecting them into a stored page", () => {
    expect(sw.shellFor(u("/crossings/new?vessel=%22%3E%3Cscript%3E"))).toBeNull();
  });

  it("every stored shell key maps back to its own shell pattern", () => {
    for (const key of sw.SHELL_KEYS) expect(sw.shellFor(new URL(key, "https://paxflow.test"))).not.toBeNull();
  });
});

describe("swapping ids in a stored page", () => {
  it("replaces every occurrence (URL, params and payload all agree afterwards)", () => {
    const html = `<a href="/crossings/${sw.PLACEHOLDER_ID}">{"id":"${sw.PLACEHOLDER_ID}","u":"/crossings/${sw.PLACEHOLDER_ID}"}`;
    const out = sw.swapId(html, sw.PLACEHOLDER_ID, ID);
    expect(out).not.toContain(sw.PLACEHOLDER_ID);
    expect(out.split(ID)).toHaveLength(4);
  });
  it("round-trips: real -> placeholder -> real", () => {
    const page = `x ${ID} y ${ID}`;
    expect(sw.swapId(sw.swapId(page, ID, sw.PLACEHOLDER_ID), sw.PLACEHOLDER_ID, ID)).toBe(page);
  });
});

describe("requests are only ever answered with their own kind", () => {
  it("Next's data requests are recognised (they must never come from the page cache)", () => {
    expect(sw.isDataRequest({ headers: new Headers({ RSC: "1" }) }, u("/crossings/x"))).toBe(true);
    expect(sw.isDataRequest({ headers: new Headers({ "Next-Router-Prefetch": "1" }) }, u("/"))).toBe(true);
    expect(sw.isDataRequest({ headers: new Headers() }, u("/crossings/x?_rsc=abc"))).toBe(true);
    expect(sw.isDataRequest({ headers: new Headers() }, u("/crossings/x"))).toBe(false);
  });

  it("only a real successful HTML page is cacheable — never a redirect to /login, an error, or a script", () => {
    const page = (init: ResponseInit & { url?: string }, type = "text/html; charset=utf-8") => {
      const r = new Response("<html></html>", { ...init, headers: { "content-type": type } });
      Object.defineProperty(r, "type", { value: "basic" });
      return r;
    };
    expect(sw.cacheablePage(page({ status: 200 }))).toBe(true);
    expect(sw.cacheablePage(page({ status: 500 }))).toBe(false);
    expect(sw.cacheablePage(page({ status: 200 }, "application/javascript"))).toBe(false);
    expect(sw.cacheablePage(page({ status: 200 }, "text/x-component"))).toBe(false);
    const redirected = page({ status: 200 });
    Object.defineProperty(redirected, "redirected", { value: true });
    expect(sw.cacheablePage(redirected)).toBe(false);
  });

  it("finds the scripts, styles and fonts a stored page needs", () => {
    const html =
      '<script src="/_next/static/immutable/chunks/a1.js" async></script><link rel="stylesheet" href="/_next/static/immutable/chunks/b2.css">' +
      'self.__next_f.push([1,"[\\"/_next/static/immutable/chunks/c3.js\\"]"]) <img src="/icons/x.png"> /_next/static/media/f.woff2';
    expect(sw.discoverAssets(html).sort()).toEqual([
      "/_next/static/immutable/chunks/a1.js",
      "/_next/static/immutable/chunks/b2.css",
      "/_next/static/immutable/chunks/c3.js",
      "/_next/static/media/f.woff2",
    ]);
  });
});
