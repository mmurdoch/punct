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

The computer uses a lightweight connection-potential heuristic. In computer-vs-computer mode, use **Pause computers** to stop between turns. If all pieces are played without a connection, the secondary space-control tiebreaker counts only the central hexagon.

## AI comparison

Open **AI comparison** to run reproducible champion/challenger matches. Each color-swapped pair uses the same seed. Up to 1,000 pairs can be run at once; unfinished games are reported separately at the 200-ply limit. Results include color-specific wins, individual-game duration, median measured AI action time per ply, total wall-clock run duration, and whether a game was won by connecting opposite sides or by central-hexagon control. The selected worker count is remembered for future comparisons.

Expand **Performance diagnostics** in the results to compare stage wall time and process CPU use with summed AI action time, worker runtime, and server event-loop activity. Persistence timings separate match inserts from summary refresh reads, calculations, and writes. CPU figures include worker threads and are process-wide, so simultaneous comparisons share those counters; summary calculation time helps distinguish aggregation work from SQLite access.

After a comparison finishes, its statistical analysis uses an exact two-sided sign test over fully completed color-swapped pairs. Inconclusive results include a sample-size estimate for 80% power to detect a 60/40 pair preference at the 5% significance level. Completed runs with the same champion/challenger, engine version, and move limit are pooled by unique seed; repeated seeds are counted once.

## Game records

Open **Game records** to search and filter human games and AI comparison matches, including their recorded moves and win method. The archive is shared by browsers using this local server.

## Test

With Node.js installed, run:

```sh
node --test tests/*.test.js
```
