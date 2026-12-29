# Chess Lab

A browser-based chess study workspace with two sections:

- **Openings** — explore common continuations from the Lichess Masters Opening Explorer.
- **Analyzer** — load a PGN and review moves with Stockfish 19 running locally in the browser.

## Run locally

Requirements: Python 3.10+ and Node.js 20.19+ (or Node.js 22+).

Install backend dependencies once:

```powershell
python -m venv backend/venv
backend/venv/Scripts/Activate.ps1
python -m pip install -r backend/requirements.txt
```

Start the entire app from the repository root with one command:

```powershell
uvicorn main:app --reload
```

On first start, FastAPI installs frontend npm packages (if needed) and builds the site. Then open http://127.0.0.1:8000/ . The same Uvicorn process serves both the website and API.

## Deploy to GitHub Pages

The workflow in `.github/workflows/deploy.yml` builds and deploys the `main` branch to GitHub Pages. In the repository settings, set **Pages → Build and deployment → Source** to **GitHub Actions**.

## Data and engine

- Opening move statistics: [Lichess Opening Explorer](https://lichess.org/api#tag/Opening-Explorer). The Masters database represents over-the-board master games; it is not every game played online. Lichess now requires authentication for Opening Explorer requests. Create a personal API token at https://lichess.org/account/oauth/token/create and paste it into the Debuts page. The token is kept in `sessionStorage` for the current browser tab only and is sent only to `https://explorer.lichess.org`.
- Local move analysis: [Stockfish.js](https://github.com/nmrugg/stockfish.js), version 19.0.2, lite single-threaded WebAssembly build. The engine is downloaded during the build and remains in the browser; moves are not sent to an analysis server.
- Chess rules and PGN parsing: [chess.js](https://github.com/jhlywa/chess.js).

Stockfish.js is distributed under GPL-3.0. Its license is included in the deployed engine directory.

## Current scope

The opening explorer follows the most frequent master-game continuations dynamically, so users can keep branching from each move rather than relying on a small hard-coded opening list. The analyzer compares each played move with the engine's best continuation and explains large evaluation swings. Engine depth and browser performance depend on the device.


## Backend API

The optional FastAPI backend provides public username linking for Chess.com and Lichess, recent-game aggregation, and server-side Stockfish review.

Run it in a second terminal:

```bash
cd backend
python -m venv .venv
# Windows PowerShell: .venv\\Scripts\\Activate.ps1
pip install -r requirements.txt
```

Set `STOCKFISH_PATH` to an installed Stockfish executable to enable server analysis. For example, in PowerShell:

```powershell
$env:STOCKFISH_PATH="C:\\path\\to\\stockfish.exe"
uvicorn main:app --reload --port 8000
```

The API health check is available at `http://127.0.0.1:8000/api/health`. The frontend uses same-origin `/api/...` requests, so no separate frontend or backend terminal is needed.

Account linking uses public usernames only; it does not request or store platform passwords. The server fetches up to 30 recent games from each linked account when the profile is refreshed. Server analysis requires a separately installed Stockfish binary; the browser-based Stockfish analyzer remains available without the backend.
