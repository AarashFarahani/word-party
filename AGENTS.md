# Agent guide — Game Night

## Product goal
Build and maintain a friendly, local collection of pass-and-play party games. The app is called **Game Night**. Its games are **Word Party**, where players help others guess meaningful words, **Blend In**, a hidden-spy game, and **Doodle Night**, a draw-and-guess game. The menu also has **Guest Wi-Fi**, a tool rather than a game.

## Game menu
- `src/main.jsx` is the shell: header and the game menu, which is where every new visit starts. A page refresh reopens the game that was open, without asking (`game-night:open` in `sessionStorage`; the game gets `resume="refresh"` and restores itself).
- The header has **🏠 Home** on every screen but the menu. It removes nobody from a room and keeps what is saved. It asks only when something would be lost: a Word Party turn in progress, or a Word Party game that could not be saved. It pauses a running Blend In clock (a refresh does not). Each game sets `guard.current` for this.
- Tapping a game with something saved asks **Resume** or **Start over** (the game's exported `findSaved`; Resume passes `resume="tapped"`). Saved means: the unfinished Word Party game last played on this device (`lastGameId`); a Blend In phone seat, hosted room or pass round, in that order; a Doodle Night seat. A room that is gone is forgotten with a note; an unreachable server never deletes anything. **Start over** forgets it (Word Party keeps the game under Saved groups; rooms are left or closed after a question). `src/WordParty.jsx` is Word Party, `src/BlendIn.jsx` is Blend In, and `src/Doodle.jsx` (with `src/DoodleCanvas.jsx`) is Doodle Night. `src/shared.js` (`api`, `safeFetch`, `formatTime`, `nextName`, wake lock, leave warning, polling, alarm, `joinUrl`, `openStream`) and `src/ui.jsx` (`HoldCard`, `TimeUp`, `QrCode`) hold shared code. `src/Wifi.jsx` is Guest Wi-Fi: it has its own button under the game list and is not in `GAMES`. A `?join=CODE` link skips the menu and opens `src/JoinRoom.jsx`; a `?doodle=CODE` link opens Doodle Night.
- To add a game, write its component and add an entry to `GAMES` in `src/main.jsx`. The component receives `onExit` to return to the menu, plus `resume`, `note` and `guard`; export `findSaved` if it has something to resume.
- Leaving a game unmounts it, so offer the way back only where nothing unsaved would be lost. Word Party and Blend In offer **← All games** on their setup and result screens only (Word Party sends any waiting save first; Blend In forgets the finished pass-the-device round, and a QR room stays available). Doodle Night has it on its name screen, and **Leave** (asks first) returns to the menu.
- Game Night was formerly named Word Party. The folder, repository, Compose service and container, `/word-party/` route, database filename and `localStorage` key keep the `word-party` name on purpose: renaming them would break links or hide saved data.
- "Core rules", "Saved groups and leaderboard", "API", "Word list" and "Database" below describe Word Party. "Timer and alarm" applies to Word Party and Blend In; "UX requirements" applies to all games.

## Models

**The kind of task decides the model, whatever model the session is running on.** These rules are
mandatory and are a standing request to use subagents:

- If the session is already on the model a task needs, do the task directly.
- Otherwise, hand it to a subagent and pass the model explicitly (`model: opus | sonnet | haiku`).
  This applies in both directions: a session on Opus delegates implementation and git commands, and a
  session on Sonnet or Haiku delegates planning, design and complex work to Opus.
- "Too small to delegate" is not an exception. Reading files you need for your own task is part of
  that task and needs no separate subagent.
- Give the subagent the context it needs: the goal, the files and what done looks like. A subagent
  that is already on the right model does the work itself.

- **Opus: planning, design, architecture and complex tasks.** Plans, data-model / API / config-contract
  changes, cross-cutting or security-sensitive decisions, reviews, hard debugging, ambiguous
  requirements, and implementation work that is genuinely complex. Don't use it for routine work.
- **Sonnet: implementation and every other task.** Code, tests, Docker/compose and config changes,
  docs, bug fixes, refactors, running builds and checks. Sonnet is the default when a task is not clearly
  Opus or Haiku work.
- **Haiku: basic tasks.** Git commands (status, diff, log, add, commit, branch, push), running one
  well-defined command and reporting its output, and simple read-only lookups ("where is X").
  No design decisions and no code changes. For a commit, give it the exact message and files.

## Before every commit

Update the agent documents (AGENTS.md / CLAUDE.md)
so they describe the code being committed, in the same commit. If nothing needs changing, say so.
This rule does not authorise committing or pushing. That still needs the user's request.

## Stack
- Frontend: React 18 + Vite
- Backend: Node.js + Express
- Database: SQLite through Node's built-in `node:sqlite` (Node 22.13+, no native npm dependency). Code in `server/db.js`; file at `DB_PATH` (default `data/word-party.db`, `/app/data/word-party.db` in Docker).
- Deployment: Docker Compose; one application container listens on 8080 inside the container and is published on host port **8085** (8080 is already used by the Stock app on the same host). `./data` is mounted at `/app/data` so the database survives rebuilds and `docker compose down`.
- Other runtime packages: `qrcode-generator` (the join QR) and `@fontsource` (bundled fonts). The Dockerfile uses `npm ci`, so commit `package-lock.json` with any dependency change.
- No external service is required. The `npm start` script passes `--disable-warning=ExperimentalWarning` because `node:sqlite` is still flagged experimental.

## Blend In
An original hidden-spy game: keep its name and word list our own, and do not copy a published game's lists or art. Keep screen text short and plain.
- 3–12 players. Everyone's card shows the same secret word, except one random spy whose card says only `Spy`. No roles. A random player asks first; no asking back the person who just asked you (a spoken rule).
- Words are in `server/blend-words.json` (`{ "Category": [words] }`, about 500, at least 300, imported by both client and server). Each must be an easy, everyday word, unique, at most 22 characters, never "Spy". The category shows on the shared screen, never on the card. Used words are not repeated until all are used.
- **Two ways to deal**, chosen on the setup screen: **Share this device** (all in the browser) and **Scan QR code** (each phone shows its own card).
- **Card privacy:** the word is in the page only while the button is held (`HoldCard` in `src/ui.jsx`). `Spy` and other words must look and behave the same; add no spy-only cue. Pass mode shows "Pass to <name>" first.
- Rounds are 7 minutes (`ROUND_MS`), run from a deadline that only counts down on the round screen. Voting, checking a card and claiming to be the spy pause it. A refresh does not stop a running clock; paused screens stay paused.
- A refresh returns to the same screen. A vote, card check or claim in progress starts over (used votes are kept). A round is never scored twice (`lastScored`). **End round** is also on the time-up screen.
- **Vote:** each player may call one per round. If everyone else agrees (second tap), a non-spy means the spy wins; a caught spy guesses.
- The spy may reveal themselves at any time. To guess, the spy says it aloud, then **Show word** and **Right** / **Wrong**. Only the self-reveal route offers "Mistake? End round", until Show word. Never tell the table that a claimant is not the spy.
- At time up there is one last vote; no agreement means the spy wins.
- Spy win: 2 points to the spy. Group win: 1 point to each other player. Cancelled rounds score nothing.
- `localStorage`: `blend-in:v1` (names, scores, used words, dealing mode, this computer's address, `lastScored`), `blend-in:round` (the pass-the-device round, including the spy and word in plain text; never shown until a card is held), `blend-in:host` (QR room code, keys, screen, clock, used votes; never the spy or word), `blend-in:join` (a phone's room code, key and name).
- A host who also plays can see their card with **My card**, before and during the round.

### QR rooms
- `server/rooms.js`, in memory only (no database; a restart closes rooms), expiring after 3 idle hours, max 100. No login: anyone on the network with the code can join. Keys are sent in the `X-Key` header, never in a URL.
- `POST api/rooms` → `{ code, hostKey }`. `POST api/rooms/:code/players { name }` → `{ id, key, name }` (409 name taken or full).
- `GET api/rooms/:code`: the caller's own view. A player gets only their card; the host gets no spy or word until reveal or finish.
- Host only: `POST .../round { exclude }`, `.../reveal { roundNo }`, `.../finish { roundNo, winner }` (`winner: null` cancels). `DELETE .../players/:id` (that player at any time; the host not mid-round), `DELETE api/rooms/:code`.
- Players who join mid-round play from the next one. Removing someone asks first. A hosted room is offered by the Resume / Start over question; Start over closes it.
- The join link is `?join=CODE` on the page's own address; `main.jsx` then shows `src/JoinRoom.jsx`. On `localhost` the host is asked for the computer's Wi-Fi address. Screens poll every 2 seconds. The QR is drawn with `qrcode-generator`.

## Doodle Night
An original draw-and-guess game for 2–12 players, each on their own device (no shared-screen mode). Keep its name, look and word list our own; copy no text, art or word list from a published game.
- The creator joins as a player and is the host. Join link and QR: `?doodle=CODE`. `localStorage` `doodle:me` (`{ code, id, key, name }`) lets a refresh or Resume come back to the same seat; `doodle:address` keeps the computer's Wi-Fi address.
- Host settings (lobby): words Christmas (default), General or Both; rounds 2/**3**/4/5; drawing seconds 60/**80**/100/120.
- Each round every connected player draws once, in join order. The drawer picks 1 of 3 words within 15s, else one is picked at random. Reveal lasts 6s.
- Blanks show the word's shape; up to `min(3, floor(letters / 3))` letters appear at 50%, 70% and 85% of the time.
- Guesser points: `50 + round(250 * timeLeft / turnTime)`. Drawer, at turn end: `round(200 * correct / eligible guessers)`; nothing if the drawer left.
- A correct guess is never shown to others. Near misses (1 letter off, 2 for words of 8+) and messages containing the word get a private reply. The drawer and players who already guessed cannot chat until the reveal.
- A dropped player keeps their seat. A drawer away for 15s is skipped; a host away for 60s is replaced. Fewer than 2 connected means waiting.
- A player who joins mid-game starts at 0, can guess at once and draws later in that round. A second tab with the same key takes over from the first. The host can remove players and, after the last round, choose **Play again** or **Change settings**.
- Limits: names 24 characters, messages 60, 5 messages per 3s, 40 drawing requests per second, 1,500 strokes or 30,000 points per drawing.
- `server/doodle.js` owns timers, scoring and the word. Rooms are in memory, separate from Blend In (max 100; a room closes after 10 minutes with nobody connected, or on a server restart). No login: anyone on the network with the code can join.
- Words: `server/doodle-words.json` (`christmas` ≥150, `general` ≥300; 3–22 letters, spaces or hyphens). Server only: never import it in client code.
- Live updates: `GET api/doodle/:code/stream` sends `data:` JSON frames (`state`, `canvas`, `draw`, `chat`, `bye`). The client reads it with `fetch` (`openStream`), not `EventSource`, so the key stays in `X-Key`.
- Actions: `GET api/doodle/:code` (204, checks a saved seat), `POST api/doodle`, `POST .../:code/players`, `PUT .../settings`, `POST .../start`, `.../lobby`, `.../pick`, `.../draw`, `.../chat`, `DELETE .../players/:id`. The router has its own 32 KB body limit and is mounted before the 2 MB parser.
- Drawing: 1000 × 750 sheet; ops `b` (begin), `p` (points), `u` (undo), `x` (clear; undo on an empty sheet brings it back). `seq` rises by one per batch. `applyOp` exists in both `server/doodle.js` and `src/DoodleCanvas.jsx`: keep them the same. No fill tool.
- No full-screen `TimeUp` here (it would block the next turn on every device): one short beep at the reveal.

## Guest Wi-Fi
- Saves one network (name, password, hidden) on the server and shows a QR code that phone cameras read to join it. Saving again replaces it; **Delete** asks first.
- WPA/WPA2/WPA3 passwords (8–63 printable ASCII characters, or 64 hex) and open networks. No WEP and no networks that need a username. Name: trimmed, 1–32 UTF-8 bytes. Bad input is rejected, never shortened.
- The QR text is built in the client (`wifiText`): `WIFI:T:WPA|nopass;S:…;P:…;H:true;;` with `\ ; , : "` escaped.
- The password is stored and returned as plain text (the QR code contains it anyway), and there is no login: anyone who can open the app can read or change it. Never log it or put it in a URL or `localStorage`. The app needs a login before it is ever put on the internet.
- `QrCode` encodes text as UTF-8, so non-English names work.

## Timer and alarm
Word Party and Blend In show a large countdown (amber at 30s, red at 10s) and, when time runs out, the full-screen `TimeUp` overlay with a Web Audio beep until **Stop** (auto-silent after 30s). Call `unlockAudio()` inside the tap that starts a clock, before any `await`, or iOS stays silent. "End turn" has no alarm.

## Core rules
- Minimum two players, maximum 12 (`MAX_PLAYERS` in `src/WordParty.jsx`; the setup screen, "Who plays now?" grid, results and copied results all adapt to the count, so raise it there only).
- Turn length is chosen on the setup screen, before the game starts: 2, 3, 5, 7, 10 or 15 minutes (default 7). It applies to every player and cannot change mid-game.
- Each player receives one turn of that length. Players choose their own name from those who haven't played yet; turn order is not fixed.
- The active clue-giver sees the current word; the rest of the group guesses.
- Supported clue styles: Explain (do not say the target word or its obvious spelling), Act (gesture), Sound (non-verbal sounds).
  - **Make sounds only draws sound-friendly words** (words flagged in the category's `sound` list, such as animals, vehicles, instruments and noisy actions). The category picker on the "Who plays now?" screen and mid-turn then lists only categories that have sound words, with their sound-word counts; switching to Make sounds from a category without any falls back to All categories.
- Difficulty scores: Easy = 1, Medium = 2, Hard = 5.
- Difficulty can be changed before every word. A correctly guessed word awards the active player the points of that word's own difficulty. Skipped words award zero.
- The category can be changed mid-turn from a picker with a Back button. This must never pause, reset, or otherwise affect the timer (the timer runs from a fixed deadline).
- When the timer expires, return to the "Who plays now?" screen. The game ends after each player has had one turn.
- Results screen: announce the highest scorer (show all tied winners), per-player correct/skipped/points, the group's all-time leaderboard (headed **All games**), play again, copy results, change players, or go to **← All games**.

## Saved groups and leaderboard
- Starting a game saves the group (name + players + turn length) to SQLite: a new group is created, or the loaded group is updated in place. The group name is optional; it defaults to the player names.
- The setup screen lists saved groups (most recently played first). Tapping one loads its players and turn length; **＋ New group** clears the selection; **Delete** removes the group and all its games (asks first).
- Every game is a row in `games` with the line-up, turn length, word logs and finished-player indexes. Progress is saved after every finished turn and every review change (debounced ~400ms, flushed with a `keepalive` request on `pagehide`, Play again, Change players, ← All games and Home). Nothing is sent mid-turn: a turn interrupted by closing the tab is simply played again.
- A group with an unfinished game shows **Continue · x/y**, which restores the game on the "Who plays now?" screen (or results if every turn was done). Only one unfinished game per group is kept; starting a new one discards the old (the app asks first). **Quit game** deletes the unfinished game.
- When the results screen appears the game is marked `finished`; later review edits keep updating that same row, so the all-time leaderboard stays correct.
- The all-time leaderboard is **derived on the server from the stored word logs** (same Easy 1 / Medium 2 / Hard 5 rule as `summarize`; keep `server/db.js` in sync if scoring changes). Per player name (case-insensitive): games, wins (every tied top scorer with more than 0 points gets a win), total points, guessed, skipped, best game. Sorted by wins, then points.
- If the server can't be reached the game still plays; a small error says the scores can't be saved.
- The screen says **Correct**; the stored result is still `guessed`.
- Word review: every word a clue-giver sees is logged per player with its result (`guessed` or `skipped`). Guessed/skipped counts, points, rankings and the winner are always **derived from that log** (`summarize`), never stored separately, so they cannot drift out of sync.
  - Review is available as soon as a player finishes, not only at the end. The "Who plays now?" screen shows a recap with a **Check words** button for the player who just finished, and **every finished player keeps their own Check words button** under their name until the game ends, so earlier players can be corrected at any time. Starting the next turn closes any open review.
  - On the results screen every player row has a **Check** button.
  - In review, each word can be switched between **Correct** and **Skipped**. Points use that word's own difficulty, and the leaderboard and winner update immediately.
  - A word still on screen when the turn ends (time up or ended early) is logged as skipped and labelled "time ran out", so it can be corrected.
  - Review edits only change scores. They do not touch the remembered-words list used to avoid repeats.

## UX requirements
- **Plain, short words.** Many players are not native English speakers. Buttons and messages use everyday words; cut text that isn't needed.
- Text is at least 13px (15px from 601px wide), readable on its background (4.5:1), with a visible focus ring. Errors use `role="alert"`.
- Ask before anything that loses work or removes a person. Disable a button while its request runs. Server requests time out after 8s (`safeFetch`); the Doodle Night stream is the exception and reconnects by itself.
- Fonts are bundled (`@fontsource`); never load anything from another site.
- Keep the active word prominent and private to the clue-giver's view.
- Make the timer large and warn visually in the final 30 seconds.
- Make score changes immediate and visible.
- Support name, category, and difficulty selection before each player's turn, and difficulty/category changes during the turn.
- Show live turn stats (correct, skipped, points) and flash the points earned on each correct guess.
- Let players check and correct what was recorded (word review) after their turn and again at the end of the game. Review toggles must be at least 44px tall.
- Provide responsive layouts for desktop, tablet, and phone. **Tablets are the primary target** (a shared device passed around a group; Doodle Night is one device per player, so phones matter there):
  - Touch targets are at least 44px tall; text inputs are at least 16px (avoids iOS zoom-on-focus).
  - At 601px and wider, type and controls scale up; at 900px and wider the game screen uses two columns (word on the left, stats and controls on the right).
  - Buttons use `touch-action: manipulation`, there is no pull-to-refresh (`overscroll-behavior: none`), and sticky hover states are disabled on touch devices.
  - The Screen Wake Lock API keeps the screen on during play where supported (needs HTTPS or localhost). Where it is missing, Word Party and Blend In say to turn off auto-lock.
  - Respect safe-area insets (`viewport-fit=cover`) and add new controls with tablet tap size in mind.

## API
- `GET /api/categories`: list categories with `count` (all words) and `soundCount` (sound-friendly words).
- `POST /api/word` with `{ category, difficulty, mode, exclude: [ids] }`: random matching word `{ id, word, category, difficulty, sound }`. `mode: "sound"` keeps only sound-friendly words. **The client uses this POST form**, because the exclude list can be thousands of ids, far too long for a URL.
  - 404 `{ exhausted: true, poolIds }`: every word in that pool was excluded; the client forgets just those ids (except ones already shown in this game) and retries.
  - 404 `{ exhausted: false }`: the selection has no words at all (for example no sound words for that category/difficulty).
- `GET /api/word?category=&difficulty=&mode=&exclude=<comma-separated-ids>`: same, kept for quick manual testing.
- `GET /api/health`: health check.
- `GET /api/groups`: saved groups with `gamesPlayed`, `lastPlayedAt` and `activeGame` (`{ id, turnsPlayed, players }` or null).
- `POST /api/groups` / `PUT /api/groups/:id` with `{ name, players, turnMinutes }`: create or update a group (2–12 unique names, max 24 chars each; name max 40; turn length must be one of the allowed options, else 7).
- `GET /api/groups/:id`: one saved group (404 if missing).
- `DELETE /api/groups/:id`: delete a group and its games.
- `GET /api/groups/:id/leaderboard`: `{ games, players: [{ name, games, wins, points, guessed, skipped, best, rank }] }`.
- `POST /api/groups/:id/games` with `{ players, turnMinutes }`: start a game (drops any other unfinished game of the group).
- `GET /api/games/:id`, `PUT /api/games/:id` with `{ logs, played, status: 'playing' | 'finished' }`, `DELETE /api/games/:id`.
- `GET /api/wifi` → `{ network: { ssid, password, hidden } | null }`, `PUT /api/wifi` with `{ ssid, password, hidden }` (400 `{ error }`), `DELETE /api/wifi` (204).
- Request bodies are validated and normalised on the server; unknown `/api/*` routes return JSON 404. Blend In's room routes are listed under "QR rooms".

## Word list
`server/words.json` is grouped by category, then difficulty:
```json
"Animals": { "prefix": "animal", "easy": ["Cat", "..."], "medium": ["..."], "hard": ["..."], "sound": ["Cat", "Dog", "..."] }
```
- The server expands this into `{ id, word, category, difficulty }` entries at startup. Ids are `<prefix>-<slug of the word>` (for example `animal-cat`), so keep prefixes stable.
- `sound` (optional) lists the words of that category, from any difficulty, that a player can clue with non-verbal noises alone. Only those are used by the Make sounds style. Be strict: add a word only if it has its **own recognisable sound** that a group could guess from noises alone (animal calls, engines and vehicles, instruments, household machines, weather, body noises such as sneezing). Never tag movie titles, people or character names, abstract or technical terms, places, or anything that is silent or only guessable by saying words. A category with no sound words (Movies & Actors) is simply left out of the picker in Make sounds mode. Hard-level sound words are rare, so the Hard pool is small in that mode.
- The server refuses to start if two words produce the same id, if the same word (case-insensitive) appears in two categories (the "All categories" pool would show it twice), or if a `sound` word isn't in that category's lists.
- Keep pools large so words don't repeat across games: aim for about 140+ easy and 80+ medium/hard words per category. Current size: **16 categories, 5,823 words** (2,013 easy, 2,150 medium, 1,660 hard), of which 533 are sound-friendly (Movies & Actors has none). Categories: Animals, Food & Drink, Everyday Objects, Places, Actions, Nature, People & Jobs, Sports & Hobbies, Travel & Transport, Science & Tech, Music & Arts, Body & Health, Clothing & Fashion, Fantasy & Legends, Toys & Games, Movies & Actors (prefix `cinema`: famous films, actors, directors and iconic characters).
- Never remove or rename an existing word or prefix unless intended: ids are stored in played-word memory and saved game logs.
- A flat array of `{ id, word, category, difficulty }` entries is still accepted.
- The client sends only the ids already played in the requested category/difficulty pool.

## Icon
The browser-tab icon is a gold rounded square with a dark "G" (the same mark as the in-app logo). Files live in `public/` and Vite copies them into `dist/`: `favicon.svg` (main), `favicon.ico` (fallback) and `apple-touch-icon.png` (180px, for Add to Home Screen on tablets). `index.html` links them with root-style hrefs, which Vite rewrites to relative `./favicon.svg` because of `base: './'`, so they also load behind Caddy at `/word-party/`. Regenerate the PNG/ICO from the SVG with `rsvg-convert` if the design changes.

## Running behind Caddy
The app runs behind the Caddy reverse proxy in `../caddy` at `http://<host>:8800/word-party/` (dashboard tile "Game Night"), and also works directly at `http://<host>:8085/`. It needs **no** extra configuration, base-path variable or environment setting in either case.
- Caddy route: `redir /word-party /word-party/` plus `handle /word-party/*` with `uri strip_prefix /word-party` and `reverse_proxy host.docker.internal:8085`, so the app never sees the prefix.
- This works only because the client uses **relative URLs**. Keep it that way:
  - `vite.config.js` sets `base: './'`, so built assets load from `./assets/...`.
  - Client code calls `fetch('api/...')` with **no leading slash**. Never write `fetch('/api/...')` or root-absolute `/assets/...` / `/images/...` paths, because behind the proxy those hit the wrong service (Caddy sends `/api/*` to the Admin Console).
  - The page must be opened with a trailing slash (`/word-party/`); Caddy redirects `/word-party` for you.
- Do not change host port 8085 without also changing the Caddyfile route and the dashboard tile in `../caddy`.
- Doodle Night keeps a long `text/event-stream` request open. The server marks it `no-transform` and it must not be buffered. It has **not yet been tested through Caddy** (the route uses `encode`): after changing either side, check that drawing appears live at `:8800`.
- The Screen Wake Lock needs HTTPS or localhost, so it is not active over plain `http://<host>:8800`; this is expected.

## Development
```bash
npm install
npm run build && npm start
```
This is the way to get a working local app: Express serves the built UI and the API on 8080 and creates `data/word-party.db` (git-ignored; delete it to start with an empty database). The production Docker image does the same. `npm run dev` starts Vite alone on 5173: `vite.config.js` has no `/api` proxy, so the UI runs without an API.

If host port 8085 is taken, run a temporary copy on another port without editing any file (it uses the same `./data`; remove it with `docker rm -f word-party-8086`):
```bash
docker compose build
docker compose run -d --no-deps --name word-party-8086 -p 8086:8080 word-party
```

## Database
Tables are created on startup with `CREATE TABLE IF NOT EXISTS`. There is no migration system: editing the
CREATE statement does not change an existing database, so a new column needs an `ALTER TABLE ... ADD COLUMN`
in `server/db.js`, guarded by a `PRAGMA table_info` check.
- `groups(id, name, players JSON, turn_minutes, created_at, updated_at)`
- `games(id, group_id → groups ON DELETE CASCADE, status 'playing'|'finished', players JSON, turn_minutes, logs JSON, played JSON, started_at, updated_at, finished_at)`
- `wifi(id = 1, ssid, password, hidden, updated_at)`: at most one row.
A game keeps its own copy of the line-up, so renaming a group's players later does not break old logs (log keys are indexes into the game's own `players`). To back up, copy `data/word-party.db` while the container is stopped (WAL mode also writes `-wal`/`-shm` files).

## Quality checks
- There are no tests or lint. Check changes with `npm run build`.
- Never hard-code or commit credentials.
- Validate player names: require at least two players and unique names (players find themselves by name).
- No root-absolute URLs in client code (see "Running behind Caddy").
- Never expose the answer in the guessers' prompt text; it is intentionally displayed for the active clue-giver. In Doodle Night the server must not send the word to a player who has not guessed it before the reveal.
- Never repeat a word during a game, and avoid repeating words from earlier games on the same device. Played words are remembered in the browser (`localStorage`, key `word-party:v1`) until that category/difficulty pool is exhausted; then only that pool is reshuffled, and words already shown in the current game stay excluded (small pools, such as some sound pools, then show "No more words" instead of repeating). The setup screen offers "Use old words again" to clear the memory.
- The same storage also remembers the chosen turn length and `lastGameId`. Groups, games and the leaderboard are persisted in SQLite (see above); the turn in progress is not, and resets on refresh.
- Data stays on this server and in the browser (the SQLite file, in-memory rooms and the `localStorage` keys above); do not add analytics or external network calls without an explicit product decision.
