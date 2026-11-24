# Christmas Cracker Quiz

A live 50-question quiz (5 rounds of 10) for GP trainees, covering CKD, diabetes, lipids, hypertension and heart failure, with a clinical Christmas round. It runs as a static site. Nothing is stored on any server and nobody needs an account.

## Put it on GitHub Pages

1. Create a new public repository on GitHub, for example `christmas-quiz`.
2. Upload every file in this folder to the repository root (drag and drop works under Add file, Upload files), including the hidden `.nojekyll` file if your browser shows it.
3. Go to Settings, Pages. Under Build and deployment choose Deploy from a branch, branch `main`, folder `/ (root)`, then Save.
4. After a minute the site is live at `https://<your-username>.github.io/christmas-quiz/`.

## Running the session

1. On the laptop connected to the projector, open `host.html` (the "I am the host" button on the home page) and put the browser in full screen.
2. Delegates scan the QR code on the lobby slide, or open `play.html` and type the 5-character join code. They enter a name and wait.
3. Press Space (or the yellow button) to move on: start round, reveal, next question, leaderboard. A question reveals itself when everyone has answered or the 25 seconds run out.

## How it works

- Phones connect directly to the host page using WebRTC through PeerJS. The free public PeerJS server only introduces the devices to each other. Answers and scores never pass through it or through GitHub.
- The host page holds the questions, answers and scores. Phones receive the question text and options, and only receive the correct answer at the reveal. `play.js` never loads `questions.js`.
- Scoring: a correct answer is worth 1,000 points, falling to 500 over the 25 seconds. The last question of each round is a Golden Bauble worth double. The maximum is 55,000.
- Each phone times its own answer from the moment the question reaches it, and the host caps that at its own measured time, so network delay does not penalise anyone.
- A phone that drops (screen lock, signal) reconnects on its own and keeps its score. The host's code is remembered in the browser, so refreshing the host page keeps the same QR code, but a refresh clears the scores because they live in the page.

## Before the day

- Test it on the venue wifi with two or three phones. Some hospital and university networks block direct device-to-device traffic. If phones cannot connect on the guest wifi, ask delegates to use mobile data instead.
- Keep the host page open and the laptop awake for the whole session. Do not refresh it mid-game.
- Educational quiz. Content reflects UK NICE guidance checked in November 2026, including the February 2026 update to NG28. Check current NICE and BNF guidance before applying anything to patient care.

## Editing questions

All questions are in `questions.js`. Each has a round (`r`, 0 to 4), a stem (`q`), four options (`o`), the index of the correct option (`a`, 0 to 3), a teaching point (`e`) and a curriculum area (`c`). Keep 10 questions per round, because the Golden Bauble is every tenth question.
