# PÜNCT

A browser implementation of PÜNCT using the Standard ruleset.

## Run locally

Use Node.js 24 or newer, then start the local server from this folder:

```sh
node server.js
```

Open [http://127.0.0.1:4173/](http://127.0.0.1:4173/). The server binds to loopback only; it is not exposed to the network. Game records and AI-comparison matches are stored in `data/punct.sqlite`. Do not open the HTML files directly when using the SQLite-backed features.

Tuning runs seeded color-swapped pairs in CPU worker threads, up to 50 workers. This limit intentionally allows testing above the machine's reported parallelism; oversubscribing CPU-bound workers may reduce performance. The GPU is not used.

Gameplay and Best AI tuning use the Rust-accelerated player in `prototypes/rust-forcing/`, compiled to WebAssembly. Iterative deepening, recursive alpha-beta search, its transposition table and search state, move generation, candidate and forcing-threat scoring, immediate-win checks, forced-win proof and neural evaluation run in Rust. JavaScript controls root selection, tactical overrides and seeded anchor sampling; Rust retains the root state and transposition table throughout the search. The JavaScript player remains available as a reference and for move-review analysis. Gameplay reuses the loaded worker between moves; cancelling an active search terminates it. The Rust player expects models not to change during a decision and does not support reentrant decisions.

To compare the old forced-win defense against the faster defense now used by Best AI, start the server and run `node prototypes/rust-forcing/compare-defense.js`. It runs 20 color-swapped pairs starting at seed 1 with the same current saved model for both players. Optional arguments set the pair count, starting seed, and server URL, for example `node prototypes/rust-forcing/compare-defense.js 40 101 http://127.0.0.1:4173`. Progress goes to standard error; the JSON report on standard output includes the model snapshot, results, statistical comparisons, and forced wins detected by the opponent's bounded search. Redirect standard output to a file to keep the report. The initial 20-pair comparison was inconclusive and does not establish a strength improvement.

To compare full root ranking and different shortlist widths against the former sampled, four-move player, start the server and run these commands in another PowerShell window:

```powershell
node prototypes\rust-forcing\compare-root-moves.js reviews 1 http://127.0.0.1:4173 > root-reviews.json
node prototypes\rust-forcing\compare-root-moves.js matches 4 20 1 1000 http://127.0.0.1:4173 > root-4.json
node prototypes\rust-forcing\compare-root-moves.js matches 8 20 1 1000 http://127.0.0.1:4173 > root-8.json
node prototypes\rust-forcing\compare-root-moves.js matches 10 20 1 1000 http://127.0.0.1:4173 > root-10.json
```

`reviews` takes an optional seed and server URL. It runs the sampled baseline and each full-ranking width on every reviewed preferred move using the current model, and reports ranks, actual shortlists, selected moves, tactical shortcuts, and aggregate counts. A shortcut can bypass ranking; an unanalysed or proven-losing preference is not automatically excluded, so check the reported tactics. The results are diagnostic, not a measure of playing strength.

`matches` takes optional width, pair count, seed, candidate node limit, and server URL, in that order; their defaults are 4, 20, 1, 1000 and `http://127.0.0.1:4173`. The baseline reproduces the former Best AI root settings: sampled moves, width 4 and 1000 nodes. The candidate ranks all legal root moves and uses the specified width and node limit; width 8 with 1000 nodes matches the promoted Best AI. Both otherwise use the current Best AI rules and model. Descendant positions remain sampled. Each report includes the model snapshot and hash, paired results, per-player thinking-time and completed-depth distributions, and individual game outcomes. Incomplete pairs are excluded from the paired statistics and cause a nonzero exit. Progress is printed separately on standard error; these runs can take a long time.

An optional sixth argument runs games in parallel using the specified number of worker threads (1–50), for example:

```powershell
node prototypes\rust-forcing\compare-root-moves.js matches 8 200 201 1000 http://127.0.0.1:4173 6 > root-8-200-parallel.json
```

The default is one worker. Results are ordered by seed and colour, not by completion time. `wallTimeMs` measures the elapsed run; the summary's total duration adds up individual game durations, which overlap when workers run concurrently. Per-move thinking times include contention and should not be compared directly with single-worker timings. Stopping a run does not save partial results or support resuming.

To compare worker counts on this computer, run `node prototypes\rust-forcing\compare-root-moves.js benchmark > root-benchmark.json`. It measures the same 12 seeded games up to eight plies at 1, 2, 4, 6, 8 and 12 workers and reports throughput and the fastest setting. This uses the current model and can load all CPU cores; close other heavy tasks for a useful measurement. It measures short openings, not full games, so the best count can change with game length, temperature and background load. Benchmark games are not match evidence and must not be added to the experiment results.

The examples compare equal node budgets. For an approximately equal-time comparison, use a small pilot to choose a candidate node limit and rerun with that limit; compare the measured per-player times rather than assuming they match. Tactical checks and root ranking take time outside the node limit, so an equal time may be unattainable. Use fresh seeds for validation and verify that the model hashes match across reports: tuning may promote a new model between runs. The variants may consume random numbers differently even when given the same seed. The confidence sequence applies to each comparison separately and assumes representative independent seed pairs; trying several widths and choosing the best weakens any single-run significance claim. None of these experiments promotes a candidate or changes normal play.

The checked-in WebAssembly binary requires no Rust installation to play or tune. To rebuild it after changing Rust code, install Rust, run `rustup target add wasm32-unknown-unknown`, then run `cargo build --release --lib --target wasm32-unknown-unknown --manifest-path prototypes/rust-forcing/Cargo.toml` and `node -e "require('fs').copyFileSync('prototypes/rust-forcing/target/wasm32-unknown-unknown/release/punct_player.wasm', 'prototypes/rust-forcing/punct_player.wasm')"`. Commit the rebuilt binary with the Rust changes. Run `node prototypes/rust-forcing/verify-player.js` to compare candidate generation, tactical proofs, rankings, seeded decisions, search traces, node budgets, random states, a short opening sequence and a completed endgame against the JavaScript player. Decision comparisons use the old defensive check to match the JavaScript reference. Run `node prototypes/rust-forcing/verify-tactical.js` to exercise the existing tactical regression tests against Rust. Use `verify-player.js --game` to compare a full seeded game, capped at 200 plies; add `--narrow` to use search width 1 for both players. Use `--benchmark` for warmed-up median full-move timings in alternating order. The original native forcing-check prototype requires `cargo build --release --manifest-path prototypes/rust-forcing/Cargo.toml`; its `verify.js --benchmark` timings include process startup and data transfer. Full-player timings include WebAssembly calls and all remaining JavaScript work.

Older browser-local game and comparison records are imported automatically when the updated page can access both the old browser storage and the local server. If those records were created while opening the HTML files directly, start the server, open one of the updated local HTML files once to migrate them, then use the `http://127.0.0.1:4173/` address. Existing browser-local data is left in place as a backup.

## Play

Choose **Human** or **AI** independently for White and Black in **Game setup**. For a move, select a reserve piece or an uncovered piece already on the board, choose its PÜNCT space, rotate as needed, and confirm. You can also choose an empty space before selecting the piece.

The numbers around the board are axial coordinates `(q, r)`: read `q` from the lower/right edge along a diagonal running down and right, and `r` from the left edge along a horizontal row. `q` increases to the right, and `r` increases down and to the right. Move history identifies the PÜNCT (marked dot), the other occupied spaces and the orientation. Click a move or use the arrows below the history to view a ply and highlight its piece. The outer arrows jump to the first or last move, and the inner arrows step one ply at a time, including the starting position. Moves are animated, including when selecting an entry directly; stepping back animates the move being undone in reverse. Computer turns continue while reviewing; select the latest move or step forward to return to live play. Board moves are disabled while viewing an earlier ply. For an angular piece with its PÜNCT on an end, it also identifies the bend and end A or B, so the two handed pieces can be distinguished. Orientation numbers run from 1 to 6 as shown by the rotation controls.

Use **Undo last move** at the live position to take back one ply. To resume from an earlier position, select it in move history (or step back to the starting position) and choose **Continue from here**. Later moves are removed from the current timeline; the previous game is retained in Game history, and the continuation is saved as a separate record. Computer players are paused after either action; use **Resume computers** to let them play again. These actions are unavailable on read-only saved and tuning boards.

Use **Mark** beside a move to assess it as **Good move**, **Questionable** or **Unsure**. For a questionable move you can also choose **Does not move towards a win** or **Does not hinder opponent**. Use **Edit** to change or remove the mark. Previously saved text notes are retained. Marks are saved in the full game record and shown in Game history; compact game-state exports do not include them. On the read-only tuning board, marks are saved separately with that tuning game and included in its full-record export; they do not change the tuning results or appear in Game history. Marked AI moves appear in [Human feedback](#human-feedback).

After a game ends, close the game-over message with its **X** button or Escape to see the final board.

Each AI-controlled side uses **Best AI (normalized baseline search 8/6/1000)**. A badge on the board shows how many seconds the current human or computer player has been thinking on their turn. In computer-vs-computer mode, use **Pause computers** to stop between turns. If either player plays their last reserve piece without a connection, the secondary space-control tiebreaker counts only the central hexagon.

**Best AI (normalized baseline search 8/6/1000)** uses its own neural model and up-to-six-ply, 1,000-node search. It ranks all legal root moves, using representative interchangeable reserve pieces, and searches up to eight; later search positions still use up to 700 sampled moves. Three strategy rules adjust the neural score of the 24 leading moves at each position and of every search leaf: avoid controlling raised spaces early (fading to zero once 40% of all pieces are placed), avoid raised spaces the opponent could legally cover next move, and value the central hexagon more once either reserve falls below eight pieces. It checks for immediate wins without the normal candidate-sampling limit at the root and non-leaf search positions. If it can't win at once, it looks for a forced win: a move after which it can win next turn whatever the opponent replies. It considers every legal move whose piece could complete a connection with one more turn, tests up to 64 that threaten a win against the opponent's legal replies, and plays the first one proven. Not finding one within that limit doesn't prove that none exists. After searching, it keeps an immediate defense when one was found and checks the opponent for an immediate win or up to 64 threats using the same forced-win search. If it finds one, it considers up to 64 diverse alternatives, including moves outside the shortlist and moves targeting an immediate winning reply. It rechecks the known attack and analyzes up to eight alternatives for other threats, preferring one without an immediate loss or a confirmed forced win. Repeated safety and threat checks are cached for the decision. The alternative search is bounded, and a check that reaches its limit without finding a threat is unknown, not proof of safety. These checks run outside the search-node limit. Search typically takes several seconds per move, longer on a busy or slower computer, and runs in the background so the game controls stay responsive. Pausing during a search cancels it; resuming starts that move's search again. Player tuning can update its model; a search already in progress uses the model it started with. In 200 color-swapped pairs the new root selection scored 59.9% against the previous player, but the sequential confidence range included 50%; an equal-time comparison remains open. The name is not a guarantee that it is the strongest player.

Open **AI Player** for a visual guide to Best AI's decision process, then select **Neural network** for a diagram of its current model. Use **Refresh model** on the diagram to load tuning updates.

## AI comparison

Open **AI comparison → Player tuning** to tune Best AI's neural network. Gameplay and the diagram use the same saved Best AI model; temporary candidate models are used only for comparison.

The former multi-opponent experimental workflow has been removed. Existing comparison records remain available in Game history; retired-player tuning jobs cannot be resumed.

### Available computer players

- **Best AI** (`connection-neural-normalized-search-4-6-1000`): the player used in gameplay.
- **Neural connection evaluator** (`connection-neural-1`): scores candidate positions with a small 14-input, 12-unit ReLU network, initialized with the current best tuned parameters.
- **Neural-guided alpha-beta search** (`connection-neural-search-1`): ranks candidate moves and evaluates search leaves using the neural model. Seeded games use a deterministic node limit; regular play also uses a time budget. This player has not yet been validated as stronger than the existing players.

Neural models can also represent wider and multiple ReLU hidden layers. Programmatic initialization supports seeded He and Xavier weights, and output weights can be normalized using ReLU's positive homogeneity without changing the model's evaluation.

Computer players live in `computer-players/`, separate from the rules engine. Each player module exports an object with a stable `id`, a display `name`, and `chooseAction(state, player, options)`, which returns a legal action or `null`. The optional `options.random` function supplies seeded randomness for repeatable comparisons; `options.timeBudgetMs` can override the search-based players' regular-play time budget. Shared candidate generation and position evaluation are in `computer-players/shared.js`; `computer-players/index.js` registers the players for browser play and tournaments. Keep player IDs stable for stored tournament history. Comparison results use engine version 7 so results from earlier player versions are not pooled with new runs.

### Player tuning

Player tuning starts with Best AI's current model and uses its search settings for both sides. Each candidate mutates the current tuning baseline and plays it in color-swapped matches. Leave **Candidate settings** blank to continue until finished. A candidate scoring above 50% becomes Best AI's model and the baseline for subsequent candidates in that run. It is saved in SQLite along with the tuning checkpoint. This exploratory result is not independent validation. The tuning panel tracks moves from both players for each game and candidate total as they happen, identifying each game by pair, candidate color, and status. Game counts and win/draw/loss totals update after each game, including candidate wins, draws, and losses by color. It also shows candidate parameter changes and wall-clock duration. The best model JSON is shown in the results. Configure **Parallel workers** from 1 to 50; each worker plays one game, and concurrency is capped by the number of games per candidate. The games in a color-swapped pair can run simultaneously. Candidates run sequentially so each improvement can become the next baseline. Tuning is available from the local server, not from `file://`.

Player tuning jobs and completed candidate results are saved in SQLite. Select **Pause tuning** to stop the workers, then **Resume tuning** to continue; a paused run remains available after a server restart. You can also finish a paused run. After an unexpected restart, open the panel and select **Resume tuning** for the latest interrupted run. It retains completed candidates, finished games, the original settings, candidate sequence and tuning baseline. If an older Best AI run had already found a winning baseline, resuming promotes that baseline provided Best AI has not changed independently; otherwise start a new run. In-progress games resume from their latest saved move with the same random-generator state; an AI decision that was still running starts again. Each finished move is saved as soon as the server receives it, so a move not yet received when the server pauses or stops can be lost. Older runs without saved positions must restart their unfinished games, and runs without enough baseline or completed-game data cannot be resumed safely. The panel explains these cases. The panel retains its existing last-100-candidate display for long runs; all completed candidates can be retrieved through `GET /api/tuning/<id>/candidates?limit=100&offset=0` (increase the offset to page through them). Older results that were only held in memory cannot be recovered.

Select a game in the Player tuning move breakdown to open a read-only board in a new window. It follows saved moves and shows **White's reserve** and **Black's reserve** for the position you're viewing. The move badge matches the displayed history entry, counting each player's action separately from the starting position (Move 0). After a win, the board shows the winning color and move number. Its AI thinking timer shows a minimum time since this window last observed a move or connected, not the full search time.

Use **Copy current state** on the read-only board to share a running or completed game. Older games without saved positions cannot be displayed until they restart and save a move. On the game page, open **Share or load game state**, paste the JSON, and select **Load game state** to see it on the board. Loading archives the current game and keeps the selected players. You can change players without resetting the loaded position; in other games, changing a player starts a new game. **Copy current state** also shares a game from the playable board.

The portable JSON format is `{"format":"punct-game-state","version":1,"ruleset":"standard","actions":[...]}`. Actions are ordered from the starting position and contain `type`, `pieceId`, `anchor` (`q` and `r`), and `orientation`. A tuning checkpoint also includes `random: {"algorithm":"mulberry32","state":...}` so it can continue deterministically. Import validates and replays up to 10,000 actions; unsupported versions and illegal moves are rejected. Copying an imported position preserves its random state until a move is made on the board; after that, the random state is omitted.

The command-line tuner searches neural model parameters in seeded color-swapped matches. Wins score 1, draws 0.5, and losses 0. It reports candidates but does not update defaults automatically. Use `--player connection-neural-1` to tune the neural evaluator instead of Best AI, plus `--trials`, `--pairs`, `--workers`, and `--seed` to control the run.

`--max-plies` can raise or lower the per-game move limit (up to 200). For tuning scores only, games that reach the ply limit without a result count as draws and are identified in the report. Save the full command-line report with `--output`, for example:

```sh
node tune-weights.js --trials 12 --pairs 4 --seed 12345 --output data/weight-tuning.json
```

The comparison API analyzes each fully completed color-swapped pair in seed order using the average of the challenger’s two game scores (win 1, draw 0.5, loss 0). A 95% anytime-valid confidence sequence is updated after each pair; the run stops early if it lies entirely above or below the even score of 50%, controlling the false-positive rate at 5% within that run across both directions, assuming the randomized seed pairs are representative independent samples. This tests for any advantage, not necessarily a practically meaningful margin, and does not guarantee a particular power for a given effect size. Incomplete pairs are excluded from the sequential analysis. Older saved comparisons retain their original exact sign-test analysis and are not combined with new sequential results.

### Human feedback

Open **AI comparison → Human feedback** to see the AI moves you've marked in ordinary games and on tuning boards. Questionable and unsure moves wait in the review queue; moves marked good count as reviewed. Filter by status, game, AI model, tuning candidate, stage, color or reason. Stages use the pieces both players had placed before the move: opening 0–11, midgame 12–23, endgame 24 or more. Marks on human moves are not included.

Select **Review** to open the position the AI faced. Pick a reserve piece or an uncovered piece on the board, choose a space, rotate it, then select **Use this move** to propose a legal alternative. **Before**, **AI move**, **Your move** and **Compare** switch views without losing it. You can save without an alternative, and only questionable moves can have one. An alternative that leaves the same position as the AI's move is rejected. **Skip** leaves the move in the queue, **Return to queue** reopens a reviewed move, and **Remove feedback** deletes its mark and review. Keyboard shortcuts are listed on the page.

Saving a review also updates the mark in every saved copy of that game. It does not change the game's moves, tuning results or Best AI. If a game is open on the Play page, its marks refresh when you return to that window. Changing a mark's assessment on a board after a review puts the move back in the queue.

A move is counted once even if its game was copied by loading a full record. Copies loaded before this feature was added have no link to their original and are counted separately. Loading a compact game state treats every move as human, so use **Copy full record** when you want to review AI moves from a shared game.

#### AI suggestions

Use **Find moves to review** to scan saved games, completed tuning games, or both. Each batch checks up to 120 distinct positions, with at most three per game. It skips marked moves and positions already analyzed with the same Best AI; run another batch to find more. Older copies without a shared origin may still be counted as separate games. The scan considers recorded AI moves, not human moves, and excludes exported tuning records in favor of their saved tuning games.

The server runs the batch in the background. It asks current Best AI for alternatives and compares different moves using the existing deeper analysis; suggestions its tactical checks prove losing are omitted. Progress and failures are shown on the dashboard. After a server restart, resume an interrupted batch; if Best AI has changed, start a new one instead. Suggestions made with an earlier Best AI remain visible but cannot be accepted. Each batch retains the model and AI code version used for its analysis.

Open an AI suggestion to compare it with the recorded move. **Accept** saves a questionable mark and your preferred move; **Prefer original** records the original move as better than the displayed alternative; **Reject** dismisses the suggestion without a preference; **Skip** leaves it waiting. You can choose a different legal move before accepting or preferring the original. Preferred originals appear separately on the dashboard and can be returned to the suggestion queue, removing the preference. They do not mark the original move and may be recorded even for an earlier Best AI. Acceptance refuses to overwrite an existing mark or a changed source game. The original game's moves and Best AI are not changed. Tactical proofs are distinguished from bounded search and score-only evidence, which may repeat the current model's biases. A proven loss for the recorded move does not prove that an unresolved suggestion avoids the loss.

Preferred-original pairs are stored with their source position and the suggestion's model and code version. `GET /api/suggestions` returns them in `preferences`, with `preferred` and `dispreferred` actions. Returning one to the queue removes the pair and restores the original AI suggestion.

#### Analysis

Each reviewed move with a preferred alternative is analyzed in the background, one at a time, including while tuning runs. It takes about a minute per move. Results stay hidden until the move is reviewed, and a changed alternative is analyzed again. Each analysis has three parts:

- **Why the AI didn't play your move** repeats the recorded decision with its original model, settings and random state. A cause is only reported if the action, random state and search summary all match the record. The preferred move was never sampled, ranked too low to be searched, rejected by the search, or overruled by a tactical check. Moves played in a browser are repeated in your browser when you open the page.
- **Both moves, searched further** uses the current Best AI and gives both moves the same three searches, from narrow and deep to wide and shallow. Immediate wins and losses and forced wins are proven against every legal reply. Otherwise a win or loss found by the widest search counts, and then the scores, if all three searches agree by a clear margin. Scores alone are weak evidence, because they come from the same evaluation that chose the AI's move.
- **What Best AI plays now** asks the current Best AI for a move three times with fixed seeds.

Results from an earlier Best AI are kept and labelled. Use **Analyze again** to repeat them. The dashboard's **Why the AI missed your moves** section totals the results, and the **Analysis** filter finds the moves behind each one.

Analyses are stored in the `move_analyses` table. `decision-analysis.js` holds the analysis itself, `feedback-analysis.js` the background queue, and `decision-replay.js` the browser replays. `POST /api/feedback/analyze` repeats failed and outdated analyses, `POST /api/feedback/<id>/analyze` repeats one, and `GET` and `PUT /api/feedback/<id>/replay` exchange browser replays.

#### First preference-training experiment

Run the experiment against an existing database; the output file must not already exist:

```powershell
node train-preferences.js --database C:\path\to\data\punct.sqlite --output C:\path\to\preference-experiment.json
```

`--database` defaults to this checkout's `data\punct.sqlite`. The script reads a consistent SQLite snapshot without changing it or Best AI. It freezes the current model, reviewed alternatives and preferred originals, excluding missing or outdated analyses, preferred moves proven to lose, and terminal moves handled by the game rules. Duplicate positions with the same preference are counted once; positions with different preference pairs are excluded for inspection. Exclusions and their reasons are in the report. An unresolved tactical check is not proof of safety. Reanalyse outdated reviews before running; outdated preferred-original suggestions need a fresh review.

The fixed-seed split keeps whole games together and holds out roughly 20% of examples. Training adjusts only the copied network's output weights using pairwise logistic loss; hidden layers remain frozen. The report contains the baseline, candidate, examples, split, settings, code fingerprint and counts of correct, incorrect and tied rankings. It measures the neural evaluator alone, not the full search or playing strength. Avoid choosing training settings based on the held-out results; an independent evaluation is still needed before any promotion.

To reproduce a report with the same code and settings, run `node train-preferences.js --snapshot C:\path\to\preference-experiment.json --output C:\path\to\repeated-experiment.json`. The report contains game positions and model weights; keep it private if appropriate. Nothing is promoted automatically.

#### Validate a preference candidate

The separate validation runner uses the frozen baseline and candidate from that report. It does not connect to the server or modify the database or Best AI. First check known tactics and replay the held-out reviews through both complete players:

```powershell
node validate-preferences.js positions --experiment C:\path\to\preference-experiment.json --output C:\path\to\position-results.json
```

The tactical cases check an immediate win, an immediate defense and a forced win. `tacticalPassed` counts passing cases; `tacticalRegressions` counts cases the baseline passes but the candidate fails. Inspect failures even if both players fail. For each held-out position, `preferred`, `dispreferred` or `other` describes the move actually chosen, comparing resulting positions rather than piece IDs. The individual results include actions, decision reasons and thinking times. These checks use one fixed seed, not every possible decision, and preference agreement does not establish playing strength.

Run fresh seeded, color-swapped matches separately:

```powershell
node validate-preferences.js matches --experiment C:\path\to\preference-experiment.json --pairs 5 --output C:\path\to\matches-5.json
node validate-preferences.js matches --experiment C:\path\to\preference-experiment.json --previous C:\path\to\matches-5.json --pairs 25 --output C:\path\to\matches-25.json
```

`--pairs` is the **total**, not the number to add. The first run generates and records a random master seed; use `--seed N` to specify one. Continuing with `--previous` retains the same seed, models, code, platform and move limit and extends the same pair sequence. Use a new output file each time; existing files are never overwritten. Results are saved at the end of each run, so use batches to avoid losing a long interrupted run. `--workers N` runs up to N pairs concurrently (default 1, maximum 50); it can load multiple CPU cores. `--max-plies N` lowers the 200-ply limit for smoke tests, not strength validation.

`summary.games` counts wins, draws, losses and interrupted games, including a completed game whose partner was interrupted. `summary.sequential` uses only complete pairs: its `challengerScore` is the candidate's average game score, and `lowerBound` and `upperBound` are a 95% anytime-valid confidence sequence. An interval wholly above 0.5 supports an advantage against this baseline; one wholly below supports a disadvantage. An interval containing 0.5 is inconclusive, regardless of the raw score. The method assumes the randomized seed pairs are independent and representative; avoid choosing candidates or discarding runs based on their results. If any pair is incomplete, `assessment` remains inconclusive because exclusions may bias the comparison. `thinkingTime` reports observed mean, median and 95th-percentile decision times under the run's actual CPU load, not an equal-time guarantee.

The runner records an experiment fingerprint identifying the models and snapshot, a runtime fingerprint, outcomes, timings, seeds and settings. Reports may contain game positions; keep them private if appropriate. Neither a tactical pass nor a positive match score automatically promotes a model; independent evidence and explicit approval are still required.

For a comparison of ways to create the next candidate, see [Paths to a stronger AI](candidate-approaches.html).

#### Storage

Reviews are stored in the `move_reviews` table in SQLite with a snapshot of the position, the AI's move and its recorded decision. The API is `GET /api/feedback`, `GET`, `PUT` and `DELETE /api/feedback/<id>`, and `POST /api/feedback/<id>/reopen`. `feedback.js` holds the rules shared by the server and pages, `feedback-store.js` the storage, and `board.js` the board drawing and move selection shared by the Play and review pages. The [design plan](human-feedback-plan.html) records the findings and remaining validation work.

## Game history

Open **Game history** to search and filter human games and AI comparison matches, including their recorded moves and win method. Results are loaded 25 at a time; use **Previous** and **Next** to navigate. Select a game's title to open its read-only board and replay its moves in a new window. Use **Copy game** to copy a game state as JSON, then paste it into **Share or load game state** on the Play page and select **Load game state**. Records with missing or incompatible moves cannot be replayed or copied as game states. The archive is shared by browsers using this local server.

Interactive and tuning AI moves record `thinkingTimeMs`, the elapsed wall time spent choosing the action, excluding browser model and WebAssembly loading and the game UI's delay. Best AI's decision summary also records `selection.neuralRank` (one-based among sampled root moves, after the strategy adjustments), `selection.inOriginalShortlist`, and `selection.tacticalOverride` (an immediate win, forced win, immediate defense, or avoided confirmed fork). From `best-ai-implementation-4`, `forcedWin` records whether a forced win was `found` or `not-found` and how many threats were `checked`; it is `null` when an immediate win was played. A rank of `null` means the move was not in the sample or ranking was bypassed; shortlist membership is also `null` when ranking was bypassed. A tactical override identifies the selection path, not proof that search alone would have chosen differently. Existing records do not gain these fields retroactively.

Interactive Best AI moves record the model actually used, player ID, engine version, effective search parameters, and Mulberry32 state before and after the decision. The static Best AI code version identifies this implementation and must be bumped when its decision-making code changes; other AI code versions may be `null`. Exact replay also requires the matching engine and AI code, and the same kind of JavaScript engine: moves chosen in a browser can use random numbers differently from moves chosen by the server. An optional diagnostic summary is recorded as supplied by the search; older search code may not provide one. Diagnostics are not a proof of safety: an unknown or unchecked forcing-threat status does not establish that no threat exists. Expand a move's **AI decision details** in Game history to inspect it. Use **Copy full record** on the playable board or in Game history to export these details; **Copy current state** and **Copy game** remain compact position-only exports. A full record can also be loaded through **Share or load game state**: moves are validated and replayed into a new record, retaining their decision details. Human and older records without diagnostics remain supported.

New tournament matches also include per-move decisions in their archived full records. Tuning candidate results expose a `decisions` array parallel to each game's saved `gameState.actions`; active tuning checkpoints carry the same array so resumed games retain prior decisions. Open the live tuning board and use **Copy full record** to export the saved position with its available decision details; the result can be loaded on the playable board. Supported older checkpoints resume with `null` for unrecorded past decisions. Legacy search players without an exported settings description record the supplied options but use `null` for unknown effective search parameters. Players without diagnostic callbacks have `summary: null`.

## Test

On Windows, install Node.js 24 or newer and Rust with the `wasm32-unknown-unknown` target (`rustup target add wasm32-unknown-unknown`), then run:

```powershell
.\build.ps1
```

The script checks JavaScript syntax, builds the native and WebAssembly Rust players, updates the checked-in WebAssembly binary, and runs the JavaScript and Rust tests and Rust verification checks. It enables the slow tactical tests, reports failing steps and exits with a nonzero status on failure. Running everything can take several minutes.

To run only the default JavaScript tests:

```sh
node --test tests/*.test.js
```

Several AI and exhaustive tactical checks are skipped by default because they can take several minutes. To run them:

```powershell
$env:PUNCT_EXHAUSTIVE_TACTICS = "1"
node --test tests\tactical.test.js
```

In a POSIX shell, use `PUNCT_EXHAUSTIVE_TACTICS=1 node --test tests/tactical.test.js`.
