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

The free Spark plan allows 100 simultaneous connections, which is about a dozen full 8-player tables at once.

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
- The round ends the moment a team reaches its target. The losing team adds its own target to its score.
- Challenge: after the first card of the round and before the second, any player on the team that didn't set trump can challenge. The loser then takes 4 times their target.
- If anyone holds only trumps, players with no trumps sit out the rest of the round. If a whole team is sitting out, the other team is given the remaining tricks.
- First team to 100 points loses (the host can pick 50, 100, 150 or 200 in the lobby).

### Choices I made where the rules didn't say

These are easy to change in [`js/engine.js`](js/engine.js):

- The first card goes one seat further round each new round.
- Passing doesn't knock you out of bidding; you can bid again when it comes back to you. Teammates may outbid each other.
- A bid of 25 ends bidding straight away, since nobody can go higher.
- There is no challenge in a round where nobody bid.

## Files

| Path | What it is |
| --- | --- |
| `index.html`, `css/style.css` | The page and its styles |
| `js/engine.js` | All game rules: deck, dealing, bidding, tricks, scoring |
| `js/room.js` | Rooms, syncing and the host's referee |
| `js/main.js` | The interface |
| `js/net/firebase.js`, `js/net/local.js` | Online mode and local test mode |
| `js/config.js` | Your Firebase settings |
| `database.rules.json` | Security rules to paste into Firebase |
| `vendor/firebase.js` | Firebase SDK 13.5.1, bundled so the site has no other dependencies |
| `fonts/` | Baloo Bhai 2, Hind Vadodara and Poppins (SIL Open Font License) |
| `test/` | Rule tests and a simulation of 300 random games |

## Tests

With Node.js 20 or newer:

```
npm test
```

To try the site on your own computer, serve the folder (for example `python3 -m http.server`) and open `http://localhost:8000`. Opening `index.html` directly from disk won't work because browsers block JavaScript modules on `file://`.

## Troubleshooting

- **"Sign-in is switched off"**: enable Anonymous in Security › Authentication › Sign-in method.
- **"The database refused the request"**: publish the rules from `database.rules.json`.
- **Testing online on one computer**: online mode remembers one player per browser, so extra tabs in the same browser are the same player. Use different devices, or a private window plus a second browser.
