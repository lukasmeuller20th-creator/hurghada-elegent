# Top Agency Travel – Book Egypt Tours

Static booking site (one `index.html`). Deploy on Vercel: import this repo, pick branch `top-agency-travel`, framework "Other", no build command.

Trip prices and details are in the `ROWS` list inside `index.html`.

English is the main language. The other ten (de, fr, ru, zh, it, es, pl, cs, ro, nl) are in `i18n/<lang>.js`: the site's own words, and a translation for every English trip text. Arabic is only in `/admin`; its built-in trip texts are in `admin-ar.json`.
