# PÜNCT

A browser implementation of PÜNCT using the Standard ruleset.

## Run locally

Use Node.js 24 or newer, then start the local server from this folder:

```sh
node server.js
```

Open [http://127.0.0.1:4173/](http://127.0.0.1:4173/). The server binds to loopback only; it is not exposed to the network. Game records and AI-comparison matches are stored in `data/punct.sqlite`. Do not open the HTML files directly when using the SQLite-backed features.

AI comparisons run seeded color-swapped pairs in CPU worker threads, up to 50 workers. This limit intentionally allows testing above the machine's reported parallelism; oversubscribing CPU-bound workers may reduce performance. The preferred worker count is stored in SQLite, starts at 10 on a new installation, and can be edited on the AI comparison page. Comparisons use that fixed worker count. Results are saved as each game finishes, so they remain visible in Game records even if a tournament is cancelled or interrupted. The GPU is not used.

Older browser-local game and comparison records are imported automatically when the updated page can access both the old browser storage and the local server. If those records were created while opening the HTML files directly, start the server, open one of the updated local HTML files once to migrate them, then use the `http://127.0.0.1:4173/` address. Existing browser-local data is left in place as a backup.

## Play

Choose human vs. human, human vs. computer, or computer vs. computer from **Game setup**. For a move, select a reserve piece or an uncovered piece already on the board, choose its PÜNCT space, rotate as needed, and confirm.

Choose each computer-controlled side's player in **Game setup**. Human-vs-computer games let you select Black's computer; computer-vs-computer games let you choose one for each color. The default selection is the **Balanced connection heuristic**. In computer-vs-computer mode, use **Pause computers** to stop between turns. If all pieces are played without a connection, the secondary space-control tiebreaker counts only the central hexagon.

## AI comparison

Open **AI comparison** to run reproducible champion/challenger matches. Each color-swapped pair uses the same seed. Up to 1,000 pairs can be run at once; unfinished games are reported separately at the 200-ply limit. Results include color-specific wins, individual-game duration, median measured AI action time per ply, total wall-clock run duration, and whether a game was won by connecting opposite sides or by central-hexagon control. The selected worker count is remembered for future comparisons.

### Available computer players

- **Balanced connection heuristic** (`connection-heuristic-1`): evaluates each candidate move with shortest-connection costs and central-space control. This is the default in regular play.
- **Defensive connection heuristic** (`connection-heuristic-2-defense`): uses the same one-move evaluation with greater weight on disrupting the opponent and controlling central spaces.
- **Two-ply connection search** (`connection-search-1`): evaluates likely moves, then searches generated opponent replies and chooses the move with the best worst-case result. It searches up to six of its highest-ranked moves, considers at most 700 generated candidates per turn, and can take longer per turn.
- **Three-ply alpha-beta search** (`connection-search-2`): searches one move, one opponent reply, and a follow-up move using alpha-beta pruning, iterative deepening, and a transposition table. It uses narrow move widths and a fixed search-node cap; regular play also has a 1.5-second time budget. Seeded tournaments use the deterministic node cap for repeatable results.
- **Four-ply alpha-beta search** (`connection-search-3`): searches one move, an opponent reply, and two more alternating moves using the same pruning and transposition-table approach. It searches its two highest-ranked root moves, uses narrow move widths, a 24-node cap, and a 1.5-second regular-play time budget. Seeded tournaments use the deterministic node cap for repeatable results.

Computer players live in `computer-players/`, separate from the rules engine. Each player module exports an object with a stable `id`, a display `name`, and `chooseAction(state, player, options)`, which returns a legal action or `null`. The optional `options.random` function supplies seeded randomness for repeatable comparisons; `options.timeBudgetMs` can override the search-based players' regular-play time budget. Shared candidate generation and position evaluation are in `computer-players/shared.js`; `computer-players/index.js` registers the players for browser play and tournaments. Keep player IDs stable for stored tournament history. Comparison results use engine version 5 so results from earlier player versions are not pooled with new runs.

Expand **Performance diagnostics** in the results to compare stage wall time and process CPU use with summed AI action time, worker runtime, and server event-loop activity. Persistence timings separate match inserts from summary refresh reads, calculations, and writes. CPU figures include worker threads and are process-wide, so simultaneous comparisons share those counters; summary calculation time helps distinguish aggregation work from SQLite access.

New comparisons analyze each fully completed color-swapped pair in seed order using the average of the challenger’s two game scores (win 1, draw 0.5, loss 0). A 95% anytime-valid confidence sequence is updated after each pair; the run stops early if it lies entirely above or below the even score of 50%, controlling the false-positive rate at 5% within that run across both directions, assuming the randomized seed pairs are representative independent samples. This tests for any advantage, not necessarily a practically meaningful margin, and does not guarantee a particular power for a given effect size. The maximum defaults to 1,000 pairs; reaching it without crossing a boundary is reported as inconclusive, and lowering the maximum limits runtime. Pair seeds are generated deterministically from the starting seed, without reusing a seed within a run. Incomplete pairs are excluded from the sequential analysis. Older saved comparisons retain their original exact sign-test analysis and are not combined with new sequential results.

## Game records

Open **Game records** to search and filter human games and AI comparison matches, including their recorded moves and win method. The archive is shared by browsers using this local server.

## Test

With Node.js installed, run:

```sh
node --test tests/*.test.js
```
