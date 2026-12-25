# Buraco Score App — Build Spec

Oct 18, 2026 · @Sherif Elhout

## Overview

A live Buraco scoreboard for a private card group: each of the 4 players follows the score on their own phone, confirms participation and results with a PIN, and every game lands in a shared history. Built once in Expo for iOS and Android, backed by Supabase.

- Users: members of a club (your group). Each person has their own account and PIN.
- Core loop: host picks 4 players → push invite → PIN confirm → live rounds on all 4 phones → both teams confirm the final → stats update.
- Also: spectators, a lobby showing who is playing now, ghost mode for unverified games, tournament mode.
- Done when: a full game can be scored from 4 phones with no manual sync, history survives app reinstall, and a 12-player tournament runs end to end.

## House rules and scoring logic

Scores are entered by hand per round; the app only adds, tracks the 2000 target, and decides the winner.

| Rule | Value | App behaviour |
| --- | --- | --- |
| Deck | 104 cards, 2s are wild | Informational only; no card math |
| Round score | One number per team, can be negative | Entered by one team, confirmed by the other team with PIN before it posts |
| Exact cut | +100 to the player who cuts exactly 11 cards | One-tap button → pick player → +100 line on their team in the current round |
| Target | 2000 | Progress bar per team, points-to-go shown. Reaching it does not end the game: the table is asked to end it or keep playing (extra rounds); the question returns after each later round. Tournament games end at the result. |
| Game ends | First team at ≥ 2000 after a round | Checked only when a round is confirmed, never mid-round |
| Both at ≥ 2000 | Higher total wins | Automatic |
| Equal totals at ≥ 2000 | Play another round | Game stays live; banner says tie, next round decides |
| Undo | Last round or bonus can be reverted | Requires PIN from the other team; kept in audit log |

Config per club, editable by the club owner: target (default 2000), cut bonus (default 100), whether negative rounds are allowed (default yes). Every game stores a copy of the config it was played with, so changing it later never rewrites history.

```latex
\text{team\_total} = \sum_{r} \left( \text{round\_score}_{r} + 100 \cdot \text{exact\_cuts}_{r} \right)
```

## Identity, clubs and PIN

Every player has their own account because push notifications and the live view need a registered device; the PIN is not a login, it is the signature on game actions.

**Accounts**

- Sign-in: username and password (Supabase Auth email/password with a synthetic `<username>@users.buraco.app` address; no SMS, Apple or Google, to keep running costs at zero). Club owners and admins create accounts and set new passwords; self sign-up is off. Players stay signed in on their phone until they sign out. *(Changed 2026-10-20 at the club's request; replaces phone OTP + Apple/Google.)*
- Profile: display name, avatar, preferred language (EN/AR).
- A device registers its Expo push token on login and clears it on logout.

**Clubs**

- A club is a group of players. One owner, members, optional admins.
- Join by 6-character invite code or QR. A player can be in several clubs.
- Lobby, who is playing now, spectating, history and stats are all scoped to the club. Nothing is visible across clubs.
- Club settings hold the scoring config (target, cut bonus).

**PIN**

- 4 digits, set at signup, changeable in profile.
- Required for: accepting a game invite, confirming the other team's round score, confirming the final result, approving an undo, retro-confirming a ghost game.
- Stored as a salted hash (bcrypt) in a table only reachable through a Postgres function; the client never reads the hash. Verification runs server-side (`verify_pin(user_id, pin)` RPC).
- 5 wrong attempts → 15-minute lockout; reset PIN after re-entering the account password.
- PIN prompt on the player's own phone only. Nobody types another person's PIN on a shared device; that is what ghost mode is for.

**Roles inside a game**

- Host: creates the game, picks players and teams, can cancel before it goes live.
- Scorekeeper: one per team by default (the host and the first confirmed opponent); either can be reassigned from the game menu. Prevents two people typing the same round.
- Spectator: read-only.

## Game lifecycle and ghost mode

A game moves through five states; every transition is written server-side so all four phones agree.

&#91;embedded content: game state machine · 4 main states, 4 exits\]

The dashed path is ghost mode: it skips the invite step and lands in Finished as unverified until the real players confirm with their PIN.

**Steps**

1. Host taps New game, picks 4 club members (self included), drags them into Team A and Team B, picks normal or ghost.
2. Normal: game is `inviting`. The other 3 get a push. Each opens it and enters PIN → `confirmed`. Invite expires after 10 minutes; host can swap a player or switch to ghost.
3. All 4 confirmed → `live`. The game appears in the club lobby as playing now.
4. Each round: scorekeeper of one team enters both scores → the other team's scorekeeper sees a confirm sheet → PIN → round posts to all phones. Exact-cut +100 is a single tap, visible to all, and is included in that round's confirmation.
5. A team reaches 2000 at round confirmation → app proposes the result. Both scorekeepers confirm with PIN → `finished`, stats update. Tie at ≥ 2000 keeps the game live for one more round.
6. Host can cancel while `inviting`; once `live`, abandoning needs both scorekeepers' PIN and the game is stored as `abandoned` (no stats).

**Ghost mode**

- Starts instantly, no invites. Seats can be real members (unconfirmed) or guest names.
- Identical live screen and round flow, but round and final confirmations are single-tap, no PIN.
- Result stored with `verified = false`. Shows in history with a ghost badge; excluded from rankings, win rates and tournament standings.
- Any real member in a ghost game gets a push afterwards: Confirm this result? PIN → their seat is verified. When all real seats are verified the game counts as normal. Guest seats never verify.
- Use cases: a guest at the table, a dead phone, a quick casual game.

## Live score, lobby and spectating

Supabase Realtime carries everything live; the database is the single source of truth and the phones are views of it.

| Need | Mechanism | Detail |
| --- | --- | --- |
| Live score on 4 phones | Postgres Changes on `rounds`, `round_lines`, `games` filtered by `game_id` | Client subscribes on open, refetches on reconnect |
| Pending confirmation prompt | Same subscription + local rule: row with `status = pending` and my team ≠ entering team | Confirm sheet pops on the scorekeeper's phone only |
| Who is playing now | Lobby query `games where club_id = ? and status in (inviting, live)` + Postgres Changes on `games` | Card per game: 4 avatars, score, round number, spectator count |
| Spectators | Same game subscription, read-only; Realtime Presence channel `game:<id>` for count and names | Any club member; no PIN |
| Online members | Presence channel `club:<id>` | Grey/green dot in player picker |
| Push | Expo Notifications → APNs/FCM via Supabase Edge Function triggered by DB webhook | Events listed in Push notification events |

**Live screen**

- Top: Team A vs Team B totals, progress bars to 2000, points-to-go.
- Middle: round list, newest first, each row showing A score, B score, cut bonuses, who confirmed.
- Bottom: Enter round (scorekeepers only), +100 exact cut, menu (undo, reassign scorekeeper, abandon).
- Spectators see the same without the bottom bar.

**Offline and conflicts**

- Writes go through an outbox: a round entered with no signal is saved locally, marked Sending, and posted when the connection returns. The other phones cannot confirm until it lands, which is the correct behaviour.
- If two scorekeepers enter the same round number, the second insert fails on a unique constraint `(game_id, round_no)` and the client shows the first entry for confirmation instead.
- Last-updated timestamp on the live screen; a red bar if the subscription has been down more than 10 seconds.

## Tournament mode

A tournament is a scheduler on top of normal games: it creates the matches, assigns tables, and ranks the results. Every match is a regular verified game, so the live screen, confirmations and history are reused unchanged.

**Setup (organizer)**

- Name, date, format, partnership mode, round length, target (defaults to club target, often lowered to 1500 for time).
- Entrants: pick club members. Pairs mode needs an even count; individual mode needs a multiple of 4 (organizer can add a ghost seat to fill a table).

| Format | Best for | How rounds are built |
| --- | --- | --- |
| Round-robin | ≤ 6 pairs | Every pair meets every other pair once |
| Swiss | 8 to 40 players, fixed evening | Round 1 random; each next round pairs teams with equal match points who have not met |
| Knockout | Finals day | Bracket seeded from a Swiss or round-robin stage, single elimination |

**Partnership mode**

- Fixed pairs: a pair is the ranked unit for the whole event.
- Rotating partners (individual): each round the engine forms new pairs and tables; the ranked unit is the player. Pair repeats are minimized.

**Scoring and ranking**

- Match points: win 2, draw 1, loss 0. A draw only exists when a round is stopped by the clock with equal totals.
- Tiebreak order: match points → sum of point differential (capped at ±1000 per match) → head-to-head → total points scored.
- Timed rounds: a visible clock per table; when it expires the current round of play is finished and the match is scored as it stands. Target can still end it earlier.
- Standings update live after each match confirmation; leaderboard screen in the tournament tab.

**Operations**

- Table assignment shown on each player's phone with a push: Round 3, Table 2, you and X vs Y and Z.
- Organizer can substitute a player (late arrival), skip a bye, or edit a result with a reason; all edits logged.
- Export: standings and all match results as CSV, shareable from the app.

## History and stats

History is the list of games; stats are views computed from verified games only, so a ghost game never moves a ranking until its players confirm it.

**History**

- Club timeline of finished games, newest first: date, teams, final score, rounds played, ghost or verified badge.
- Game detail: every round with scores, cut bonuses, who entered and who confirmed, undo log.
- Filters: my games, by player, by date range, verified only, tournament only.

**Player stats (verified games)**

- Games played, wins, win rate.
- Average points per game, average per round, biggest win margin, longest game (rounds).
- Exact cuts: count and per-game rate.
- Best partner (highest win rate together, minimum 5 games) and toughest opponents.
- Current streak and best streak.

**Pair stats** for any two players who have teamed: games, win rate, average score.

**Head-to-head** between two players or two fixed pairs.

**Club board (Players tab)**: counts every game, online card games included (a separate Cards board shows those alone). Ranked by **win %** (wins ÷ games) among members with at least 5 counted games; ties go to more games, then name. Members with 1–4 games are listed after them as "New" (most games first), members without a game last. Highlight cards above the board: best win % (5+ games), current win streak, best win streak, biggest win margin, most exact cuts, most games; a tie goes to fewer games. (`public.club_ratings`, an Elo rating, exists in the database but is not shown.)

**Season leaderboard view** (`v_leaderboard`): win rate with a minimum of 10 games, games played and points differential; season reset optional (organizer sets a season start date).

Stats live in Postgres views (`v_player_stats`, `v_pair_stats`, `v_h2h`) refreshed on read; at this volume no materialization is needed.

## Data model

Fourteen tables; `games` is the hub. All ids are UUIDs, all tables carry `created_at`, and Row Level Security scopes every read to clubs the user belongs to.

| Table | Key columns | Notes |
| --- | --- | --- |
| profiles | id (= auth.users.id), display\_name, avatar\_url, lang | One per account |
| pins | user\_id, pin\_hash, failed\_attempts, locked\_until | No client read; RPC `verify_pin` only |
| devices | user\_id, expo\_push\_token, platform, last\_seen | Several per user |
| clubs | id, name, owner\_id, invite\_code, target\_score (2000), cut\_bonus (100), allow\_negative | Config lives here |
| club\_members | club\_id, user\_id, role (owner / admin / member), joined\_at | Unique (club\_id, user\_id) |
| games | id, club\_id, host\_id, mode (normal / ghost), status (draft / inviting / live / finished / abandoned / expired), config\_snapshot jsonb, verified bool, winner\_team, started\_at, finished\_at, tournament\_match\_id null | `config_snapshot` freezes target and bonus |
| game\_seats | game\_id, seat (1–4), team (A / B), user\_id null, guest\_name null, invite\_status (invited / confirmed / declined), confirmed\_at, is\_scorekeeper, verified\_at | 4 rows per game; user\_id or guest\_name required |
| rounds | game\_id, round\_no, team\_a\_score, team\_b\_score, entered\_by\_seat, status (pending / confirmed / voided), confirmed\_by\_seat, confirmed\_at | Unique (game\_id, round\_no) |
| round\_lines | round\_id, type (cut\_bonus), seat, points (100) | One row per exact cut |
| game\_events | game\_id, type, actor\_seat, payload jsonb | Audit log: undo, reassign, abandon, verify |
| tournaments | id, club\_id, organizer\_id, name, format (round\_robin / swiss / knockout), pairing (fixed / rotating), round\_minutes, target\_score, status, season\_id null |  |
| tournament\_entries | tournament\_id, user\_id, pair\_id null, seed | Pair\_id groups fixed partners |
| tournament\_rounds | tournament\_id, round\_no, starts\_at, ends\_at, status | Clock per round |
| tournament\_matches | tournament\_round\_id, table\_no, team\_a\_entries uuid\[\], team\_b\_entries uuid\[\], game\_id, result (a / b / draw), points\_a, points\_b | One game per match |

Derived views: `v_game_totals` (sum of rounds and lines per team), `v_player_stats`, `v_pair_stats`, `v_h2h`, `v_tournament_standings`.

Key constraints and functions

- `games.status` transitions enforced by a trigger: only the paths in the lifecycle diagram are allowed.
- `confirm_round(round_id, pin)` RPC: verifies PIN, checks the caller is the opposing scorekeeper, marks confirmed, recomputes totals, and sets `games.status = finished` plus `winner_team` when a team is at or over target and totals differ.
- `verify_pin` increments `failed_attempts` and sets `locked_until` after 5 failures.
- RLS: club members read club data; only seats write to their game; only the organizer writes tournament rows.

## Tech stack and architecture

One Expo codebase on top of Supabase; business rules live in Postgres functions so no phone can post an inconsistent score.

&#91;embedded content: system architecture · app, Supabase services, push\]

The app never computes a result it then uploads: it calls an RPC, Postgres validates and writes, Realtime fans the change out to every phone, and a trigger queues any push.

| Layer | Choice | Why |
| --- | --- | --- |
| App | Expo SDK (React Native, TypeScript), Expo Router | One codebase, iOS + Android, OTA updates with EAS Update |
| State and data | TanStack Query + Supabase JS client; Realtime subscriptions invalidate queries | Simple, cache-first, reconnect-safe |
| Local persistence | expo-sqlite via Drizzle for history cache and the write outbox | Works at the table with no signal |
| Auth | Supabase Auth: username + password, accounts created by club admins | No per-message SMS cost, no third-party login |
| Database | Supabase Postgres with RLS, triggers and RPCs | Rules enforced server-side |
| Realtime | Supabase Realtime: Postgres Changes + Presence | Live score, lobby, spectators |
| Push | Expo Notifications; Supabase Edge Function (Deno) triggered by database webhooks calls the Expo Push API | No separate push server |
| Builds and stores | EAS Build + EAS Submit; TestFlight and Play internal testing | Store pipelines without a Mac |
| i18n | i18next with EN and AR; RTL via `I18nManager`, tested on both | Bilingual from day one |
| Monitoring | Sentry for app crashes; Supabase logs for RPC errors |  |

**Project layout**

- `apps/mobile` Expo app: `app/` routes, `features/` (auth, clubs, game, tournament, stats), `lib/` (supabase, realtime, outbox, pin).
- `supabase/` migrations, functions (`push-dispatch`, `invite-expiry`), seed data.
- `packages/shared` TypeScript types generated from the schema plus the pure scoring helpers (`totals`, `isFinished`, `winner`) with unit tests.

**Security notes**

- PIN never leaves the device in clear text more than once per action; sent over TLS to the RPC, compared against bcrypt hash, never logged.
- Service-role key only in Edge Functions. The app uses the anon key with RLS.
- Invite codes rotate on demand by the club owner.

## Screens and navigation

Four tabs plus modal flows; the live game screen is the only one that must be fast and fat-finger-proof.

| Screen | Route | Contents |
| --- | --- | --- |
| Onboarding | /auth | Username + password → name, avatar, language → set PIN → join or create club (players added by an admin are already in the club) |
| Lobby (tab) | /club | Playing now cards, online members, New game button, club switcher |
| New game (modal) | /game/new | Pick 4 members, drag into teams, normal or ghost, Start |
| Invite pending | /game/\[id\]/invite | 4 seats with status, countdown, swap player, switch to ghost |
| PIN sheet | component | 4-digit pad, biometric shortcut optional, error and lockout states |
| Live game | /game/\[id\] | Totals, progress bars, round list, Enter round, +100 exact cut, menu |
| Enter round (sheet) | component | Two numeric fields, sign toggle, preview of new totals, Send for confirmation |
| Confirm round (sheet) | component | Shows both scores and any cut bonus, Confirm with PIN or Dispute |
| Game over | /game/\[id\]/result | Winner, final totals, both-team PIN confirm, share card |
| History (tab) | /history | Game list with filters; tap → game detail |
| Game detail | /history/\[id\] | Rounds, bonuses, confirmations, audit log, verify button for ghost seats |
| Stats (tab) | /stats | My stats, leaderboard, pair stats, head-to-head picker |
| Tournaments (tab) | /tournaments | List, create (organizer), detail with rounds, tables, standings, clock |
| Profile | /profile | Name, avatar, language, change PIN, devices, leave club |

Design rules

- Live screen: numbers at 40pt or larger, team colours consistent across the app, every action within thumb reach, no destructive action without a sheet.
- Arabic layout mirrored, numerals follow device locale, team labels A/B stay Latin to avoid confusion at the table.
- Dark mode default: card tables are usually in dim rooms.

## Push notification events

Every push comes from a database change: a trigger writes to `notification_queue`, the `push-dispatch` Edge Function sends it through Expo and marks it delivered.

| Event | Recipients | Message | Deep link |
| --- | --- | --- | --- |
| Game invite | 3 invited players | Omar invited you: you and Sara vs Ahmed and Nour. Confirm with PIN | /game/\[id\]/invite |
| Invite expiring | Players not yet confirmed, at 2 minutes left | Your seat expires in 2 minutes | /game/\[id\]/invite |
| Game started | Club members who opted in | Omar and Sara vs Ahmed and Nour just started | /game/\[id\] |
| Live score | Every club member, after every counted round (not on a phone with the game open) | A 1240 – 980 B. Round 5: Omar and Sara vs Ahmed and Nour. Replaces the previous score | /game/\[id\] |
| Comment mention | A member @mentioned in a game comment (any member, at the table or not) | Sara mentioned you: @AK come watch | /game/\[id\] |
| Game comment | The game's players and earlier commenters, not the author (not on a phone with that game open) | Sara commented: Great cut! | /game/\[id\] |
| Round awaiting your confirmation | Opposing scorekeeper, only if app is backgrounded | Round 4: 350 vs 220. Confirm? | /game/\[id\] |
| Final result awaiting confirmation | Both scorekeepers, if backgrounded | Team A wins 2010 to 1840. Confirm with PIN | /game/\[id\]/result |
| Ghost game to verify | Real members in a ghost game, after finish | Confirm last night's result? | /history/\[id\] |
| Tournament table assignment | Entrants, each round | Round 3, Table 2: you and X vs Y and Z | /tournaments/\[id\] |
| Tournament round clock | Entrants, 5 minutes before end | 5 minutes left in round 3 | /tournaments/\[id\] |
| Undo requested | Opposing scorekeeper | Omar wants to undo round 4 | /game/\[id\] |

Rules

- Pushes about a live game are suppressed when that game is open on screen; the in-app sheet is enough.
- Game-started and tournament pushes are per-user toggles in Profile.
- Message text is sent in the recipient's language.

## Cards tab: playable Buraco

A new tab where four club members play Buraco on their own phones. Everything above stays as it is; each card game drives a normal scoreboard game, so live score, history, stats and notifications keep working. Status: phases 1–4 built.

### Rules: Professional, Direct, Makart

The club plays the "Professional" variant with Direct closing and the Makart option (the same variant offered by common Buraco apps; we implement the rules only, with our own design).

**Cards and deal**
- Two French decks without jokers: 104 cards. The **2 is the only wild card**.
- Each player gets 11 cards, dealt one at a time. Two extra piles of 11 cards (the **morto**) are set aside.
- 2 vs 2, partners sit opposite. (1 vs 1 can come later.)

**A turn**
1. Draw the top card of the stock, **or** take the **whole discard pile**.
   - **Makart:** a player with exactly 1 card in hand may not take a discard pile of exactly 1 card; they must draw from the stock.
   - **No throw-back:** a player who takes a discard pile of exactly one card may not discard that same card in the same turn. After taking a pile of two or more cards, any card may be discarded.
2. Meld: lay down new combinations and/or add cards to the team's combinations already on the table.
3. Discard one card (except when finishing "on the fly", below).

**Combinations (melds)**
- A **run**: 3 or more cards of the same suit in order (5♥ 6♥ 7♥).
- A **set**: 3 or more cards of the same value, any suits (7♣ 7♦ 7♠).
- At most **one wild 2** per combination. A 2 sitting in its own place in a run (A♥ 2♥ 3♥) is a natural card, not a wild.
- Combinations belong to the team; both partners can add to them.

**Buraco (7+ cards; the "canasta")**
- **Clean** (no wild 2, or the 2 only in its own place): +200.
- **Dirty** (a wild 2 not in its own place): +100. Once a buraco has been dirty it stays dirty, even if the 2 is later moved to its own place.
- A buraco made entirely of 2s ends the game at once as a win for that team.

**Taking the morto (Direct)**
- A player takes a morto only by playing **all** the cards in hand **"on the fly"**: everything melded, no discard. Running out by discarding the last card does **not** give the morto.
- To take the morto the team must already have **at least one buraco**.
- The player picks up the morto and keeps playing with it in the same turn.

**Closing the hand (Direct)**
- After the team has taken its morto, a player closes by playing all their cards **on the fly** (no discard).
- The team needs at least one buraco to close.

**Card values**
| Card | Points |
| --- | --- |
| 3, 4, 5, 6, 7 | 5 |
| 2, 8, 9, 10, J, Q, K | 10 |
| A | 15 |

**Scoring a hand** (per team)
- \+ value of every card in the team's combinations
- \+ 200 per clean buraco, + 100 per dirty buraco
- \+ 100 for closing
- − 100 if the team never took a morto
- − value of every card left in the team's hands whenever the hand ends (a closing by either team, including the closer's partner, or the stock running out)
- **No buraco:** a team that ends the hand without a single buraco (clean or dirty) scores exactly −200 for that hand, instead of all the lines above (its table cards, morto and hand do not count). The summary shows those lines struck through.

Each hand's two team scores become one round of the linked scoreboard game (no PIN, entered by the server). The game ends at the club target (2,000) with the usual "end game or keep playing" question. The exact-cut bonus does not exist online.

**Also agreed**
- Ace: low (A 2 3) or high (Q K A), never wrap-around (K A 2). With two aces, one run can hold both ends (A … K A).
- **75 points rule** (on): a team that starts a hand with 1,000+ points must score at least 75 in that hand. Missing it costs 20 points, and the minimum rises by 20 for its next hand (95, 115, …) until met; meeting it resets the minimum to 75.

**Engine details** (our choices where the variant is silent; change on request)
- The discard pile starts with one card turned up; the stock is the remaining 37 cards.
- While a morto is left on the table, emptying a hand on the fly takes it: a team that goes out a second time before the other team has taken theirs takes the second morto too, and the other team then has none (−100). Once no morto is left on the table (taken, or turned into the stock), emptying a hand on the fly closes the hand.
- Discarding your last card is never allowed (Direct): after a play a player keeps at least 2 cards (so they can still discard) or none (on the fly). A turn's melds can be sent together so the cards in between don't count.
- If the stock runs out, an untaken morto becomes the stock; when none is left, the hand ends without a closing bonus.

### Build phases
0. Rules spec (this section).
1. Rules engine in `packages/shared` (pure TypeScript, deterministic, heavily tested; bot-vs-bot simulations).
2. Practice mode (built): you and a computer partner against two computer players, fully on the phone, no sign-in. Hands repeat to 2,000 with the 75 points rule. The computer players (`packages/shared/src/cards/bot.ts`, also used by the server when a turn times out) plan each whole turn using only what a player can see: they race to the first buraco and the morto, decide on the pile by the situation (a single card too, when it helps or would hand the next player two), keep 2s for clean buracos where they can, and throw what the next player is least likely to want. The deal is an even shuffle with no seat favoured (`engine.test.ts` checks it). Cards tab home + `/cards/practice` (`apps/mobile/src/features/cards`).
3. Online tables (built): a club member opens a table from the Cards tab; members pick seats (0 and 2 are team A, 1 and 3 team B; play goes 0 → 1 → 2 → 3) and anyone seated starts once all four are in. Every action goes to the `card-table` Edge Function, which runs a generated copy of the shared engine (`pnpm cards:sync`; `cards-parity.test.ts` fails if it is stale) and saves through `card_table_commit` with a version check, so a late move is refused, never lost. Tables: `card_tables` (status waiting → playing → finished, or abandoned; `view` is what everyone may see), `card_table_seats`, `card_hands` (RLS: your own hand only), `card_table_secrets` (every card; no client access). Seats: `create_card_table`, `sit_card_table`, `leave_card_table`; `end_card_table` (a seated player or a club owner/admin) closes it for everyone. Realtime keeps the table live; members not seated see the score only. Tables untouched for 12 hours drop off the list. Turn timer: whoever opens a table picks 30, 45 or 60 seconds a turn, or none (`card_tables.turn_seconds`). The Edge Function writes the turn's deadline into the view (it holds through the player's moves and restarts when the turn passes); once it has passed, any seated player's app sends `timeout` and the computer plays that turn (the server checks the time itself). Practice mode has no timer.

   Table layout: card tables are played sideways. Opening one turns the screen to landscape (`expo-screen-orientation`, `src/lib/orientation.ts`; the rest of the app stays upright), and where the app cannot turn the screen itself (the web app, or an APK built before that module) an upright phone shows "Turn your phone sideways" instead; APKs without the module keep the upright layout. Sideways: the side players at the edges with their cards (backs and count), the partner across the top with a score box per team, our combinations on one half and theirs on the other, a strip with the stock, the whole open pile and the status above the hand, and the hand in a tray along the bottom (avatar and turn timer at its start, sort buttons at its end) running off the bottom edge; combinations are columns unless columns cannot fit; a card you just drew or took waits at the end of your hand until your turn is over; the drag runs on the UI thread and cards slide into place; combinations size themselves to fill their half without scrolling (`meldFit`).
4. Score link (built): when an online table finishes, `card_table_commit` saves it through `record_card_game` as a normal game (`games.card_table_id`): finished and verified, the four players in their teams, one confirmed round per hand (hand score plus the 75 points rule penalty), and the club gets the usual "game over" push. It then counts in history, stats and the club board like any game. Such games are marked `games.from_cards` (kept even if the table is later deleted), snapshot the card target of 2,000, and their rounds cannot be edited (the server scored them). A failure while saving the game never stops the table from finishing. The member who opened a table may delete their account (`card_tables.created_by` becomes null). Tables ended early do not count, and practice games never reach the server. The Players tab also has a **Cards** board, ranked the same way over online card games only (`v_card_player_stats`).
   Watching (built): a club member who is not playing picks **one** player at a running table and sees that player's hand only (`watch_card_table`, `card_table_watchers`; a `card_hands` policy lets them read that one seat). The choice is final for that table, so nobody can collect several hands and pass them on. Watchers cannot move, deal or end the table.
   Replays (built): every saved move is kept as a frame (`card_table_frames`: the public view plus all four hands; hand results only where a hand ended). Club members can read frames only once the table is over (finished or ended early), and only for 3 days after the table's last activity (`card_replay_days()`); older frames are deleted when another table finishes (a table still being played keeps its frames). The replay screen (`/cards/replay/[id]`, sideways) shows every hand face up, both teams' combinations, the pile and the last move, with step, hand-skip and play controls; recent games are listed under the club tables.
5. Screenshot notices (built, app 1.2.0): when anyone at an online table (a player or a watcher) takes a screenshot on a phone, everyone at that table sees "<name> took a screenshot" for a few seconds (the person who took it is told that everyone saw). The app listens with `expo-screen-capture` and calls `report_card_screenshot(p_table_id)`, which checks the caller is seated or watching and the table is running or just finished, records it in `card_table_screenshots` (RLS: readable only by that table's players and watchers; no direct writes) and Realtime fans it out. At most one notice per person per table every 10 seconds. Limits: Android 14 and later and iPhone apps detect screenshots by themselves; Android 13 and older only after the player allows access to photos (asked once when a table opens; refusing it means no notices from that phone); **the web app cannot detect screenshots at all** (browsers do not tell pages), so players in a browser, and anyone using a second device or camera, are not caught. Screen recording is not detected. Practice tables report nothing. Still planned: an "unprotected device" badge for browser players and a club setting limiting tables to protected devices.
6. Voice (built, app 1.2.0): live voice between the people at an online table (`apps/mobile/src/features/cards/voice`). Your microphone is **muted by default**; nothing is recorded and no permission is asked until you tap the microphone button. The table's sound button opens one panel with three named switches: **Game sounds** (the card sounds), **Players' voices** (the others' voices, on your device only) and **My microphone** (players only; watchers are told they can listen, not talk). The microphone also has a one-tap button beside your hand. A switch tapped while voice is still connecting is kept and applied once it has; a blocked microphone opens the panel with a message saying how to allow it. A small mark on each avatar shows whose microphone is muted, open, or speaking right now. Computer seats and practice tables have no voice. Partners can say anything, as at a real table; the club decides what is fair.
   Watchers listen only. This is enforced three times, not just by hiding the button: the watcher's app never opens a microphone and its connections only receive; the server (`card_voice_signal`) refuses a watcher's offers and any answer that would send sound, and stamps every message with the sender and their real role; and a player's app never plays sound from anyone the table's seats do not list as a player. Watchers do not connect to each other.
   How: peer-to-peer WebRTC (at most four players, each connected to each other, plus one-way connections to watchers); `react-native-webrtc` in the phone apps, the browser's own WebRTC in the web app. Signalling never goes client to client: the app calls `card_voice_signal(p_table_id, p_to, p_kind, p_data)`, which checks the caller and broadcasts on the private Realtime topic `card-voice:<table id>`; an RLS policy on `realtime.messages` lets only that table's players and watchers join it, and nobody can send on it directly. Voice is never stored and does not pass through our servers (unless relayed by TURN, encrypted).
   Connection servers come from the `ice-servers` Edge Function (members of the table only): public STUN always, plus Cloudflare TURN credentials (6 hours) when the Supabase secrets `CLOUDFLARE_TURN_KEY_ID` and `CLOUDFLARE_TURN_API_TOKEN` are set. Without them voice is STUN only, which fails between some networks (mobile data with carrier NAT, strict Wi-Fi); set the two secrets if players cannot hear each other. Not built: push-to-talk, per-player volume. On Android sound is sent to the loudspeaker; a native iPhone build is untested.
7. Polish: tutorial.

## Build phases and Claude Code hand-off

Four phases, each shippable to TestFlight on its own; phase 1 is playable in a week of evenings.

1. **Core scoring, single device.** Expo project, EN/AR shell, Supabase schema (clubs, games, seats, rounds, round\_lines), ghost-mode game with manual rounds, +100 cut, 2000 target and tie rule, local history. Gate: one real game scored start to finish, totals match paper.
2. **Accounts, PIN, live.** Username/password accounts, PIN RPCs, club invite codes, invite flow with push, live subscriptions on 4 phones, opposing-team confirmation, lobby with playing now and spectators, outbox for offline writes. Gate: a game on 4 phones with aeroplane mode toggled mid-game and no divergence.
3. **History and stats.** Game detail with audit log, ghost retro-verification, player/pair/h2h views, leaderboard, filters. Gate: stats match a hand count over 20 games.
4. **Tournament mode and release.** Formats, pairing engine with tests, table assignment pushes, round clock, standings, CSV export; store listings, privacy policy, Sentry; EAS Submit to App Store and Play. Gate: a 12-player Swiss event run live.

**Claude Code hand-off**

- Put this doc in the repo as `docs/SPEC.md` and point `CLAUDE.md` at it with three rules: scoring logic only in `packages/shared` and Postgres functions; every schema change is a migration; every RPC has a test.
- First prompt: scaffold the monorepo (Expo + Supabase CLI + shared package), write the phase 1 migration from the Data model table, and generate types.
- Keep the pairing engine and scoring helpers pure TypeScript with Vitest tests before any UI.

**Open items**

- [x] ~~SMS provider for OTP in Qatar~~: dropped, sign-in is username + password
- [ ] App name and icon
- [ ] Should spectators be allowed from outside the club via a share link (default no)
- [ ] Tournament default target 1500 or 2000
- [ ] Season boundaries for the leaderboard
