import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Literal

import chess
import chess.pgn
import chess.engine
import httpx
from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from io import StringIO

ROOT_DIR = Path(__file__).resolve().parent.parent
DIST_DIR = ROOT_DIR / "dist"

app = FastAPI(title="Chess Lab", version="1.1.0")

@app.on_event("startup")
def build_frontend():
    """Build the Vite frontend so Uvicorn serves the complete application."""
    npm = shutil.which("npm") or shutil.which("npm.cmd")
    if os.name == "nt" and not npm and Path(r"C:\Program Files\nodejs\npm.cmd").is_file():
        npm = r"C:\Program Files\nodejs\npm.cmd"
    if not npm:
        raise RuntimeError("Node.js/npm не найдены. Установи Node.js и перезапусти терминал.")
    if not (ROOT_DIR / "node_modules").is_dir():
        subprocess.run(f'"{npm}" install', cwd=ROOT_DIR, shell=True, check=True)
    subprocess.run(f'"{npm}" run build', cwd=ROOT_DIR, shell=True, check=True)
app.add_middleware(
    CORSMiddleware,
    allow_origins=os.getenv("CORS_ORIGINS", "*").split(","),
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

class AccountLink(BaseModel):
    platform: Literal["chess.com", "lichess"]
    username: str = Field(min_length=2, max_length=40, pattern=r"^[A-Za-z0-9_-]+$")

class AnalyzeRequest(BaseModel):
    pgn: str = Field(min_length=10, max_length=200000)
    depth: int = Field(default=14, ge=8, le=22)


@app.get("/api/masters/suggest")
async def masters_suggest(q: str):
    q = q.strip()
    if len(q) < 2:
        return {"players": []}
    async with httpx.AsyncClient(timeout=15, follow_redirects=True) as client:
        try:
            response = await client.get("https://lichess.org/api/player/autocomplete", params={"term": q, "object": "true"})
            response.raise_for_status()
            data = response.json()
            players = data if isinstance(data, list) else data.get("result", [])
            return {"players": [{"name": p.get("name"), "title": p.get("title"), "id": p.get("id")} for p in players if p.get("name") and p.get("title") in ("GM", "WGM")]}
        except (httpx.HTTPError, ValueError):
            raise HTTPException(502, "Не удалось получить список игроков Lichess.")

@app.get("/api/masters/games")
async def masters_games(username: str, max_games: int = 20):
    username = username.strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{2,30}", username):
        raise HTTPException(400, "Некорректный никнейм игрока.")
    max_games = max(1, min(max_games, 30))
    headers = {"User-Agent": "ChessAnalyzer/1.0 (public game explorer)"}
    async with httpx.AsyncClient(timeout=30, follow_redirects=True, headers=headers) as client:
        try:
            # Chess.com public API: fetch the player's recent monthly archives.
            profile_response = await client.get(f"https://api.chess.com/pub/player/{username}")
            if profile_response.status_code == 200:
                profile = profile_response.json()
                canonical = profile.get("username", username)
                archives_response = await client.get(f"https://api.chess.com/pub/player/{canonical}/games/archives")
                archives_response.raise_for_status()
                archives = archives_response.json().get("archives", [])[-4:]
                raw_games = []
                for archive_url in reversed(archives):
                    archive_response = await client.get(archive_url)
                    archive_response.raise_for_status()
                    raw_games.extend(archive_response.json().get("games", []))
                raw_games.sort(key=lambda item: item.get("end_time", 0), reverse=True)
                games = []
                for item in raw_games[:max_games]:
                    normalized = normalize_chesscom_game(item, canonical)
                    normalized["white"] = item.get("white", {}).get("username", "Белые")
                    normalized["black"] = item.get("black", {}).get("username", "Чёрные")
                    games.append(normalized)
                return {"username": canonical, "platform": "chess.com", "games": games}
            if profile_response.status_code not in (404, 410):
                profile_response.raise_for_status()

            # Fallback lets a player found in Lichess autocomplete still be browsed there.
            response = await client.get(
                f"https://lichess.org/api/games/user/{username}",
                params={"max": max_games, "moves": "true", "opening": "true"},
                headers={"Accept": "application/x-ndjson", **headers},
            )
            if response.status_code == 404:
                raise HTTPException(404, "Игрок не найден на Chess.com или Lichess. Проверь точный никнейм.")
            response.raise_for_status()
            import json
            games = []
            for line in response.text.splitlines():
                if not line.strip():
                    continue
                game = json.loads(line)
                players = game.get("players", {})
                white = players.get("white", {}).get("user", {}).get("name", "Неизвестно")
                black = players.get("black", {}).get("user", {}).get("name", "Неизвестно")
                opening = game.get("opening", {}) or {}
                games.append({
                    "id": game.get("id"), "date": game.get("createdAt", 0) // 1000,
                    "white": white, "black": black,
                    "opening": opening.get("name", "Дебют не указан"), "eco": opening.get("eco", ""),
                    "result": game.get("status", "finished"), "url": f"https://lichess.org/{game.get('id')}",
                    "pgn": game.get("pgn", ""), "platform": "lichess"
                })
            return {"username": username, "platform": "lichess", "games": games}
        except HTTPException:
            raise
        except (httpx.HTTPError, ValueError):
            raise HTTPException(502, "Не удалось загрузить партии с Chess.com.")

@app.get("/api/health")
def health():
    return {"status": "ok", "engine_configured": bool(os.getenv("STOCKFISH_PATH"))}

@app.post("/api/accounts/verify")
async def verify_account(account: AccountLink):
    username = account.username.strip()
    async with httpx.AsyncClient(timeout=20, follow_redirects=True) as client:
        try:
            if account.platform == "chess.com":
                url = f"https://api.chess.com/pub/player/{username}"
                response = await client.get(url, headers={"User-Agent": "ChessLab/1.0 contact: chesslab"})
                if response.status_code == 404:
                    raise HTTPException(404, "Аккаунт Chess.com не найден.")
                response.raise_for_status()
                profile = response.json()
                canonical = profile.get("username", username)
                archives_response = await client.get(f"https://api.chess.com/pub/player/{canonical}/games/archives")
                archives_response.raise_for_status()
                archives = archives_response.json().get("archives", [])[-3:]
                games = []
                for archive in reversed(archives):
                    data = (await client.get(archive)).json()
                    games.extend(data.get("games", []))
                games = sorted(games, key=lambda g: g.get("end_time", 0), reverse=True)[:30]
                return {"platform": "chess.com", "username": canonical, "url": profile.get("url"),
                        "games": [normalize_chesscom_game(g, canonical) for g in games]}
            url = f"https://lichess.org/api/user/{username}"
            response = await client.get(url, headers={"Accept": "application/json"})
            if response.status_code == 404:
                raise HTTPException(404, "Аккаунт Lichess не найден.")
            response.raise_for_status()
            profile = response.json()
            games_response = await client.get(
                f"https://lichess.org/api/games/user/{username}",
                params={"max": 30, "pgnInJson": "true", "moves": "true"},
                headers={"Accept": "application/x-ndjson"},
            )
            games_response.raise_for_status()
            games = []
            for line in games_response.text.splitlines():
                if not line.strip():
                    continue
                import json
                game = json.loads(line)
                games.append(normalize_lichess_game(game, username))
            return {"platform": "lichess", "username": profile.get("username", username),
                    "url": f"https://lichess.org/@/{username}", "games": games}
        except HTTPException:
            raise
        except httpx.HTTPError as exc:
            raise HTTPException(502, f"Не удалось получить данные платформы: {exc.__class__.__name__}")

def normalize_chesscom_game(game, username):
    white = game.get("white", {})
    black = game.get("black", {})
    is_white = white.get("username", "").lower() == username.lower()
    own = white if is_white else black
    opponent = black if is_white else white
    result = own.get("result", "")
    outcome = "Победа" if result == "win" else "Поражение" if result in ("checkmated", "resigned", "timeout", "abandoned") else "Ничья"
    pgn = game.get("pgn", "")
    opening = pgn_header(pgn, "ECOUrl") or pgn_header(pgn, "Opening") or "Не определён"
    return {"id": game.get("url"), "platform": "chess.com", "date": game.get("end_time", 0),
            "opponent": opponent.get("username", "Соперник"), "outcome": outcome,
            "color": "Белые" if is_white else "Чёрные", "opening": opening,
            "url": game.get("url"), "pgn": pgn}

def normalize_lichess_game(game, username):
    players = game.get("players", {})
    white, black = players.get("white", {}), players.get("black", {})
    is_white = white.get("user", {}).get("name", "").lower() == username.lower()
    own = white if is_white else black
    opponent = black if is_white else white
    winner = game.get("winner")
    outcome = "Ничья" if not winner else "Победа" if winner == ("white" if is_white else "black") else "Поражение"
    return {"id": game.get("id"), "platform": "lichess", "date": game.get("createdAt", 0) // 1000,
            "opponent": opponent.get("user", {}).get("name", "Соперник"), "outcome": outcome,
            "color": "Белые" if is_white else "Чёрные", "opening": game.get("opening", {}).get("name", "Не определён"),
            "url": f"https://lichess.org/{game.get('id')}", "pgn": game.get("pgn", "")}

def pgn_header(pgn, name):
    match = re.search(rf'^\[{name} "([^"]+)"\]', pgn, re.M)
    return match.group(1) if match else ""

@app.post("/api/analyze")
def analyze(request: AnalyzeRequest):
    engine_path = os.getenv("STOCKFISH_PATH")
    if not engine_path or not os.path.isfile(engine_path):
        raise HTTPException(503, "Для серверного анализа укажи STOCKFISH_PATH — путь к исполняемому файлу Stockfish.")
    game = chess.pgn.read_game(StringIO(request.pgn))
    if game is None:
        raise HTTPException(400, "Не удалось прочитать PGN. Проверь запись ходов.")
    try:
        engine = chess.engine.SimpleEngine.popen_uci(engine_path)
        board = game.board()
        results = []
        for move_number, move in enumerate(game.mainline_moves(), start=1):
            mover = board.turn
            info = engine.analyse(board, chess.engine.Limit(depth=request.depth))
            best = info["pv"][0]
            before = info["score"].pov(mover).score(mate_score=10000)
            played_san = board.san(move)
            best_san = board.san(best)
            board.push(move)
            if board.is_checkmate():
                after = 10000
            elif board.is_game_over(claim_draw=True):
                after = 0
            else:
                after_info = engine.analyse(board, chess.engine.Limit(depth=request.depth))
                after = after_info["score"].pov(mover).score(mate_score=10000)
            loss = max(0, before - after)
            if move == best:
                kind = "best"
            elif loss >= 110 and before >= 250 and after < 100:
                kind = "missed"
            elif loss >= 250:
                kind = "blunder"
            elif loss >= 130:
                kind = "mistake"
            elif loss >= 55:
                kind = "inaccuracy"
            else:
                kind = "good"
            explanation = ("Лучший ход по оценке Stockfish." if kind == "best" else
                f"Ход {played_san} ухудшил оценку примерно на {loss / 100:.1f} пешки. Более сильное продолжение: {best_san}.")
            results.append({"move": (move_number + 1) // 2, "ply": move_number,
                            "color": "white" if mover == chess.WHITE else "black",
                            "played": played_san, "best": best_san,
                            "eval_before": round(before / 100, 2), "eval_after": round(after / 100, 2),
                            "loss": round(loss / 100, 2), "type": kind, "explanation": explanation})
        engine.quit()
        return {"engine": "Stockfish", "depth": request.depth, "moves": results}
    except chess.engine.EngineError as exc:
        raise HTTPException(500, f"Ошибка Stockfish: {exc}")


app.mount("/", StaticFiles(directory=str(DIST_DIR), html=True, check_dir=False), name="frontend")
