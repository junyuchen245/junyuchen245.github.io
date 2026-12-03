# junyuchen.me

Personal academic website of Junyu Chen, built with [Jekyll](https://jekyllrb.com) on the
[AcademicPages](https://github.com/academicpages/academicpages.github.io) template and hosted on GitHub Pages.
Live at <https://junyuchen.me>.

## Updating content

Most content lives in small data files, so routine updates do not require touching HTML:

| What | Where | Notes |
|---|---|---|
| News / updates | `_data/news.yml` | Add an entry at the top (`date`, Markdown `text`). The home page shows the first 8 and collapses the rest. |
| Publications | `_data/publications.yml` | Add in year order (the page groups by year in file order). Set `selected: true` to feature it on the home page. Put a thumbnail in `images/pubs/` (JPEG, about 1000 px wide; optional `_full` version for the lightbox). Paste the entry's BibTeX into `bibtex:` to get the copy button. |
| Talks / posters | `_data/talks.yml` | Add at the top. Poster/slide PDFs go in `files/`. A YouTube `video` link shows a thumbnail tile; save the thumbnail as `images/talks/<video id>.jpg` (640×360). |
| Software / project pages | `_data/projects.yml` | Cards on the home page. |
| Bio, education, honors | `_pages/about.html` | Home page. |
| CV | `_pages/cv.html` and `files/Junyu_CV_*.pdf` | Drop the new PDF in `files/` and point `author.cv` in `_config.yml` at it; every CV button reads that setting. |
| Teaching | `_pages/teaching.html` | Courses and lecture materials. |
| Navigation | `_data/navigation.yml` | Masthead links. |
| Profile photo and links | `_config.yml` (`author:`) | Avatar file is `images/junyu_chen.jpg`. |

Pages that use LaTeX need `mathjax: true` in their front matter; MathJax is not loaded otherwise.

## Search and social previews

- `_includes/seo.html` emits Open Graph / Twitter card tags and schema.org `Person` structured data
  (job title, affiliation, ORCID, Scholar, GitHub, ...). Update it when the title or affiliation changes.
- The default link-preview image is `images/social-card.png` (1200×630, set by `og_image` in `_config.yml`);
  a page can override it with `header.image`.
- Analytics: one Google Analytics 4 tag (`analytics.ga4_id` in `_config.yml`; blank in `_config.dev.yml`).

## Interactive demos

`/demos/` is a hub of in-browser demos of my papers; each demo runs a small ONNX model with ONNX Runtime Web.

| Piece | Where |
|---|---|
| Demo list (cards, papers, thumbnails) | `_data/demos.yml` |
| The story that orders the demos (chapters, questions, bridge text; drives the hub and "Continue the story") | `_data/demo_story.yml` |
| Hub page | `_pages/demos/index.html` |
| Breadcrumb + step chip, source papers, "Continue the story" footer | `_includes/demo-nav.html`; hub card: `_includes/demo-card.html` |
| Shared JS helpers (ORT setup, loading, painting, colormaps, RNG) | `assets/js/demos/common.js` |
| Shared registration helpers (warping, scaling and squaring, Jacobians incl. digital-diffeomorphism check, Dice) | `assets/js/demos/regkit.js` |
| Registration demo (MIR HyperVFA-SPR) | `_pages/demos/registration.html`, `assets/js/demos/registration.js`, `assets/demos/registration/` |
| Fuzzy-clustering SPECT segmentation | `_pages/demos/fuzzy-segmentation.html`, `assets/js/demos/fuzzy-segmentation.js`, `assets/demos/fuzzy-segmentation/` |
| MIR model arena (6 MIR models side by side; reuses the registration demo's samples) | `_pages/demos/mir-arena.html`, `assets/js/demos/mir-arena.js`, `assets/demos/mir-arena/` |
| Transformation explorer (displacement vs. SVF; no model) | `_pages/demos/transformations.html`, `assets/js/demos/transformations.js`, `assets/demos/transformations/` |
| Registration -> segmentation uncertainty (2D TransMorph + MC dropout via hashed seeds + uncertainty head; ACDC slices, CC BY-NC-SA) | `_pages/demos/uncertainty.html`, `assets/js/demos/uncertainty.js`, `assets/demos/uncertainty/` (training/eval: `../GitHub_IO_playground/unc/`) |
| Deformable cross-attention (2D DWin-TransMorph, block offsets vs. predicted flow, zero-offset ablation) | `_pages/demos/deformable-attention.html`, `assets/js/demos/deformable-attention.js`, `assets/demos/deformable-attention/` (training/analysis: `../GitHub_IO_playground/dca/`) |
| Multi-modal similarity (7 MIR losses ported to JS, landscapes, affine race; no model) | `_pages/demos/multimodal.html`, `assets/js/demos/simkit.js` (losses + affine optimizer), `assets/js/demos/multimodal.js`, `assets/js/demos/multimodal-worker.js`, `assets/demos/multimodal/` |

Each `assets/demos/<id>/` holds `models/` (ONNX + JSON metadata the page reads), `samples/` (images + `manifest.json`) and
`thumb.jpg` (hub card). Training/export scripts live outside this repo in `../GitHub_IO_playground/` (registration:
`train_web_hypervfa.py`, `export_web_models.py`; segmentation: `fcm/simulate_spect.py`, `fcm/train_fcm.py`,
`fcm/export_fcm_demo.py`; arena: `arena/train_arena.py`, `arena/export_arena.py`; multi-modal samples and the PyTorch parity/landscape checks: `mm/`). To add a demo: add an entry to `_data/demos.yml` and place its id in a chapter of `_data/demo_story.yml`, a page under `_pages/demos/` that includes
`demo-nav.html` at the top and bottom, its script under `assets/js/demos/`, and its assets under `assets/demos/<id>/`.
`/playground/` redirects to the registration demo.

Script and stylesheet URLs carry `?v={{ site.time | date: '%s' }}`, so every build busts browser caches (GitHub Pages caches assets for 10 minutes); keep that suffix on new `<script>` tags.

## Styling

Theme colours and typography are in `_sass/_variables.scss`; all site-specific components
(publication cards, badges, timelines, news list, buttons, demos) are in `_sass/_custom.scss`.
Small interactive behaviours (theme toggle, news "show all", publication filter, BibTeX copy) are in
`assets/js/site.js`; the animated grid behind the home-page title is `assets/js/hero.js`.

Dark mode: the top of `_sass/_custom.scss` defines the palette as CSS custom properties, with a dark set under
`html[data-theme="dark"]`. An inline script in `_includes/head/custom.html` picks the visitor's saved choice or
their system setting before the page paints, and the masthead button toggles it. Use the palette variables
(`$ink`, `$muted`, `$line`, `$surface`, `$accent`, `var(--card)`, `var(--accent-fill)` for filled buttons) in new
styles and they follow the theme automatically; hard-coded colours need a matching rule in the
"Dark theme" blocks at the end of the file.

## Building locally

GitHub Pages builds the site automatically on push to `master`. To preview locally with Docker:

```bash
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -e JEKYLL_NO_BUNDLER_REQUIRE=true \
  -p 4000:4000 -v "$PWD":/srv/jekyll jekyll/jekyll:pages \
  sh -c "cd /srv/jekyll && jekyll serve --host 0.0.0.0"
```

Then open <http://localhost:4000>.
