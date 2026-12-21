# Sky Courier — Neon Skies

[![make.fun bounty](https://make.fun/badge/best-flight-game-20261220-1200.svg)](https://make.fun/bounty/best-flight-game-20261220-1200)
![rank](https://make.fun/badge/best-flight-game-20261220-1200/ccz070702/sky-courier-neon-skies/rank.svg)
![reward](https://make.fun/badge/best-flight-game-20261220-1200/ccz070702/sky-courier-neon-skies/reward.svg)

Entry for the [make.fun flight game bounty](https://make.fun/bounty/best-flight-game-20261220-1200).

A complete, original flight game that runs **fully offline** in a desktop
browser. You are the sunset mail courier: dodge floating storm rocks and
thunderheads, chase coin arcs, manage your boost meter, and see how far
into the neon dusk you can fly before your three hearts run out.

![Menu](screenshots/1-menu.png)
![Gameplay](screenshots/2-play.png)
![Boosting past a storm rock with shield up](screenshots/3-boost.png)
![Game over](screenshots/4-gameover.png)

## Play

No install, no server, no network:

- Open **`game/index.html`** in any modern desktop browser, or
- `npm start` to serve the `game/` folder locally (Node 22.18+).

### Controls

| Input | Action |
| --- | --- |
| Arrow keys / WASD | Fly |
| Space (hold) | Boost — faster, more score, drains the meter |
| Mouse / touch drag | Steer toward the pointer |
| Enter / click | Take off / fly again |
| P | Pause |
| M | Mute |

## Features

- **Hand-drawn vector art** — every sprite (plane, storm rocks, thunderheads,
  coins, shield orb) is drawn in code on a 1280×720 canvas; zero image assets.
- **Layered parallax sunset** — gradient sky, twinkling stars, sun halo,
  two mountain ridges, drifting cloud layers, a glittering sea and distant
  shoreline city lights, all scrolling at different depths.
- **Real flight feel** — acceleration, damping, banking tilt, a spinning
  propeller, a fluttering scarf and a particle exhaust trail.
- **Two obstacle types** — crystal-studded storm rocks that slowly rotate,
  and thunderheads with flickering lightning. Both bob on sine paths.
- **Coin patterns** — arcs, lines, waves and rings of spinning star coins,
  with a gentle magnet, combo multiplier and burst particles on pickup.
- **Shield power-up** — a blue orb grants a one-hit shield ring.
- **Escalating difficulty** — world speed and spawn rate climb with survival
  time; level counter in the HUD.
- **Synthesized audio** — coin chimes that rise with your combo, thunder,
  hits and a game-over jingle, all generated with WebAudio. No audio files.
- **Game feel** — screen shake on impact, invulnerability blink, boost speed
  lines, persistent best score in `localStorage`.
- **Deterministic demo scenes** — `?scene=menu|play|boost|gameover&seed=N`
  renders one reproducible frame (used for the screenshots above).

## Project layout

```
.
├── main.ts            # make.fun dossier entry (copies game/ + screenshots/, writes dossier.json) (typed, ~1000 lines)
├── package.json       # Node >= 22.18, start/check scripts
├── tsconfig.json
├── LICENSE            # MIT
├── game/              # static, offline-playable build
│   ├── index.html
│   ├── style.css
│   └── game.js        # dependency-free build of main.ts
└── screenshots/       # real captures from the running game
```

Architecture in `src/sky-courier.ts`: `RNG` (seeded, reproducible), `SoundEngine`
(WebAudio synth), `Particles` (pooled), `Background` (parallax scene),
`Player`, `Obstacle`, `Pickup`, and `Game` (state machine:
menu → playing → paused → gameover, spawning, scoring, HUD, screens).

## Develop

```bash
npm run check   # tsc --noEmit type check
npm start       # serve game/ locally
```

## License

MIT — see [LICENSE](LICENSE).
