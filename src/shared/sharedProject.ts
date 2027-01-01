/**
 * A project played from a link: a game, an animation, any .tsuji: `#/play/<sharing link>`.
 *
 * The site has no server, so the player's browser reads the file straight from where its author put it. That only works
 * with hosts that let other sites read them, and a sharing link usually leads to a page about the file rather than to the
 * file: each host we know has its own way from one to the other.
 */

export const SITE = "https://tsuji.xyz/";

export interface ProjectLink {
  /** Where the file itself is read from. */
  url: string;
  /** What it is known by in the saved games: the same file keeps it, however the link is written. */
  identity: string;
  /** Who keeps the file, as shown to the player. */
  host: string;
  /** Where to ask for the file's name, when the link does not tell it. */
  nameUrl?: string;
}

/** Something wrong with a link, said so that its author knows what to do. */
export class LinkError extends Error {}

export type Played = { kind: "demo"; file: string } | { kind: "link"; link: string };

/** What an address asks to play: a demo by its file name, or a sharing link, as it was copied or percent-encoded. */
export function playedProject(hash: string): Played | null {
  const rest = hash.match(/^#\/play\/(.+)$/s)?.[1];
  if (!rest) return null;
  if (/^https?:\/\//i.test(rest)) return { kind: "link", link: rest };
  let plain = rest;
  try {
    plain = decodeURIComponent(rest);
  } catch {
    // A lone "%": taken as it is written.
  }
  if (/^https?:\/\//i.test(plain)) return { kind: "link", link: plain };
  return /^[\w.-]+\.tsuji$/.test(plain) ? { kind: "demo", file: plain } : null;
}

/** The address to give to players. */
export const playAddress = (link: string, base = SITE): string => `${base}#/play/${new URL(link.trim()).href}`;

const is = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

interface Options {
  /** A browser key for the Google Drive API, limited to this site; without one, Drive files cannot be read. */
  driveKey?: string;
  /** Also plain http on this machine, for working on the site. */
  local?: boolean;
}

/** From a sharing link to the file itself. Throws a LinkError for what cannot work. */
export function resolveLink(link: string, { driveKey = "", local = false }: Options = {}): ProjectLink {
  let u: URL;
  try {
    u = new URL(link.trim());
  } catch {
    throw new LinkError("This is not a link");
  }
  const host = u.hostname.toLowerCase();
  const here = local && u.protocol === "http:" && (host === "localhost" || host === "127.0.0.1");
  if (u.protocol !== "https:" && !here) throw new LinkError("The link must begin with https://");
  const at = (name: string, url: URL, identity = url.hostname + url.pathname): ProjectLink => ({ url: url.href, identity, host: name });
  const moved = (hostname: string, pathname = u.pathname) => {
    const to = new URL(u.href);
    to.hostname = hostname;
    to.pathname = pathname;
    to.hash = "";
    return to;
  };

  if (is(host, "dropbox.com") || is(host, "dropboxusercontent.com")) {
    if (/^\/(scl\/fo|sh)\//.test(u.pathname)) throw new LinkError("This Dropbox link leads to a folder. Share the .tsuji file itself");
    if (is(host, "dropboxusercontent.com")) return at("Dropbox", u);
    const to = moved("dl.dropboxusercontent.com");
    to.searchParams.delete("dl");
    to.searchParams.delete("raw");
    return at("Dropbox", to);
  }
  if (host === "github.com") {
    const m = u.pathname.match(/^\/([^/]+\/[^/]+)\/(?:blob|raw)\/(.+)$/);
    if (!m) throw new LinkError("Open the .tsuji file on GitHub and copy the address of that page");
    const to = moved("raw.githubusercontent.com", `/${m[1]}/${m[2]}`);
    to.search = "";
    return at("GitHub", to);
  }
  if (host === "raw.githubusercontent.com") return at("GitHub", u);
  if (host === "huggingface.co") return at("Hugging Face", moved(host, u.pathname.replace("/blob/", "/resolve/")));
  if (host === "drive.google.com" || host === "docs.google.com" || host === "drive.usercontent.google.com") {
    if (/\/folders\//.test(u.pathname)) throw new LinkError("This Google Drive link leads to a folder. Share the .tsuji file itself");
    const id = u.pathname.match(/\/d\/([\w-]+)/)?.[1] ?? u.searchParams.get("id");
    if (!id || !/^[\w-]+$/.test(id)) throw new LinkError("This Google Drive link does not lead to a file");
    if (!driveKey) throw new LinkError("Google Drive does not let other sites read its files. Put the project on Dropbox or GitHub instead");
    const file = `https://www.googleapis.com/drive/v3/files/${id}`;
    const key = `key=${encodeURIComponent(driveKey)}`;
    return { ...at("Google Drive", new URL(`${file}?alt=media&${key}`), `drive:${id}`), nameUrl: `${file}?fields=name&${key}` };
  }
  if (host === "1drv.ms" || is(host, "onedrive.live.com") || is(host, "sharepoint.com")) {
    throw new LinkError("OneDrive does not let other sites read its files. Put the project on Dropbox or GitHub instead");
  }
  return at(host, u);
}

export const linkOptions = (): Options => ({ driveKey: String(import.meta.env?.VITE_GOOGLE_DRIVE_KEY ?? ""), local: Boolean(import.meta.env?.DEV) });

/** Far more than a project weighs; short of what would take the page down. */
const MOST = 400e6;

/** Reads the file. `onProgress` hears how much came in, and out of how much when the host says so. */
export async function downloadProject(from: ProjectLink, onProgress?: (loaded: number, total: number | null) => void, signal?: AbortSignal): Promise<string> {
  let res: Response;
  try {
    res = await fetch(from.url, { credentials: "omit", signal });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new LinkError(`${from.host} could not be read: there is no connection, or it does not let other sites read its files`);
  }
  if (res.status === 404 || res.status === 410) throw new LinkError(`There is no such file on ${from.host}, or it is no longer shared`);
  if (res.status === 401 || res.status === 403) throw new LinkError(`${from.host} refused: the file must be open to anyone who has the link`);
  if (res.status === 429) throw new LinkError(`${from.host} says this file was asked for too often. Try again later`);
  if (!res.ok) throw new LinkError(`${from.host} answered ${res.status}`);

  const total = res.headers.get("content-encoding") ? null : Number(res.headers.get("content-length")) || null;
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let loaded = 0;
  const reader = res.body?.getReader();
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value as Uint8Array<ArrayBuffer>);
      loaded += value.length;
      if (loaded > MOST) {
        void reader.cancel();
        throw new LinkError("This file is too big to be opened here");
      }
      onProgress?.(loaded, total && total >= loaded ? total : null);
    }
  }
  const text = reader ? await new Blob(parts).text() : await res.text();
  if (/^\s*</.test(text.slice(0, 200))) throw new LinkError("The link leads to a page, not to the .tsuji file itself");
  if (!/^\s*\{/.test(text.slice(0, 200))) throw new LinkError("This file is not a Tsuji project");
  return text;
}

/** A file's name as a title: "my_game_shared.tsuji" is "my game". Empty for what is not a project's. */
const titleOf = (name: string): string =>
  /\.(tsuji|json|ovm)$/i.test(name) ? name.replace(/\.\w+$/, "").replace(/[_-]+/g, " ").trim().replace(/ shared$/, "") : "";

/** What to call it while it loads: the file's own name, where the link tells it. */
export function projectTitle(link: string): string {
  try {
    return titleOf(decodeURIComponent(new URL(link).pathname.split("/").pop() ?? ""));
  } catch {
    return "";
  }
}

/** The same, asked of the host. Empty when it does not say: a project opens just as well without a title. */
export async function askTitle(from: ProjectLink, signal?: AbortSignal): Promise<string> {
  if (!from.nameUrl) return "";
  try {
    const res = await fetch(from.nameUrl, { credentials: "omit", signal });
    return res.ok ? titleOf(String(((await res.json()) as { name?: unknown }).name ?? "")) : "";
  } catch {
    return "";
  }
}

export const megabytes = (bytes: number): string => (bytes < 1e5 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`);
