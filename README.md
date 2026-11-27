# Imposter 🕵️

A real-time multiplayer word game. Everyone gets the secret word except one player, the **imposter**, who only learns the theme.

## Rules
1. The host creates a room and shares the link. Players join from any device. You need at least 3 players.
2. Everyone except the imposter sees the secret word. The imposter sees only the theme (for example "Animals").
3. Players take turns typing a one-word clue. There are **two compulsory rounds**, then everyone votes.
4. If the imposter is voted out, they get **one chance to guess the word**. A correct guess means the imposter wins. A wrong guess means the crew wins.
5. If an innocent player is voted out, they're eliminated and the game plays **one more clue round, then votes again**. This repeats until the imposter is caught. A tied vote eliminates nobody.
6. If only the imposter and one other player are left, the imposter wins.

The host can also skip a stuck turn, close voting early, pick a theme and remove players from the lobby. A player who refreshes the page or briefly loses connection rejoins automatically.

## Run locally
```bash
npm install
npm start
```
Then open http://localhost:3000.

## Deploy free on Render
1. Push this folder to a new GitHub repository.
2. At https://render.com, sign in with GitHub and choose **New → Blueprint**, then pick the repo. `render.yaml` sets everything up. Or choose **New → Web Service** with build command `npm install`, start command `npm start` and instance type **Free**.
3. Render gives you a public URL like `https://imposter-game-xxxx.onrender.com`. Share it.

Note: on Render's free plan the server sleeps after about 15 minutes of no traffic. The first visit after that takes 30 to 60 seconds to wake it up. Games in progress live in memory, so they reset when the server sleeps or redeploys.

Other free hosts that support Node and WebSockets, such as Koyeb, work the same way: `npm install`, then `npm start`. The app reads the `PORT` environment variable.

## Adding words
Edit `words.js`. Each key is a theme (what the imposter sees) and each value is a list of secret words.
