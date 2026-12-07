# tetr.py

A Tetris bot for TETR.IO, plus a local Python simulator for tuning its planner.

## Install the userscript

1. Install a userscript manager such as [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/).
2. **[Click here to install `screen.user.js`](https://raw.githubusercontent.com/StapleTT/tetr.py/main/live/screen.user.js)** and confirm in the manager's install page.
3. Reload any open TETR.IO tab. The script hooks the game's WebGL canvas at page start, so it only takes effect after a reload.

## Use

- Start a game on [tetr.io](https://tetr.io), then press <kbd>`</kbd> (backquote) to start or stop the bot.
- The panel in the bottom-left corner shows the version. Press <kbd>\\</kbd> (backslash) to show or hide what the bot is doing and its stats.
- The bot plays by sending TETR.IO's default keys, so keep these bindings in the game's controls:

  | Action | Key |
  | --- | --- |
  | Move left / right | <kbd>←</kbd> / <kbd>→</kbd> |
  | Soft drop | <kbd>↓</kbd> |
  | Hard drop | <kbd>Space</kbd> |
  | Rotate clockwise | <kbd>↑</kbd> |
  | Rotate counterclockwise | <kbd>Z</kbd> |
  | Hold | <kbd>C</kbd> |

Using a bot in rated or public matches may break TETR.IO's terms of service. Use it in custom rooms or on an account you're willing to lose.

## Local simulator

Requires Python 3.10+, no dependencies.

```sh
python app.py          # browser simulator at http://127.0.0.1:8765
python simulate.py     # headless batch calibration over fixed seeds
python test_bot.py     # Python tests
```

## Userscript tests

```sh
cd live
npm install
node --test
```

`screen.test.mjs` launches Chrome; set `CHROME_PATH` to use another Chromium build.
