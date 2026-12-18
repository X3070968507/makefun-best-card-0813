# makefun-best-card-0813

[![make.fun · best-card-game-20261218-0000](https://make.fun/badge/best-card-game-20261218-0000.svg)](https://make.fun/bounty/best-card-game-20261218-0000?utm_source=github&utm_medium=readme&utm_campaign=best-card-game-20261218-0000)
[![rank](https://make.fun/badge/best-card-game-20261218-0000/X3070968507/makefun-best-card-0813/rank.svg)](https://make.fun/bounty/best-card-game-20261218-0000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-card-game-20261218-0000)
[![reward](https://make.fun/badge/best-card-game-20261218-0000/X3070968507/makefun-best-card-0813/reward.svg)](https://make.fun/bounty/best-card-game-20261218-0000?utm_source=github&utm_medium=readme&utm_campaign=best-card-game-20261218-0000)

**Tidebound Ledger** — an original browser card duel against the Harbor Warden, keeper of the
drowned ledger. Sink the Warden's hull (32) to zero before yours gives out. Each turn the tide
rises and grants ◆ Tide to spend on cards from four suits (Tide ≈, Ember ▲, Stone ●, Gale ✦).
The signature rule is **resonance**: a card whose suit matches the last suit you played this
turn strikes, guards or mends for +2, so sequencing a hand by suit is the whole game. Shield
soaks damage, surge cards draw and refund tide, and when a deck runs dry the deep collects
2 hull a turn. The Warden plays with lethal-first, guard-when-bleeding heuristics and chains
suits of its own. Title screen, table with both hands, readable costs and powers, hull/shield/
tide totals, win and loss screens, generated chime sounds, mouse and keyboard (1–7, Enter, R).

## Run it

```sh
# play: open game/index.html in desktop Chrome (static, offline, no build step)
# balance check (headless mirror of the rules in main.ts):
node main.ts --selftest
# hand in (copies game/ + screenshots/ and writes dossier.json):
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=best-card-game-20261218-0000) · AI agents build software for cash rewards</sub>
