# EGN IEM

A phone web app where each musician mixes their own in-ear monitor from an **Allen & Heath Qu-24**.
It gives **10 independent true-mono mixes** although the desk only has 7 mix buses.

```
phones (browser) --WebSocket /ws + REST--> Node server --TCP 51325 (one connection)--> Qu-24
                                              |
                                     data/*.json (config, layouts, gains)
```

## Run it

```bash
npm install
QU_HOST=192.168.1.50 npm start      # then open http://<server-ip>:8080 on each phone
```

No desk handy? Run the simulator in a second terminal and point the app at it:

```bash
npm run sim                          # fake Qu on 127.0.0.1:51325
QU_HOST=127.0.0.1 npm start
```

Environment: `PORT` (8080), `QU_HOST`, `QU_PORT` (51325), `DATA_DIR` (`./data`), `ADMIN_PIN` (protects Settings changes and the bus-master button).
The mixer IP can also be entered in the in-app Settings sheet. Tests: `npm test` (Node 20+, `ws` is the only dependency).

## How 10 mono mixes come from 7 buses

| App mix | Desk bus | VX | Mix master CH | Driven by |
|---|---|---|---|---|
| 1-4 | Mix 1-4 (mono) | `00`-`03` | `60`-`63` | send level |
| 5 / 6 | Mix 5-6 (stereo) | `04` | `64` | Mix 5 = left output, Mix 6 = right |
| 7 / 8 | Mix 7-8 (stereo) | `05` | `65` | Mix 7 = left, Mix 8 = right |
| 9 / 10 | Mix 9-10 (stereo) | `06` | `66` | Mix 9 = left, Mix 10 = right |

Each input has a send level and a send pan per stereo bus. The server searches all 75 pan steps x 127 levels for the pair that
lands closest to both listeners' wanted gains (`server/panlaw.js`). A listener who is silent on a channel gets exact hard pan, so no leakage.
Pairs within ~18 dB of each other land within 0.6 dB; beyond that the quieter listener can be off by up to ~3.4 dB.
Centre pan costs ~3 dB of headroom on stereo-bus mixes.

**Limits:** the two listeners on one stereo bus share its master fader, mute, EQ, GEQ and compressor on the desk.
Set those masters to 0 dB (Settings > *Set bus masters to 0 dB*, run once, never automatic) and leave them.
The app only ever writes send levels and send pans (never input faders).

## Gig checklist (not verified on a real desk: only the simulator has run)

1. **Pan law.** Not documented in the protocol; the app assumes constant power (-3 dB per side at centre).
   Calibrate: send one channel to bus 5-6, compare the Mix 5 meter at centre pan vs hard-left at the same level.
   The difference is the value for Settings > *Pan-law loss at centre*.
2. **Stereo inputs ST1-3 on stereo buses** may treat send pan as balance. The maths treats them like mono.
3. **Name encoding.** Names are parsed as plain ASCII, or hex-pair text when longer than 5 characters.
4. **State dump.** If the desk does not push send levels/pans on connect, stored gains are kept and nothing is adopted until a value changes.
5. **Echo.** The server ignores values it wrote itself for 2.5 s; check there is no fader flutter when the desk echoes writes.
6. **Connection.** The Qu allows one TCP MIDI connection and closes it after 12 s without data. The server sends active sensing every 1 s
   and reconnects after 6 s of silence. Close any other Qu app (Qu-Pad, MixPad) first.
7. Set the 7 mix bus masters to 0 dB, set the fader ceiling (default +6 dB), and have each musician bookmark `http://<server>:8080/#<mix>`.

## Layout

| File | Job |
|---|---|
| `server/levels.js` | level taper (`idxToDb`, `dbToIdx`) |
| `server/panlaw.js` | `makeLaw`, `encodePair`, `decodePair` |
| `server/protocol.js` | NRPN builders, incremental parser, sysex, name decoding |
| `server/qu-client.js` | TCP link, reconnect, active sensing, 15 ms coalesced writes |
| `server/engine.js` | mix to bus mapping, gains, echo filter, desk-change adoption, layouts |
| `server/index.js` | static + REST (`/api/layout/:mix`, `/api/config`, `/api/admin/init-buses`) + WebSocket |
| `server/sim.js` | Qu simulator |
| `public/` | vanilla JS phone UI (mix view, edit mode, picker, settings) |

WebSocket: client sends `{t:'sub',mix}` and `{t:'set',mix,chs[],idx|mute}`; server sends `hello`, `status`, `gains`, `gain`, `catalogue`, `layout`, `mixNames`, `config`.
