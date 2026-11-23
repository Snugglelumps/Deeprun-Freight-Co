# Deeprun Freight Co. live bracket

A static site for GitHub Pages. Firebase (free Spark plan) provides the management login and live updates.

## Modes

- **Zac-Mode**: a protected (shielded) player who loses in the winners bracket drops to the losers bracket. Anyone else is out on their first loss. Nobody survives a loss in the losers bracket.
- **Double elimination**: everyone drops on their first loss.

If the winners bracket finalist still has a life and loses the grand final, they play a reset match. This can be switched off under Manage bracket. Byes go to the top seeds. The limit is 64 players.

## Entering results

In Zac-Mode, click a match and click the winner. Click the match again and pick the other player to swap. A match locks once a later result depends on it; undo the later match first. Double elimination keeps scores and a Save button.

## Deathroll addon

Copy `addon/DeeprunDeathroll` into `World of Warcraft/_retail_/Interface/AddOns/` and restart the game.

1. On the site: **Manage bracket > Copy addon string**.
2. In game, in a party or raid with the players: `/dfc`, **Import**, paste.
3. **Start match**. The addon announces turns, checks every roll and moves through the bracket.
4. Enter each winner on the site. The match names (W1, L2, Grand Final) are the same in both.

If the two ever disagree, fix the site and import a fresh string. Names on the site must match character names; add `-Realm` only when you need to tell two realms apart.

## Connect Firebase (once)

1. Create a project at https://console.firebase.google.com. Analytics is not needed.
2. **Authentication**: click Get started, then enable **Email/Password** under Sign-in method.
3. **Authentication > Users > Add user**: use `dispatch@deeprunfreight.example` as the email and a long password. That password is what management types on the site. Copy the new user's **User UID**.
4. **Authentication > Settings > User actions**: turn off **Enable create (sign-up)**.
5. **Realtime Database > Create database**: start in locked mode.
6. **Realtime Database > Rules**: paste in `database.rules.json`, replace `PASTE_MANAGER_UID_HERE` with the UID, and publish.
7. **Project settings > Your apps**: add a Web app and copy its config values into `js/config.js`. Include `databaseURL`; if the snippet leaves it out, it is shown at the top of the Realtime Database page.
8. Commit `js/config.js`. The lamp in the page header turns green and reads "Live".

The config values are safe to publish. The password is not: never commit it.
To change the password, use the Firebase console. To lock everyone out, delete the user there.
The free plan allows 100 simultaneous connections, counting every open tab.

## Turn on GitHub Pages (once)

Repo **Settings > Pages > Deploy from a branch**, then choose `main` and `/ (root)`.
The site appears at https://snugglelumps.github.io/Deeprun-Freight-Co/

## Run locally

`python -m http.server`, then open http://localhost:8000. Without Firebase config it runs in practice mode, saving only to that browser.
