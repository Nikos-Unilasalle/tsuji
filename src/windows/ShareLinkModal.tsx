import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { packProject } from "../shared/graph/packProject";
import { deserializeProject, saveTextAs } from "../shared/graph/storage";
import type { Project } from "../shared/graph/types";
import { downloadProject, linkOptions, LinkError, megabytes, playAddress, resolveLink } from "../shared/sharedProject";
import "./share-link-modal.css";

interface ShareLinkModalProps {
  project: Project;
  filename: string;
  /** Asks for the project's folder, where a browser finds the files it has lost. */
  onChooseFolder: () => Promise<void>;
  onClose: () => void;
}

type Check = { state: "idle" | "checking" } | { state: "ready"; address: string; size: number } | { state: "wrong"; why: string };

const DRIVE = Boolean(import.meta.env.VITE_GOOGLE_DRIVE_KEY);

/**
 * From a project to an address anyone can open it at, in three steps: one file with everything in it, put by its author
 * on a drive of theirs, and that drive's sharing link turned into a tsuji.xyz one — tried before it is given.
 */
export function ShareLinkModal({ project, filename, onChooseFolder, onClose }: ShareLinkModalProps) {
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<{ name: string; size: number; files: number; missing: string[] } | null>(null);
  const [problem, setProblem] = useState("");
  const [link, setLink] = useState("");
  const [check, setCheck] = useState<Check>({ state: "idle" });
  const [copied, setCopied] = useState(false);
  const name = useMemo(() => `${filename.replace(/\.(tsuji|json|ovm)$/i, "").replace(/[^\w.-]+/g, "_") || "project"}_shared.tsuji`, [filename]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const save = async () => {
    setSaving(true);
    setProblem("");
    try {
      const packed = await packProject(project);
      const as = await saveTextAs(packed.text, name);
      if (as) setSaved({ name: as, size: new Blob([packed.text]).size, files: packed.files, missing: packed.missing });
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  // Tried the way a visitor's browser will: what works here works there.
  useEffect(() => {
    setCopied(false);
    if (!link.trim()) {
      setCheck({ state: "idle" });
      return;
    }
    const stop = new AbortController();
    setCheck({ state: "checking" });
    const wait = setTimeout(() => {
      void (async () => {
        try {
          const text = await downloadProject(resolveLink(link, linkOptions()), undefined, stop.signal);
          try {
            deserializeProject(text);
          } catch {
            throw new LinkError("This file is not a Tsuji project");
          }
          if (!stop.signal.aborted) setCheck({ state: "ready", address: playAddress(link), size: text.length });
        } catch (e) {
          if (!stop.signal.aborted) setCheck({ state: "wrong", why: (e as Error).message });
        }
      })();
    }, 400);
    return () => {
      clearTimeout(wait);
      stop.abort();
    };
  }, [link]);

  const copy = (address: string) =>
    void navigator.clipboard?.writeText(address).then(
      () => setCopied(true),
      // Refused: the address is on screen, to be selected.
      () => {},
    );

  return createPortal(
    <div className="share-link-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="share-link" role="dialog" aria-label="Share a Link">
        <button type="button" className="share-link-close" aria-label="Close" onClick={onClose}>
          ×
        </button>
        <h2>Share a Link</h2>
        <p className="share-link-intro">Whoever has the link opens your project in a browser, full window, with nothing to install.</p>

        <ol>
          <li>
            <h3>Save one file with everything in it</h3>
            <p>The canvas on screen, with its models, pictures and sounds.</p>
            <button type="button" className="share-link-button" disabled={saving} onClick={() => void save()}>
              {saving ? "Packing…" : saved ? "Save it again" : "Save the file"}
            </button>
            {problem && <p className="share-link-wrong">{problem}</p>}
            {saved && (
              <p className="share-link-good">
                {saved.name}, {megabytes(saved.size)}
                {saved.files > 0 ? `, ${saved.files} ${saved.files === 1 ? "file" : "files"} inside` : ""}
              </p>
            )}
            {saved && saved.missing.length > 0 && (
              <p className="share-link-wrong">
                Not found, and so left out: {saved.missing.slice(0, 5).join(", ")}
                {saved.missing.length > 5 ? ` and ${saved.missing.length - 5} more` : ""}.{" "}
                <button type="button" className="share-link-text-button" onClick={() => void onChooseFolder()}>
                  Choose the folder they are in
                </button>
                , then save again.
              </p>
            )}
          </li>
          <li>
            <h3>Put it on your drive</h3>
            <p>
              {DRIVE ? "Dropbox, Google Drive, GitHub or Hugging Face" : "Dropbox, GitHub or Hugging Face"}, open to anyone who has the link. {DRIVE ? "OneDrive does" : "Google Drive and OneDrive do"} not
              let a web page read their files.
            </p>
          </li>
          <li>
            <h3>Paste its sharing link</h3>
            <input type="url" spellCheck={false} placeholder="https://www.dropbox.com/scl/fi/…" value={link} onChange={(e) => setLink(e.target.value)} />
            {check.state === "checking" && <p>Trying it…</p>}
            {check.state === "wrong" && <p className="share-link-wrong">{check.why}</p>}
            {check.state === "ready" && (
              <>
                <p className="share-link-good">It works ({megabytes(check.size)}). This is the link to give:</p>
                <input className="share-link-address" readOnly value={check.address} onFocus={(e) => e.target.select()} />
                <div className="share-link-actions">
                  <button type="button" className="share-link-button" onClick={() => copy(check.address)}>
                    {copied ? "Copied" : "Copy the link"}
                  </button>
                  <a className="share-link-button share-link-second" href={check.address} target="_blank" rel="noreferrer">
                    Open it
                  </a>
                </div>
              </>
            )}
          </li>
        </ol>
        <p className="share-link-note">To change the project later, replace the file on your drive: the link stays the same. Anyone who has the link can also open the file in Tsuji and see how it is made.</p>
      </div>
    </div>,
    document.body,
  );
}
