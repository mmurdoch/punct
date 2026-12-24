# PÜNCT

A browser implementation of PÜNCT using the Standard ruleset.

## Run locally

Use Node.js 24 or newer, then start the local server from this folder:

```sh
node server.js
```

Open [http://127.0.0.1:4173/](http://127.0.0.1:4173/). The server binds to loopback only; it is not exposed to the network. Game records and AI-comparison matches are stored in `data/punct.sqlite`. Do not open the HTML files directly when using the SQLite-backed features.

Tuning runs seeded color-swapped pairs in CPU worker threads, up to 50 workers. This limit intentionally allows testing above the machine's reported parallelism; oversubscribing CPU-bound workers may reduce performance. The AI tuning workflow's preferred worker count is stored in SQLite, starts at 10 on a new installation, and can be edited on the AI tuning page. The GPU is not used.

Older browser-local game and comparison records are imported automatically when the updated page can access both the old browser storage and the local server. If those records were created while opening the HTML files directly, start the server, open one of the updated local HTML files once to migrate them, then use the `http://127.0.0.1:4173/` address. Existing browser-local data is left in place as a backup.

## Play

Choose **Human** or **AI** independently for White and Black in **Game setup**. For a move, select a reserve piece or an uncovered piece already on the board, choose its PÜNCT space, rotate as needed, and confirm.

The numbers around the board are axial coordinates `(q, r)`: read `q` from the lower/right edge along a diagonal running down and right, and `r` from the left edge along a horizontal row. `q` increases to the right, and `r` increases down and to the right. Move history identifies the PÜNCT (marked dot), the other occupied spaces and the orientation. For an angular piece with its PÜNCT on an end, it also identifies the bend and end A or B, so the two handed pieces can be distinguished. Orientation numbers run from 1 to 6 as shown by the rotation controls.

After a game ends, close the game-over message with its **X** button or Escape to see the final board.

Each AI-controlled side uses **Best AI (normalized baseline search 4/6/1000)**. A badge on the board shows how many seconds the current human or computer player has been thinking on their turn. In computer-vs-computer mode, use **Pause computers** to stop between turns. If either player plays their last reserve piece without a connection, the secondary space-control tiebreaker counts only the central hexagon.

**Best AI (normalized baseline search 4/6/1000)** uses its own neural model and up-to-six-ply, 1,000-node search. It checks for immediate wins without the normal candidate-sampling limit at the root and non-leaf search positions. After searching, it keeps an immediate defense when one was found and ranks legal opponent moves by connection potential. It checks up to 16 for a forced win, verifying all legal defenses when it finds a threat. If it finds one, it considers up to eight alternative candidate moves, rechecking the known attack and preferring one without an immediate loss or a confirmed forced win. Repeated safety and threat checks are cached for the decision. A check that reaches its limit without finding a threat is unknown, not proof of safety. These checks run outside the search-node limit. Search can take several minutes per move and runs in the background so the game controls stay responsive. Pausing during a search cancels it; resuming starts that move's search again. Player tuning can update its model; a search already in progress uses the model it started with. Its validation was inconclusive; the name is not a guarantee that it is the strongest player.

Open **AI Player** for a visual guide to Best AI's decision process, then select **Neural network** for a diagram of its current model. Use **Refresh model** on the diagram to load tuning updates.

## AI comparison

Open **AI comparison → Player tuning** to tune Best AI's neural network. Gameplay and the diagram use the same saved Best AI model; temporary candidate models are used only for comparison.

The **AI tuning** page runs a fixed, parallel experiment: baseline comparisons; normalized, bounded, He and Xavier resets and mutations; wider and deeper models; neural-guided search; and fresh-seed finalist validation. It uses 10 screening pairs per configuration and 50 pairs against each of the two strongest baseline opponents. If an unfinished older run has already saved more than 50 pairs against an opponent, they are all retained and eligible for scoring, with no more pairs scheduled for that opponent. The saved CPU worker preference controls parallelism. This can take substantial time; phase and task estimates are rough and overall duration is unknown. Pause drains in-flight pairs, resume continues from persisted pairs even after a server restart, and restart creates a new run while retaining the previous evidence.

The page displays exploratory leaders, per-comparison win/draw/loss counts, incomplete games, 95% confidence sequences, parameter counts and median action time. Download the JSON evidence for models, mutations, configurations, seeds, individual game records and the promotion decision. The two final opponents are those against which the snapshotted active player had the lowest scores in the baseline benchmark; validation fails if fewer than two opponents have scored pairs. The finalist is automatically promoted if its combined final score exceeds 50%, each opponent has at least one scored pair, and the active player has not changed. Unfinished pairs are excluded, which can bias results. This rule does not require statistical significance: screening involves multiple comparisons and even fresh-seed validation can be inconclusive.

The AI tuning workflow's promoted experimental model and search configuration are saved in SQLite, not written to source defaults, and do not change Best AI. **Undo promotion** restores the pre-run experimental configuration only if it is still active.

### Available computer players

- **Balanced connection heuristic** (`connection-heuristic-1`): evaluates each candidate move with shortest-connection costs and central-space control.
- **Defensive connection heuristic** (`connection-heuristic-2-defense`): uses the same one-move evaluation with greater weight on disrupting the opponent and controlling central spaces.
- **Neural connection evaluator** (`connection-neural-1`): scores candidate positions with a small 14-input, 12-unit ReLU network, initialized with the current best tuned parameters.
- **Neural-guided alpha-beta search** (`connection-neural-search-1`): ranks candidate moves and evaluates search leaves using the neural model. Seeded games use a deterministic node limit; regular play also uses a time budget. This player has not yet been validated as stronger than the existing players.

- **Two-ply connection search** (`connection-search-1`): evaluates likely moves, then searches generated opponent replies and chooses the move with the best worst-case result. It searches up to six of its highest-ranked moves, considers at most 700 generated candidates per turn, and can take longer per turn.
- **Three-ply alpha-beta search** (`connection-search-2`): searches one move, one opponent reply, and a follow-up move using alpha-beta pruning, iterative deepening, and a transposition table. It uses narrow move widths and a fixed search-node cap; regular play also has a 1.5-second time budget. Seeded tournaments use the deterministic node cap for repeatable results.
- **Four-ply alpha-beta search** (`connection-search-3`): searches one move, an opponent reply, and two more alternating moves using the same pruning and transposition-table approach. It searches its two highest-ranked root moves, uses narrow move widths, a 24-node cap, and a 1.5-second regular-play time budget. Seeded tournaments use the deterministic node cap for repeatable results.

Neural models can also represent wider and multiple ReLU hidden layers. Programmatic initialization supports seeded He and Xavier weights, and output weights can be normalized using ReLU's positive homogeneity without changing the model's evaluation.

Computer players live in `computer-players/`, separate from the rules engine. Each player module exports an object with a stable `id`, a display `name`, and `chooseAction(state, player, options)`, which returns a legal action or `null`. The optional `options.random` function supplies seeded randomness for repeatable comparisons; `options.timeBudgetMs` can override the search-based players' regular-play time budget. Shared candidate generation and position evaluation are in `computer-players/shared.js`; `computer-players/index.js` registers the players for browser play and tournaments. Keep player IDs stable for stored tournament history. Comparison results use engine version 7 so results from earlier player versions are not pooled with new runs.

### Player tuning

Player tuning starts with Best AI's current model and uses its search settings for both sides. Each candidate mutates the current tuning baseline and plays it in color-swapped matches. Leave **Candidate settings** blank to continue until finished. A candidate scoring above 50% becomes Best AI's model and the baseline for subsequent candidates in that run. It is saved in SQLite along with the tuning checkpoint; it does not change the separate experimental AI tuning model. This exploratory result is not independent validation. The tuning panel tracks moves from both players for each game and candidate total as they happen, identifying each game by pair, candidate color, and status. Game counts and win/draw/loss totals update after each game, including candidate wins, draws, and losses by color. It also shows candidate parameter changes and wall-clock duration. The best model JSON is shown in the results. Configure **Parallel workers** from 1 to 50, with concurrency capped by pairs per candidate. Candidates run sequentially so each improvement can become the next baseline. Tuning is available from the local server, not from `file://`.

Player tuning jobs and completed candidate results are saved in SQLite. After a server restart, open the panel and select **Resume tuning** for the latest interrupted run. It retains completed candidates, finished games, the original settings, candidate sequence and tuning baseline. If an older Best AI run had already found a winning baseline, resuming promotes that baseline provided Best AI has not changed independently; otherwise start a new run. In-progress games resume from their latest saved move with the same random-generator state; an AI decision that was still running starts again. Each finished move is saved as soon as the server receives it, so a move not yet received when the server stops can be lost. Older runs without saved positions must restart their unfinished games, and runs without enough baseline or completed-game data cannot be resumed safely. The panel explains these cases. The panel retains its existing last-100-candidate display for long runs; all completed candidates can be retrieved through `GET /api/tuning/<id>/candidates?limit=100&offset=0` (increase the offset to page through them). Older results that were only held in memory cannot be recovered.

Select a game in the Player tuning move breakdown to open a read-only board in a new window; it follows saved moves while the game runs and remains available after completion. Its AI thinking timer shows a minimum time since this window last observed a move or connected, not the full search time. Use **Copy current state** on the live board, or **Copy game state** beside a tuning game with a saved position, to share it. Older games without saved positions cannot be displayed until they restart and save a move. On the game page, open **Share or load game state**, paste the JSON, and select **Load game state** to see it on the board. Loading archives the current game and keeps the selected players. You can change players without resetting the loaded position; in other games, changing a player starts a new game. **Copy current state** also shares a game from the playable board.

The portable JSON format is `{"format":"punct-game-state","version":1,"ruleset":"standard","actions":[...]}`. Actions are ordered from the starting position and contain `type`, `pieceId`, `anchor` (`q` and `r`), and `orientation`. A tuning checkpoint also includes `random: {"algorithm":"mulberry32","state":...}` so it can continue deterministically. Import validates and replays up to 10,000 actions; unsupported versions and illegal moves are rejected. Copying an imported position preserves its random state until a move is made on the board; after that, the random state is omitted.

`ownConnectionWeight` adjusts the value of the evaluator's own-route cost directly. The command-line tuner remains available: `node tune-weights.js` searches heuristic weights or neural model parameters, evaluating candidates in seeded color-swapped matches. Wins score 1, draws 0.5, and losses 0. It reports candidates but does not update defaults automatically. Use `--player connection-heuristic-1`, `--player connection-heuristic-2-defense`, or `--player connection-neural-1`, plus `--trials`, `--pairs`, `--workers`, and `--seed` to control the run.

`--max-plies` can raise or lower the per-game move limit (up to 200). For tuning scores only, games that reach the ply limit without a result count as draws and are identified in the report. Save the full command-line report with `--output`, for example:

```sh
node tune-weights.js --player connection-heuristic-1 --trials 12 --pairs 4 --seed 12345 --output data/weight-tuning.json
```

Treat the selected weights as a candidate, not a proven improvement: compare finalists on fresh seeds with more pairs before updating the balanced heuristic's defaults. Both greedy heuristic players accept an optional `weights` object, and the tournament runner accepts `championOptions` and `challengerOptions` for reproducible evaluation.

The comparison API analyzes each fully completed color-swapped pair in seed order using the average of the challenger’s two game scores (win 1, draw 0.5, loss 0). A 95% anytime-valid confidence sequence is updated after each pair; the run stops early if it lies entirely above or below the even score of 50%, controlling the false-positive rate at 5% within that run across both directions, assuming the randomized seed pairs are representative independent samples. This tests for any advantage, not necessarily a practically meaningful margin, and does not guarantee a particular power for a given effect size. Incomplete pairs are excluded from the sequential analysis. Older saved comparisons retain their original exact sign-test analysis and are not combined with new sequential results.

## Game history

Open **Game history** to search and filter human games and AI comparison matches, including their recorded moves and win method. Use **Copy game** to copy a game state as JSON, then paste it into **Share or load game state** on the Play page and select **Load game state**. Records with missing or incompatible moves cannot be copied as game states. The archive is shared by browsers using this local server.

Interactive Best AI moves record the model actually used, player ID, engine version, effective search parameters, and Mulberry32 state before and after the decision. The static Best AI code version identifies this implementation and must be bumped when its decision-making code changes; other AI code versions may be `null`. Exact replay also requires the matching engine and AI code. An optional diagnostic summary is recorded as supplied by the search; older search code may not provide one. Diagnostics are not a proof of safety: an unknown or unchecked forcing-threat status does not establish that no threat exists. Expand a move's **AI decision details** in Game history to inspect it. Use **Copy full record** on the playable board or in Game history to export these details; **Copy current state** and **Copy game** remain compact position-only exports. A full record can also be loaded through **Share or load game state**: moves are validated and replayed into a new record, retaining their decision details. Human and older records without diagnostics remain supported.

New tournament matches also include per-move decisions in their archived full records. Tuning candidate results expose a `decisions` array parallel to each game's saved `gameState.actions`; active tuning checkpoints carry the same array so resumed games retain prior decisions. Open the live tuning board and use **Copy full record** to export the saved position with its available decision details; the result can be loaded on the playable board. Older checkpoints resume normally with `null` for unrecorded past decisions. Neural and heuristic decisions record effective settings where available; legacy search players without an exported settings description record the supplied options but use `null` for unknown effective search parameters. Players without diagnostic callbacks have `summary: null`.

## Test

With Node.js installed, run:

```sh
node --test tests/*.test.js
```

Several AI and exhaustive tactical checks are skipped by default because they can take several minutes. To run them:

```powershell
$env:PUNCT_EXHAUSTIVE_TACTICS = "1"
node --test tests\tactical.test.js
```

In a POSIX shell, use `PUNCT_EXHAUSTIVE_TACTICS=1 node --test tests/tactical.test.js`.
