# Trade Dimensions Operations — Store Matching Automation Engine

JavaScript version of the Streamlit app. It runs entirely in the browser: no server, no Python,
and the uploaded workbooks never leave your computer.

## Host on GitHub Pages
1. Create a repository and upload everything in this folder (`index.html` must be at the top level).
2. Repository **Settings → Pages**.
3. Source: **Deploy from a branch**; branch `main`, folder `/ (root)`; **Save**.
4. After a minute or two the site is at `https://<your-username>.github.io/<repository>/`.

Do not commit real match files or outputs: they contain user e-mail addresses and store data.

## Files
- `index.html`, `style.css`, `streamlit.css` — UI
- `js/app.js` — upload/run/download workflow (was `app.py`)
- `js/engine.js` — matching rules R1–R24 (was `engine.py`)
- `js/xlsx.js` — reads and writes Excel files (replaces `openpyxl`)
- `js/worker.js` — runs the analysis in the background
