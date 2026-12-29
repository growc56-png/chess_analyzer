import os
import re
from typing import Literal

import chess
import chess.pgn
import chess.engine
import httpx
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from io import StringIO

app = FastAPI(title="Chess Lab API", version="1.0.0")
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
    outcome = "Победа" if result == "win" else "Поражение" if result in ("checkmated", "resigned", "timeout", "'abandoned'") else "Ничья"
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
            after_info = engine.analyse(board, chess.engine.Limit(depth=request.depth))
            after = after_info["score"].pov(mover).score(mate_score=10000)
            loss = max(0, before - after)
            kind = "best" if move == best else "blunder" if loss >= 250 else "mistake" if loss >= 130 else "inaccuracy" if loss >= 55 else "good"
            explanation = ("Лучший ход по оценке Stockfish." if kind == "best" else
                f"Ход {played_san} ухудшил оценку примерно на {loss / 100:.1f} пешки. Более сильное продолжение: {best_san}.")
            results.append({"move": move_number, "played": played_san, "best": best_san,
                            "loss": round(loss / 100, 2), "type": kind, "explanation": explanation})
        engine.quit()
        return {"engine": "Stockfish", "depth": request.depth, "moves": results}
    except chess.engine.EngineError as exc:
        raise HTTPException(500, f"Ошибка Stockfish: {exc}")
