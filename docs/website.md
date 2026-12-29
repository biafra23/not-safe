# The website

`website/` is the page that explains Notsafe, meant for `not-safe.eth`. The wallet itself is a
separate site at `app.not-safe.eth`.

- **No build step.** The folder is the site: upload it as it is, with `index.html` as the index
  document. All links to its own files are relative, so it works at the root of a host, below
  `/bzz/<reference>/` and on GitHub Pages.
- **Nothing from other servers.** The content security policy in `index.html` blocks it. Keep
  fonts and images in the folder.
- **To look at it:** `npx serve website`, or any other static file server.
- **The font** is Vend Sans (SIL Open Font License 1.1, `fonts/vend-sans-OFL.txt`), the file
  `files/vend-sans-latin-wght-normal.woff2` of the npm package `@fontsource-variable/vend-sans`
  5.3.1, unchanged.
- **It describes the release build** at `app.not-safe.eth`, not this branch: that build has the name
  Notsafe and signs on mainnet, which `eternalsafe` does not do yet.
- **Keep the limits true.** Apart from that, "Before you rely on it" repeats facts from
  `docs/mainnet-from-swarm.md` and the README's "Limits". When the wallet changes there, change them here too. The
  ages of prices come from `src/services/ethswarm/prices.ts`. What it says about Myotis comes from the README and the releases page of https://github.com/VesperBats/myotis.
- **Set the version** in `index.html` (`<meta name="version">`) for every upload: the feedback link
  names it. The link fills in the fields of `.github/ISSUE_TEMPLATE/feedback.yml` by their ids.
  Uploaded copies of the page keep their link, so the ids must not change.
