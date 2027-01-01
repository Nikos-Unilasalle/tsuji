import { afterEach, describe, expect, it, vi } from "vitest";
import { askTitle, downloadProject, playAddress, playedProject, projectTitle, resolveLink } from "./sharedProject";

const DROPBOX = "https://www.dropbox.com/scl/fi/ab12/my_game.tsuji?rlkey=k3y&st=zz&dl=0";

describe("an address to play", () => {
  it("names a demo, or carries a sharing link as it was copied or encoded", () => {
    expect(playedProject("#/play/demo_game_island.tsuji")).toEqual({ kind: "demo", file: "demo_game_island.tsuji" });
    expect(playedProject(`#/play/${DROPBOX}`)).toEqual({ kind: "link", link: DROPBOX });
    expect(playedProject(`#/play/${encodeURIComponent(DROPBOX)}`)).toEqual({ kind: "link", link: DROPBOX });
    for (const bad of ["", "#/play/", "#/play/../secret.tsuji", "#/play/a%2Fb.tsuji", "#/play/javascript:alert(1)", "#/play/%", "#/output"]) expect(playedProject(bad), bad).toBeNull();
  });

  it("is made from a link, and leads back to it", () => {
    const address = playAddress(`  ${DROPBOX} `);
    expect(address).toBe(`https://tsuji.xyz/#/play/${DROPBOX}`);
    expect(playedProject(new URL(address).hash)).toEqual({ kind: "link", link: DROPBOX });
    const spaced = playAddress("https://example.org/my game.tsuji");
    expect(playedProject(new URL(spaced).hash)).toEqual({ kind: "link", link: "https://example.org/my%20game.tsuji" });
    expect(projectTitle("https://example.org/my%20first_game.tsuji")).toBe("my first game");
    expect(projectTitle("https://drive.google.com/file/d/1aB/view")).toBe("");
  });
});

describe("from a sharing link to the file", () => {
  it("knows the way of each drive", () => {
    const dropbox = resolveLink(DROPBOX);
    expect(dropbox).toMatchObject({ host: "Dropbox", url: "https://dl.dropboxusercontent.com/scl/fi/ab12/my_game.tsuji?rlkey=k3y&st=zz" });
    // The same file, shared again: the saved games are still there.
    expect(resolveLink(DROPBOX.replace("st=zz", "st=yy").replace("dl=0", "dl=1")).identity).toBe(dropbox.identity);
    expect(resolveLink("https://github.com/me/games/blob/main/a/b.tsuji").url).toBe("https://raw.githubusercontent.com/me/games/main/a/b.tsuji");
    expect(resolveLink("https://huggingface.co/datasets/me/g/blob/main/b.tsuji").url).toBe("https://huggingface.co/datasets/me/g/resolve/main/b.tsuji");
    expect(resolveLink("https://example.org/b.tsuji")).toEqual({ url: "https://example.org/b.tsuji", identity: "example.org/b.tsuji", host: "example.org" });
  });

  it("reads Google Drive through its API, once the site has a key", () => {
    for (const link of ["https://drive.google.com/file/d/1a-B_c/view?usp=sharing", "https://drive.google.com/open?id=1a-B_c", "https://drive.google.com/uc?export=download&id=1a-B_c"]) {
      expect(resolveLink(link, { driveKey: "K" })).toEqual({ url: "https://www.googleapis.com/drive/v3/files/1a-B_c?alt=media&key=K", identity: "drive:1a-B_c", host: "Google Drive", nameUrl: "https://www.googleapis.com/drive/v3/files/1a-B_c?fields=name&key=K" });
      expect(() => resolveLink(link)).toThrow(/Dropbox or GitHub/);
    }
  });

  it("says what is wrong with the others", () => {
    for (const [link, why] of [
      ["hello", /not a link/],
      ["http://example.org/a.tsuji", /https/],
      ["javascript:alert(1)", /https/],
      ["https://www.dropbox.com/scl/fo/ab/cd?rlkey=x", /folder/],
      ["https://drive.google.com/drive/folders/1abc", /folder/],
      ["https://1drv.ms/u/s!abc", /OneDrive/],
      ["https://github.com/me/games", /page/],
    ] as const) expect(() => resolveLink(link, { driveKey: "K" }), link).toThrow(why);
    expect(() => resolveLink("http://localhost:1/a.tsuji")).toThrow();
    expect(resolveLink("http://localhost:1/a.tsuji", { local: true }).host).toBe("localhost");
    // Names that only look like one we know are read as any other site.
    expect(resolveLink("https://notdropbox.com/scl/fi/a.tsuji").host).toBe("notdropbox.com");
  });
});

describe("reading the file", () => {
  afterEach(() => vi.unstubAllGlobals());
  const from = { url: "https://x.org/a.tsuji", identity: "x", host: "x.org" };
  const answer = (body: string, init?: ResponseInit) => {
    const fetched = vi.fn(async () => new Response(body, init));
    vi.stubGlobal("fetch", fetched);
    return fetched;
  };

  it("hands back the text, and says how far it is", async () => {
    const fetched = answer('{"canvases":[]}', { headers: { "content-length": "15" } });
    const heard: unknown[] = [];
    expect(await downloadProject(from, (...p) => heard.push(p))).toBe('{"canvases":[]}');
    expect(heard).toEqual([[15, 15]]);
    // Never with who the visitor is signed in as.
    expect(fetched).toHaveBeenCalledWith(from.url, expect.objectContaining({ credentials: "omit" }));
  });

  it("asks for the name a link does not tell, and does without", async () => {
    const drive = { ...from, nameUrl: "https://x.org/name" };
    answer('{"name":"night_gallery_shared.tsuji"}');
    expect(await askTitle(drive)).toBe("night gallery");
    answer('{"name":"photo.png"}');
    expect(await askTitle(drive)).toBe("");
    answer("no", { status: 403 });
    expect(await askTitle(drive)).toBe("");
    vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("Failed to fetch")));
    expect(await askTitle(drive)).toBe("");
    const fetched = answer("{}");
    expect(await askTitle(from)).toBe("");
    expect(fetched).not.toHaveBeenCalled();
  });

  it("explains each refusal", async () => {
    for (const [status, why] of [[404, /no such file/], [403, /anyone who has the link/], [429, /too often/], [500, /500/]] as const) {
      answer("", { status });
      await expect(downloadProject(from)).rejects.toThrow(why);
    }
    answer("<!DOCTYPE html><html>");
    await expect(downloadProject(from)).rejects.toThrow(/leads to a page/);
    answer("PK..");
    await expect(downloadProject(from)).rejects.toThrow(/not a Tsuji project/);
    vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("Failed to fetch")));
    await expect(downloadProject(from)).rejects.toThrow(/does not let other sites read/);
  });
});
