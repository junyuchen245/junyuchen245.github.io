# junyuchen.me

Personal academic website of Junyu Chen, built with [Jekyll](https://jekyllrb.com) on the
[AcademicPages](https://github.com/academicpages/academicpages.github.io) template and hosted on GitHub Pages.
Live at <https://junyuchen.me>.

## Updating content

Most content lives in small data files, so routine updates do not require touching HTML:

| What | Where | Notes |
|---|---|---|
| News / updates | `_data/news.yml` | Add an entry at the top (`date`, Markdown `text`). The home page shows the first 8 and collapses the rest. |
| Publications | `_data/publications.yml` | Add at the top. Set `selected: true` to feature it on the home page. Put a thumbnail in `images/pubs/` (JPEG, about 1000 px wide). |
| Talks / posters | `_data/talks.yml` | Add at the top. Poster/slide PDFs go in `files/`. |
| Software / project pages | `_data/projects.yml` | Cards on the home page. |
| Bio, education, honors | `_pages/about.html` | Home page. |
| CV | `_pages/cv.html` and `files/Junyu_CV_*.pdf` | Update the PDF link in `_pages/about.html`, `_pages/cv.html`, and `author.cv` in `_config.yml` when the CV is renamed. |
| Teaching | `_pages/teaching.html` | Courses and lecture materials. |
| Navigation | `_data/navigation.yml` | Masthead links. |
| Profile photo and links | `_config.yml` (`author:`) | Avatar file is `images/junyu_chen.jpg`. |

Blog posts are Markdown files in `_posts/`.

## Interactive demos

`/demos/` is a hub of in-browser demos of my papers; each demo runs a small ONNX model with ONNX Runtime Web.

| Piece | Where |
|---|---|
| Demo list (hub cards, "More demos" strip) | `_data/demos.yml` |
| Hub page | `_pages/demos/index.html` |
| Breadcrumb / more-demos include | `_includes/demo-nav.html` |
| Shared JS helpers (ORT setup, loading, painting, colormaps, RNG) | `assets/js/demos/common.js` |
| Shared registration helpers (warping, scaling and squaring, Jacobians incl. digital-diffeomorphism check, Dice) | `assets/js/demos/regkit.js` |
| Registration demo (MIR HyperVFA-SPR) | `_pages/demos/registration.html`, `assets/js/demos/registration.js`, `assets/demos/registration/` |
| Fuzzy-clustering SPECT segmentation | `_pages/demos/fuzzy-segmentation.html`, `assets/js/demos/fuzzy-segmentation.js`, `assets/demos/fuzzy-segmentation/` |
| MIR model arena (6 MIR models side by side; reuses the registration demo's samples) | `_pages/demos/mir-arena.html`, `assets/js/demos/mir-arena.js`, `assets/demos/mir-arena/` |
| Transformation explorer (displacement vs. SVF; no model) | `_pages/demos/transformations.html`, `assets/js/demos/transformations.js`, `assets/demos/transformations/` |

Each `assets/demos/<id>/` holds `models/` (ONNX + JSON metadata the page reads), `samples/` (images + `manifest.json`) and
`thumb.jpg` (hub card). Training/export scripts live outside this repo in `../GitHub_IO_playground/` (registration:
`train_web_hypervfa.py`, `export_web_models.py`; segmentation: `fcm/simulate_spect.py`, `fcm/train_fcm.py`,
`fcm/export_fcm_demo.py`; arena: `arena/train_arena.py`, `arena/export_arena.py`). To add a demo: add an entry to `_data/demos.yml`, a page under `_pages/demos/` that includes
`demo-nav.html` at the top and bottom, its script under `assets/js/demos/`, and its assets under `assets/demos/<id>/`.
`/playground/` redirects to the registration demo.

## Styling

Theme colours and typography are in `_sass/_variables.scss`; all site-specific components
(publication cards, badges, timelines, news list, buttons) are in `_sass/_custom.scss`.
Small interactive behaviours (news "show all", publication filter) are in `assets/js/site.js`.

## Building locally

GitHub Pages builds the site automatically on push to `master`. To preview locally with Docker:

```bash
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -e JEKYLL_NO_BUNDLER_REQUIRE=true \
  -p 4000:4000 -v "$PWD":/srv/jekyll jekyll/jekyll:pages \
  sh -c "cd /srv/jekyll && jekyll serve --host 0.0.0.0"
```

Then open <http://localhost:4000>.
