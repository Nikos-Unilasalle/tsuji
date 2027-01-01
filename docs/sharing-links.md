# Sharing a project by a link

Any project can be opened by anyone at `https://tsuji.xyz/#/play/<sharing link>`: a game, an animation, a 2D picture, a song. The site keeps nothing. The visitor's browser reads the file straight from the author's drive.

## For authors: Share → Share a Link

1. **Save one file with everything in it.** The canvas on screen, with its models, pictures and sounds inside the `.tsuji`. The other canvases stay out, unless the canvas has a *Go To Canvas*. The paths of your disk are not in it.
2. **Put it on your drive**, open to anyone who has the link.
3. **Paste the sharing link.** Tsuji tries it and gives the address to send.

Replacing the file on the drive changes the project for everyone; the link stays the same.

What a visitor sees: the Render node's view, or the 2D Render when nothing is wired into Render, or the Music Viewer when it is shown. The timeline goes round when the Render node has one. With no Camera, the view is the default one and can be turned with the mouse: add a Camera to choose it.

| Host | Works |
|---|---|
| Dropbox | yes, with the sharing link as it is copied (a file, not a folder) |
| GitHub | yes, with the address of the file's page or of its raw version, in a public repository |
| Hugging Face | yes |
| Google Drive | only once the site has a key, see below |
| OneDrive, GitLab, Codeberg | no, they do not let other sites read their files |
| Any other address | when its server sends `Access-Control-Allow-Origin` |

## For the site: turning Google Drive on

Google Drive lets a web page read shared files through its API only, with a key.

1. In the Google Cloud console, make a project and enable the **Google Drive API**.
2. Create an **API key**. Limit it to the site `https://tsuji.xyz/*`, and to the Google Drive API.
3. In the GitHub repository: Settings → Secrets and variables → Actions → **Variables**, add `GOOGLE_DRIVE_KEY`. The next publication uses it.

Such a key is visible to visitors by nature. What protects it is the two limits of step 2.

## In the code

- `src/shared/sharedProject.ts`: addresses, each host's way from a sharing link to the file, and reading it.
- `src/shared/graph/packProject.ts`: one file with everything in it. The files are in `files`, in base64, under `files/<n>/<name>`. Opened in the editor and saved, a project keeps them.
- `src/shared/saveScope.ts`: a shared project has saved games of its own, apart from Tsuji's and from every other.
- `src/windows/PlayWindow.tsx`, `src/windows/ShareLinkModal.tsx`.

**A project must never be able to run code.** It may come from anyone, and the page holds the visitor's autosaved work and fal.ai key. Formulas go through `math/expression.ts`, never through `eval` or `new Function`.
