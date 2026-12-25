# Game Night

A Dockerized collection of pass-and-play games for a group sharing one screen. The app opens on a game menu with **Word Party**, a word guessing game, **Blend In**, a hidden-spy game, and **Doodle Night**, a draw-and-guess game.

The project was formerly called Word Party. The folder, container, web address (`/word-party/`) and database file keep the `word-party` name, so saved data and links keep working.

## Run
```bash
docker compose up --build -d
```
Open http://localhost:8085 (or http://localhost:8800/word-party/ if you run the Caddy proxy, see below)

Stop with `docker compose down`.

## How to play Word Party
Choose **Word Party** on the game menu. **← All games** on its setup screen takes you back.

- Add at least two players, up to 12 (each with a different name).
- Choose how long each turn lasts: 2, 3, 5, 7, 10 or 15 minutes (default 7). This is set once, before the game, and is the same for everyone.
- When it's your turn, tap **your name** on the "Who plays now?" screen, then choose a category (or All categories), a difficulty, and a clue style. Players can go in any order.
- Each player gets one timed turn. The active player sees the secret word and helps everyone else guess it.
- Choose **Correct** to award the points for that word's difficulty (Easy 1, Medium 2, Hard 5), or **Skip** to draw another word without points.
- You can change the difficulty before every next word, and **Change category** lets you switch category at any time. The timer keeps running while you do.
- The game ends after every player has taken a turn. The results screen shows the winner (ties are shown), each player's guessed/skipped/points, and lets you play again with the same players or copy the results.
- As soon as a player finishes, tap **Check words** to see which words they guessed or skipped. Every finished player keeps a **Check words** button on the "Who plays now?" screen, so you can go back to anyone's words before the next turn starts, and the results screen has a **Check** button for every player too. Switch any word between **Correct** and **Skipped** to fix a mistake; points and the winner update immediately. A word still showing when time ran out is counted as skipped, and you can change it here.
- Clue styles: Explain (describe without saying the word), Act (gesture), and Sound (make noises). With **Make sounds** you only get words that have a recognisable sound (animals, vehicles, instruments, noisy actions…), and the category list shows how many sound words each category has.

- Give your group a name and it is saved. Next time, tap it under **Saved groups** to play again with the same players. If the tab is closed mid-game, tap **Continue** on that group to carry on from the last finished turn.
- The results screen also shows the group's **all-time leaderboard** (wins, total points and best game across every game the group has played).

The app runs entirely locally. Saved groups, games and leaderboards are stored in a SQLite database in `./data/word-party.db` (mounted into the container, so it survives rebuilds). A turn that is in progress when the page is refreshed is not saved and is simply replayed. The browser does remember your chosen turn length and which words have been played, so words don't come back in later games until a category/difficulty pool is used up. Use **Use old words again** on the setup screen to start fresh.

## How to play Blend In
3–12 players, 7-minute rounds. Everyone gets the same secret word, except one who gets **Spy**.

Choose how to deal:
- **Share this device:** add names, then pass the screen around. Hold the button to see your card.
- **Scan QR code:** players scan the code, type their name and see their card on their own phone. Phones must be on the same Wi-Fi. If the game is open on `localhost`, type the computer's Wi-Fi address first.

Then ask each other questions. Tap **Vote** to accuse someone, or **I'm the spy** to guess the word. The spy wins by not being caught or by guessing right (2 points); otherwise everyone else gets 1 point. When time runs out, an alarm sounds and there is one last vote.

**🏠 Home** goes back to the menu from any screen; opening a game again asks **Resume** or **Start over**. Refreshing the page keeps the game: you come back to the same screen. A running clock keeps counting. QR rooms and Doodle Night rooms live on the server, so restarting the server closes them.

## How to play Doodle Night
2–12 players, each on their own phone or tablet on the same Wi-Fi. One player makes a room and the others scan the QR code.

The host picks the words (Christmas, General or both), the number of rounds and the drawing time. Players take turns: pick one of three words and draw it while the others type guesses. Faster guesses score more, and the drawer scores for every player who gets it. After the last round the highest score wins.

## Guest Wi-Fi
Choose **Guest Wi-Fi** on the main menu, type your Wi-Fi name and password, and tap **Save and show QR code**. It is saved for next time. Guests scan the code with their phone camera and tap **Join**.

There is no login, so anyone who can open this app can see the saved password. Use a guest network if your router has one.

## Words
The word list (5,823 words across 16 categories: 2,461 easy, 1,702 medium, 1,660 hard, including a Movies & Actors category) is in `server/words.json`, grouped by category and difficulty. Each category also has a `sound` list naming the words that work for **Make sounds**. To add words, append them to the right `easy` / `medium` / `hard` array (and to `sound` if you can clue it with a noise) and rebuild. The server refuses to start if a word appears twice anywhere, or if a `sound` word isn't in its category, so mistakes are caught immediately.

## Playing on a tablet
- Open `http://<your-computer-ip>:8800/word-party/` (through Caddy) or `http://<your-computer-ip>:8085` on the tablet while both are on the same Wi-Fi.
- Controls are sized for touch, and in landscape the game shows the word on the left and the score and buttons on the right.
- To keep the screen from sleeping mid-turn, the app asks the browser to stay awake, but browsers only allow that on HTTPS or localhost. Over plain `http://` on your network, set the tablet's auto-lock to a long time instead.
- For a full-screen, app-like game, use your browser's **Add to Home Screen**.

## Behind Caddy
Word Party is routed by the Caddy proxy in `../caddy` at **http://localhost:8800/word-party/** and has a "Word Party" tile on the dashboard. The container is published on host port **8085**, because 8080 is used by the Stock app. No extra configuration is needed: the app uses relative URLs, so it works the same at `/word-party/` and at `:8085`.

After changing the Caddyfile or dashboard, reload with `docker compose restart caddy` from the caddy folder.

## Services
- `word-party`: Node/Express API plus built React app. Listens on 8080 inside the container, published on host port 8085.
- `docker-compose.yml`: one-container deployment for a lightweight local game. `./data` holds the SQLite database; back it up by copying that folder while the container is stopped.
