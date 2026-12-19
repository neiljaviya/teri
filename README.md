# Teri

Teri is the Gujarati team trick-taking card game, built to play online with friends on phones, iPads and computers. One person creates a room, shares the five-letter code or invite link, everyone takes a seat, and the game deals, scores and enforces the rules.

It is a plain static website (HTML, CSS and JavaScript, no build step), so it runs on GitHub Pages. Rooms sync through a free Firebase Realtime Database.

## 1. Put it on GitHub Pages

1. Create a new repository on GitHub (for example `teri`) and upload everything in this folder, keeping the folder structure.
2. In the repository, open **Settings › Pages**. Under **Build and deployment**, choose **Deploy from a branch**, pick `main` and `/ (root)`, and click **Save**.
3. After a minute the site is live at `https://<your-username>.github.io/teri/`.

Out of the box the site runs in **local test mode**: every browser tab on the same device is a separate player. Open six tabs to try a full game before you connect Firebase.

## 2. Turn on online play (Firebase, free)

1. Go to the [Firebase console](https://console.firebase.google.com/) and create a project. Google Analytics is not needed.
2. **Security › Authentication**: click **Get started**, open **Sign-in method**, and enable **Anonymous**. Players never create accounts; each device gets an anonymous ID so the game knows whose cards are whose.
3. **Databases & Storage › Realtime Database**: click **Create database**, pick a location near your players, and start in **locked mode**.
4. Open the database's **Rules** tab, replace everything with the contents of [`database.rules.json`](database.rules.json), and click **Publish**.
5. Open **Project settings** (gear icon) › **General** › **Your apps**, click the web icon `</>`, register an app (no hosting needed), and copy the `firebaseConfig` object.
6. Paste it into [`js/config.js`](js/config.js) in place of `null`. Check that it contains `databaseURL`; if it doesn't, copy the URL shown at the top of the Realtime Database **Data** tab.
7. Commit the change. Reload the site: the "Local test mode" note on the home screen disappears and rooms now work across devices.

The Firebase web config is not a password; it is meant to be public. What protects the game is the rules file you published in step 4.

Every device reads `js/config.js` fresh each time the page opens, so a change to it takes effect on the next reload. To check that two devices are on the same setup, look at the bottom of the home screen: online it says "Online through Firebase project …", and in test mode a red "Test mode: this device only" label appears under the title. Rooms made in test mode exist only in that one browser, so other devices can't join them.

The free Spark plan allows 100 simultaneous connections, which is about a dozen full 8-player tables at once.

## 3. Set up the admin panel

The admin panel is at your site address with `?admin` on the end (for example `https://neiljaviya.github.io/teri/?admin`), or from the small **Admin** link at the bottom of the home screen. Only the email in `js/config.js` (`adminEmail`) can use it, and `database.rules.json` enforces the same email on every change, so if you ever change the admin email, change it in both files.

1. In Firebase, open **Security › Authentication › Sign-in method**, choose **Add new provider › Email/Password**, turn it on and save. Leave Anonymous on too; players still use it.
2. Open the **Users** tab, click **Add user**, and enter the admin email and a password of your choice.
3. Publish the latest `database.rules.json` again (**Realtime Database › Rules**): the admin, chat and room clean-up features need it.
4. Open `?admin`, sign in, and you're in. **Forgot password** emails you a reset link.

Signing in to the admin panel doesn't change your player identity, so you can stay in a game in another tab.

From the admin panel you can:

- **Dealing**: switch between *Shuffled* (a perfect shuffle, one card at a time) and *Real-life* (see below), and set how many hand shuffles happen between rounds.
- **Scoring**: *Each team* (two separate scores) or *One total* (see below). A change applies from the next new game in each room.
- **Chat**: add or delete quick messages, and allow or block typed messages.
- **Stickers**: upload pictures, paste one you've copied, or pick a WhatsApp chat export (.zip) to bring in every sticker in it at once. Animated stickers (WebP, GIF or APNG up to 500 KB) keep moving; duplicates are skipped. Stickers live in the database, so you don't need Firebase Storage or a paid plan. Players only download a small preview of each sticker, plus the full sticker when someone sends it.
- **Rooms**: see open rooms, close one, choose how long an empty room lives, and clear out rooms made before room expiry existed.

### Real-life dealing

When the admin picks *Real-life*, Teri deals the way people do at a table:

- Everyone gets 9 cards, then 8, then 8, starting with the player who gets the first card.
- One player on each team (the first to win a trick for that team) collects the team's tricks. Each trick is swept up in no particular order, and you can see the team's trick count on that player's seat.
- At the end of the round, both teams' piles and any unplayed hands are picked up in random order and stacked together.
- The stack then gets the set number of riffle shuffles and a cut, and is dealt 9, 8, 8 again.

The first round of every game uses a freshly shuffled pack. Fewer shuffles leave more same-suit clumps from the last round, so hands tend to be more lopsided; in testing, the longest suit in a hand averaged 11 cards with two shuffles against 10.3 with a perfect shuffle. Seven riffles is about as mixed as a perfect shuffle.

### One total scoring

With *One total*, there is a single shared total that sits with one team at a time. The points a losing team takes first cancel the other team's points. If Team A holds 50 and Team B loses a round worth 40, Team A is left with 10. If Team B had lost 60 instead, Team A would drop to 0 and Team B would hold 10. If the total reaches the losing score while a team holds it, that team loses.

### Who gets the first card

In the first round of a game a random player gets the first card. After that it goes to the next player of the team that is ahead (the team with fewer points), counting round the table from last round's first player. If the scores are level, it moves one seat on. This applies with both kinds of scoring. The player after the first-card player bids first, and the first-card player bids last.

## Bots

The host can fill seats with computer players. In the lobby, tap **Bots** to choose a level and fill every empty seat, or tap a single empty seat to sit there or add one bot. Tap a bot to change its level (also mid-game) or remove it (in the lobby).

| Level | How it plays |
| --- | --- |
| Easy | Plays a random legal card 4 times in 10, only bids with 10 or more of a suit, never challenges. Knows one trick: leading its shortest suit. |
| Medium | Leads short suits and pulls trumps. Before bidding it imagines the deal played out 24 times. |
| Hard | Also counts every card, tracks who has run out of what, and plays with its partner. Imagines 60 deals before bidding. |
| Extreme | Everything Hard does. Before each card it also plays out up to 240 possible deals of the cards it can't see, and switches to another card only when that clearly does better. |

Bots play fair: each one sees only its own cards, the bidding and the cards played, exactly like a person in that seat. They run on the host's device, so keep Teri open there. If the host leaves, whoever takes over as host takes the bots over too. Someone who joins mid-game can tap **Replace Bot …** to take a bot's seat.

### How the bots learned to play

Each tactic below was tested in self-play: thousands of saved deals, each played twice with the teams swapped, so the luck of the cards cancels out. A tactic stayed only if it won more points than playing without it, and was checked again on fresh deals it was never tuned on. In all, about three million rounds were simulated. "Points per deal" below is how many more points a deal's worth of play cost the other team.

**Medium** (no memory beyond its own hand)

- *Pull trumps*: when its team probably holds most of the trumps still out, it leads trumps to strip the other team of theirs. It leads a low trump unless its top trump can't be beaten. On its own this was worth about 3.8 points per deal, the biggest single tactic for a bot that doesn't count cards.
- *Short-suit lead*: when it holds at least two trumps, it leads its shortest side suit (up to 3 cards, top card first), so it runs out of that suit and can trump it later. Worth about 2.3 points per deal on its own.
- *Support*: it considers bidding its partner's suit when it has five or more cards there.

**Hard** (adds memory and counting)

- *Card counting*: it knows how many copies of every card are still out, so it knows when an ace (or a king, once the aces are gone) can't be beaten.
- *Duck*: when its best card would probably be beaten by someone still to play, it keeps it back and plays low. This was the biggest gain for Hard, about 3.2 points per deal.
- *Cash sure winners*: it leads a card nobody can beat while that's still true.
- *Partner's voids*: it remembers which suits its partner has run out of and leads them, so the partner can trump.
- *Force*: on defence, it leads suits the bidding team has run out of, so they burn their trumps.
- *Overtake*: if its partner's card is about to be beaten, it plays over it with a card nobody can beat.
- *Discards*: with trumps in hand it throws away from its shortest suit (to trump that suit later). With no trumps left it throws from its longest suit.
- *Careful bidding*: it imagines the deal played by strong players, not average ones, and bids only with a clear margin. The previous bots made just over half their contracts. Hard now makes about 8 in 10.

**Extreme** adds the search described in the table, and imagines 120 deals before bidding.

Some ideas lost in testing and were left out:

- Steering clear of suits an opponent has run out of cost 0.4 to 1.1 points per deal. Making them trump costs them a trump, which is why *Force* works.
- Assuming a player who bid a suit is long in it made bidding over-confident, costing about 4.7 points per deal.
- Trumping a partner's trick to save it, and rushing out high cards when one trick decides the round, made no clear difference.

Bot against bot over whole rounds, with teams swapped on the same deals (6 players unless noted):

| Match | Points per deal | Rounds won |
| --- | --- | --- |
| Medium vs Easy | +14.3 | 71% |
| Hard vs Medium | +7.1 (8 players: +9.1) | 61% (8 players: 60%) |
| Extreme vs Hard | +15.0 (8 players: +11.8) | 71% (8 players: 71%) |
| New Medium vs previous Medium | +4.2 | 57% |
| New Hard vs previous Hard | +7.2 | 61% |
| New Extreme vs previous Extreme | +10.0 | 61% |

The lab scripts aren't part of the site; the tactics, their switches and each level's settings are all in [`js/bots.js`](js/bots.js) (`TACTICS` and `LEVELS`).

## Chat and stickers

### Bringing in WhatsApp stickers

1. In WhatsApp, forward the stickers you want into one chat. Your own **Message yourself** chat works well because it keeps the export small.
2. Open that chat, tap its name at the top, scroll down and tap **Export Chat**, choose to include media, then **Save to Files**.
3. In the Teri admin panel, tap **Add stickers or a .zip** and pick that zip. Every sticker in it is added; photos and the chat text are ignored.

On a computer you can also open WhatsApp Web in a browser, right-click a sticker, choose **Save image as**, and add the saved .webp file. For a single sticker on a phone, press and hold it in WhatsApp, tap **Copy**, then tap **Paste** in the admin panel (animated ones may paste as a still picture).

The speech-bubble button at the top of the game opens **Quick** messages, **Stickers** and **Write** (if the admin allows typed messages). Whatever you send pops up over your seat on everyone's screen for a few seconds, and the latest messages are listed underneath. Until the admin adds quick messages, players get a built-in set (Kem cho!, Saras!, Chalo, jaldi! and a few more).

## Rooms expire

Every device in a room checks in every couple of minutes. Once nobody has been connected to a room for the time set in the admin panel (30 minutes unless you change it), the next person to open Teri anywhere deletes it, along with its chat. Closing the app without pressing **Leave** counts as gone, so a long break with every phone locked will end the game. Anyone still on the room's screen when it closes is sent back home.

## Table styles

Every player can pick how the game looks on their own device, from the home screen or from **Menu › Table style**. The choice is remembered on that device and doesn't affect anyone else.

| Style | Look |
| --- | --- |
| Ajrakh | Indigo block-print table with a madder border (the original) |
| Skeuomorphism | Glossy, tactile light panels and a colour-wheel rim |
| Liquid Glass | Frosted glass over a vivid red colour field |
| Spatial | Dark floating windows in a dim room, with a tilted table |
| Neomorphism | Soft shapes pressed out of one blue-grey surface |
| Claymorphism | Puffy indigo clay table, white clay trays, candy colours |

All styles share one set of design tokens at the top of [`css/style.css`](css/style.css), so adding another is a matter of copying one theme block and changing its values, then listing it in `THEMES` in [`js/main.js`](js/main.js).

Motion: cards deal into your hand, your card flies from your hand to the table, the rest of your hand slides together, finished tricks sweep to the winner with a "+1", bid bubbles pop in, scores count up, and a challenge stamps "×4" across the table. Switching style spreads the new look out from the tile you tapped. Everything respects the device's "reduce motion" setting.

## How it stays fair

- **Shuffling** uses the browser's cryptographic random number generator with an unbiased Fisher–Yates shuffle.
- **Hands are private.** Each player's cards are stored where only that player's device can read them; everyone else only sees card counts.
- **The host's device is the referee.** Every move is sent to the room, and the host's device checks it against the rules before it counts: right player, card actually in hand, following suit, one card per turn, challenge only in its window. Tapping fast can never play two cards.
- The host's device does hold the full deal so it can referee. That is fine among friends; there is no server of your own that could hide it.

Keep the game open on the host's device. If the host's phone locks or drops out, everyone else sees **Take over as host** and the game continues from exactly where it was. A player who loses their phone can open the invite link on another device and tap **Play as …** to reclaim their seat.

## Rules as built

- 6 players (3 vs 3) or 8 players (4 vs 4), seated alternately so neighbours are on opposite teams.
- One 8-to-Ace deck per player, trimmed to 25 cards each. With 6 players: A, K, Q, J and 10 six times per suit, 9 five times, and 8 two or three times (two random suits get the third 8), 150 cards in all. With 8 players: A to 10 eight times, 9 seven times, 8 three times, 200 cards.
- Hands are sorted Spades, Diamonds, Clubs, Hearts, high to low, and stay visible while bidding.
- Bidding starts with the player after the one who received the first card and goes around until everyone else passes after the latest bid. Bids start at 14 and must go up; each bid names its trump suit.
- The bidding team needs its bid; the other team needs 26 minus the bid. If nobody bids, the first-card player picks trump and it is a race to 13.
- The winning bidder leads. Follow suit if you can, otherwise trump or discard. Highest trump wins, else highest card of the led suit. When identical cards are played, the later one wins.
- The round ends the moment a team reaches its target. The losing team adds its own target to its score (or, with one total scoring, its points cancel the other team's first).
- Challenge: after the first card of the round and before the second, any player on the team that didn't set trump can challenge. The loser then takes 4 times their target.
- If anyone holds only trumps, players with no trumps sit out the rest of the round. If a whole team is sitting out, the other team is given the remaining tricks.
- First team to 100 points loses (the host can pick 50, 100, 150 or 200 in the lobby).
- After the first round, the first card goes to the leading team's next player (see above).
- Dealing is either a perfect shuffle dealt one at a time, or the real-life deal described above, chosen in the admin panel.

### Choices I made where the rules didn't say

These are easy to change in [`js/engine.js`](js/engine.js):

- When the scores are level, the first card moves one seat on.
- Passing doesn't knock you out of bidding; you can bid again when it comes back to you. Teammates may outbid each other.
- A bid of 25 ends bidding straight away, since nobody can go higher.
- There is no challenge in a round where nobody bid.

## Files

| Path | What it is |
| --- | --- |
| `index.html`, `css/style.css` | The page and its styles |
| `js/engine.js` | All game rules: deck, dealing, bidding, tricks, scoring |
| `js/room.js` | Rooms, syncing and the host's referee |
| `js/bots.js` | The computer players |
| `js/main.js` | The interface |
| `js/admin.js` | The admin panel |
| `js/stickers.js` | Sticker import (pictures, WhatsApp zips) and loading |
| `js/net/firebase.js`, `js/net/local.js` | Online mode and local test mode |
| `js/config.js` | Your Firebase settings and the admin email |
| `database.rules.json` | Security rules to paste into Firebase |
| `vendor/firebase.js` | Firebase SDK 13.5.1, bundled so the site has no other dependencies |
| `fonts/` | Baloo Bhai 2, Hind Vadodara and Poppins (SIL Open Font License) |
| `test/` | Rule tests, bot tests and a simulation of 300 random games |

## Tests

With Node.js 20 or newer:

```
npm test
```

To try the site on your own computer, serve the folder (for example `python3 -m http.server`) and open `http://localhost:8000`. Opening `index.html` directly from disk won't work because browsers block JavaScript modules on `file://`.

## Troubleshooting

- **"Sign-in is switched off"**: enable Anonymous in Security › Authentication › Sign-in method.
- **"The database refused the request"**: publish the rules from `database.rules.json`.
- **Admin panel says "Wrong email or password"**: check the user exists under Authentication › Users with exactly the admin email.
- **Admin panel says "Email sign-in is switched off"**: enable Email/Password under Authentication › Sign-in method.
- **"There is no room …" on a second device**: the device that made the room was probably still in test mode. Reload the page on both devices; neither should show the red test-mode label, then create a new room.
- **Testing online on one computer**: online mode remembers one player per browser, so extra tabs in the same browser are the same player. Use different devices, or a private window plus a second browser.
