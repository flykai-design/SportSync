# Custom league logos

Logos placed here **override** the automatically loaded ESPN logo and fill the
placeholders for leagues without one (3. Liga, Regionalliga …).

## File name

League name in lower case, umlauts spelled out, everything else turned into `-`:

| League | File name |
|---|---|
| 3. Liga | `3-liga.png` |
| Regionalliga West | `regionalliga-west.png` |
| Regionalliga Nord | `regionalliga-nord.png` |
| Austrian Bundesliga | `austrian-bundesliga.png` |
| Franz-Beckenbauer-Supercup | `franz-beckenbauer-supercup.png` |

> If a league is renamed in `server.js`, the logo file has to be renamed with it –
> otherwise the match no longer works.

Allowed extensions: `.svg`, `.png`, `.jpg`, `.webp` (preferred in that order).

Square images from 100x100 px are recommended; they are displayed at 26x26 px.
After adding a file, restart the server (`bin/sportsync-stop && bin/sportsync`).
