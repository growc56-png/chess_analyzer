import { Chess } from "chess.js";
import "./styles.css";

const $ = (selector) => document.querySelector(selector);
const PIECES = {
  w: { k: "♔", q: "♕", r: "♖", b: "♗", n: "♘", p: "♙" },
  b: { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" }
};
const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const PIECE_ASSET_BASE = (import.meta.env.BASE_URL || "/") + "pieces/cburnett/";
const EXPLORER_URL = "https://explorer.lichess.org/masters";
const LICHESS_TOKEN_KEY = "chesslab_lichess_token";
const getLichessToken = () => sessionStorage.getItem(LICHESS_TOKEN_KEY) || "";
const SAMPLE_PGN = '[Event "Chess Lab practice"]\n[Site "Chess Lab"]\n[Date "2026.12.29"]\n[White "White"]\n[Black "Black"]\n[Result "1-0"]\n\n1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0';

const state = {
  page: "openings",
  opening: {
    color: "white",
    line: [],
    data: null,
    loading: false,
    error: "",
    requestId: 0,
    orientation: "white",
    selected: null,
    legal: []
  },
  analysis: {
    records: [],
    results: [],
    cursor: 0,
    headers: {},
    gameTitle: "",
    running: false,
    cancelled: false,
    depth: 22,
    multiPV: 3,
    orientation: "white",
    previewFen: null,
    previewTitle: "",
    previewEvalWhite: null,
    error: ""
  }
};

let engineWorker = null;
let engineReadyPromise = null;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function formatCount(value) {
  const number = Number(value || 0);
  if (number >= 1_000_000) return (number / 1_000_000).toFixed(1) + " млн";
  if (number >= 10_000) return Math.round(number / 1000) + " тыс.";
  if (number >= 1_000) return (number / 1000).toFixed(1) + " тыс.";
  return String(number);
}

function uciToMove(game, uci) {
  if (!uci || uci.length < 4) return null;
  const from = uci.slice(0, 2);
  const to = uci.slice(2, 4);
  const promotion = uci.length > 4 ? uci[4].toLowerCase() : undefined;
  try {
    return game.move({ from, to, ...(promotion ? { promotion } : {}) });
  } catch {
    return null;
  }
}

function uciForMove(move) {
  return move.from + move.to + (move.promotion || "");
}

function explorerUci(move) {
  const uci = move.uci || "";
  if (move.san === "O-O" && uci.length >= 4) {
    return uci.slice(0, 2) + "g" + uci.slice(3, 4) + (uci.length > 4 ? uci.slice(4) : "");
  }
  if (move.san === "O-O-O" && uci.length >= 4) {
    return uci.slice(0, 2) + "c" + uci.slice(3, 4) + (uci.length > 4 ? uci.slice(4) : "");
  }
  return uci;
}

function gameFromLine(line) {
  const game = new Chess();
  for (const uci of line) {
    if (!uciToMove(game, uci)) break;
  }
  return game;
}

function lineToSan(line) {
  const game = new Chess();
  const sans = [];
  for (const uci of line) {
    const move = uciToMove(game, uci);
    if (!move) break;
    sans.push(move.san);
  }
  return sans;
}

function renderBoard(boardId, fen, orientation = "white", options = {}) {
  const board = document.getElementById(boardId);
  if (!board) return;
  let game;
  try {
    game = new Chess(fen || START_FEN);
  } catch {
    game = new Chess();
  }

  const ranks = orientation === "white" ? [8, 7, 6, 5, 4, 3, 2, 1] : [1, 2, 3, 4, 5, 6, 7, 8];
  const files = orientation === "white" ? ["a", "b", "c", "d", "e", "f", "g", "h"] : ["h", "g", "f", "e", "d", "c", "b", "a"];
  const legal = new Set(options.legalTargets || []);
  const last = options.lastMove || null;
  const selected = options.selected || "";
  let html = "";

  ranks.forEach((rank, rowIndex) => {
    files.forEach((file, columnIndex) => {
      const square = file + rank;
      const piece = game.get(square);
      const fileIndex = files[columnIndex].charCodeAt(0) - 97;
      const isDark = ((fileIndex + rank) % 2) === 1;
      const classes = ["square", isDark ? "dark" : "light"];
      if (selected === square) classes.push("selected");
      if (last && (last.from === square || last.to === square)) classes.push("last-move");
      if (legal.has(square)) classes.push(piece ? "legal-capture" : "legal-target");
      const showRank = columnIndex === 0;
      const showFile = rowIndex === 7;
      html += '<button type="button" class="' + classes.join(" ") + '" data-square="' + square + '" aria-label="' + square + '"' +
        (options.interactive ? "" : " tabindex='-1'") + ">";
      if (piece) {
        const pieceAsset = PIECE_ASSET_BASE + piece.color + piece.type.toUpperCase() + ".svg";
        html += '<img class="piece ' + (piece.color === "w" ? "white" : "black") +
          '" src="' + pieceAsset + '" alt="" draggable="false" loading="eager" decoding="async">';
      }
      if (showRank) html += '<span class="coord">' + rank + "</span>";
      if (showFile) html += '<span class="coord" style="left:auto;right:3px;bottom:1px">' + file + "</span>";
      html += "</button>";
    });
  });
  board.innerHTML = html;
  board.dataset.interactive = options.interactive ? "true" : "false";
}

function showPage(page) {
  state.page = page;
  document.querySelectorAll(".nav-link").forEach((button) => {
    button.classList.toggle("active", button.dataset.page === page);
  });
  document.querySelectorAll(".page").forEach((section) => {
    section.classList.toggle("active", section.id === page + "-page");
  });
  $("#page-title").textContent = ({ openings: "Дебюты", analysis: "Анализатор", profile: "Профиль" })[page] || "Chess Lab";
  if (page === "openings" && !state.opening.data && !state.opening.loading) {
    loadOpeningPosition();
  }
}

async function loadOpeningPosition() {
  const opening = state.opening;
  const requestId = ++opening.requestId;
  opening.loading = true;
  opening.error = "";
  renderOpening();

  const token = getLichessToken().trim();
  if (!token) {
    opening.loading = false;
    opening.error = "Чтобы открыть дебютную базу, подключи личный API-токен Lichess выше. После подключения варианты будут загружаться из мастерских партий.";
    renderOpening();
    return;
  }

  const params = new URLSearchParams({
    moves: "12",
    topGames: "0"
  });
  if (opening.line.length) params.set("play", opening.line.join(","));

  try {
    const response = await fetch(EXPLORER_URL + "?" + params.toString(), {
      headers: {
        Accept: "application/json",
        Authorization: "Bearer " + token
      }
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new Error("Lichess не принял токен. Проверь его или создай новый на странице личных API-токенов.");
      }
      if (response.status === 429) throw new Error("База временно ограничила запросы. Подожди полную минуту и попробуй снова.");
      throw new Error("Не удалось получить данные дебютной базы (HTTP " + response.status + ").");
    }
    const data = await response.json();
    if (requestId !== opening.requestId) return;
    opening.data = data;
    opening.error = "";
  } catch (error) {
    if (requestId !== opening.requestId) return;
    opening.error = error?.message || "Не удалось подключиться к базе Lichess.";
  } finally {
    if (requestId === opening.requestId) {
      opening.loading = false;
      renderOpening();
    }
  }
}

function renderOpening() {
  const opening = state.opening;
  const game = gameFromLine(opening.line);
  const lastUci = opening.line.at(-1);
  let lastMove = null;
  if (lastUci) lastMove = { from: lastUci.slice(0, 2), to: lastUci.slice(2, 4) };

  const san = lineToSan(opening.line);
  const turn = game.turn();
  const turnName = turn === "w" ? "белых" : "чёрных";
  const repertoireName = opening.color === "white" ? "белых" : "чёрных";
  const openingName = opening.data?.opening?.name || (opening.line.length ? "Продолжение позиции" : "Начальная позиция");
  const eco = opening.data?.opening?.eco || "—";

  $("#opening-board-title").textContent = openingName;
  $("#opening-turn").textContent = "Ход " + turnName;
  $("#opening-name").textContent = openingName;
  $("#opening-eco").textContent = opening.line.length ? "Продолжай линию и сравнивай ответы соперника." : "Выбери первый ход, чтобы начать.";
  $("#opening-eco-badge").textContent = "ECO " + eco;
  $("#opening-path").textContent = san.length ? san.map((move, index) => {
    const prefix = index % 2 === 0 ? (Math.floor(index / 2) + 1) + "." : "";
    return (prefix ? prefix + " " : "") + move;
  }).join("  ") : "Позиция не выбрана";

  const yourTurn = (opening.color === "white" && turn === "w") || (opening.color === "black" && turn === "b");
  if (opening.line.length === 0) {
    $("#opening-choices-title").textContent = opening.color === "white" ? "Первые ходы белых" : "Выбери первый ход белых";
    $("#opening-choices-subtitle").textContent = opening.color === "white" ? "Выбери начало своего репертуара" : "Сначала укажи, с чего начинает соперник";
  } else {
    $("#opening-choices-title").textContent = yourTurn ? "Твой ход за " + repertoireName : "Ответ соперника";
    $("#opening-choices-subtitle").textContent = yourTurn ? "Выбери продолжение, которое хочешь изучить" : "Посмотри, как чаще всего отвечают в мастерских партиях";
  }

  renderBoard("opening-board", game.fen(), opening.orientation, {
    interactive: true,
    selected: opening.selected,
    legalTargets: opening.legal,
    lastMove
  });

  const moves = opening.data?.moves || [];
  const total = moves.reduce((sum, move) => sum + Number(move.white || 0) + Number(move.draws || 0) + Number(move.black || 0), 0);
  $("#opening-moves-count").textContent = total ? formatCount(total) + " игр" : "—";

  if (opening.loading) {
    $("#opening-moves").innerHTML = '<div class="loading-state"><span class="loader"></span> Загружаем варианты из базы…</div>';
    return;
  }
  if (opening.error) {
    $("#opening-moves").innerHTML = '<div class="error-state">' + escapeHtml(opening.error) + '<button type="button" data-opening-action="retry">Повторить запрос</button></div>';
    return;
  }
  if (!moves.length) {
    $("#opening-moves").innerHTML = '<div class="empty-state">В базе не найдено продолжений для этой позиции. Попробуй вернуться на ход назад.</div>';
    return;
  }

  $("#opening-moves").innerHTML = moves.slice(0, 12).map((move) => {
    const count = Number(move.white || 0) + Number(move.draws || 0) + Number(move.black || 0);
    const frequency = total ? (count / total) * 100 : 0;
    const percent = Math.max(1, Math.min(100, frequency));
    return '<button class="opening-move" type="button" data-opening-move="' + escapeHtml(explorerUci(move)) + '"' + (opening.loading ? " disabled" : "") + ">" +
      '<span class="move-san">' + escapeHtml(move.san || "?") + "</span>" +
      '<span class="move-bar-wrap"><span class="move-bar-label"><span>' + frequency.toFixed(1) + '% партий</span><span>' + formatCount(count) + '</span></span><span class="move-bar"><span style="width:' + percent.toFixed(1) + '%"></span></span></span>' +
      '<span class="move-record">из ' + formatCount(total) + "</span>" +
      "</button>";
  }).join("");

}

function selectOpeningSide(color) {
  state.opening.color = color;
  state.opening.orientation = color;
  state.opening.line = [];
  state.opening.selected = null;
  state.opening.legal = [];
  document.querySelectorAll("[data-side]").forEach((button) => {
    button.classList.toggle("active", button.dataset.side === color);
  });
  loadOpeningPosition();
}

function addOpeningMove(uci) {
  if (state.opening.loading || !uci) return;
  state.opening.line.push(uci);
  state.opening.selected = null;
  state.opening.legal = [];
  loadOpeningPosition();
}

function handleOpeningSquare(square) {
  const opening = state.opening;
  if (opening.loading) return;
  const game = gameFromLine(opening.line);

  if (opening.selected) {
    const attempted = uciToMove(game, opening.selected + square);
    if (attempted) {
      opening.line.push(uciForMove(attempted));
      opening.selected = null;
      opening.legal = [];
      loadOpeningPosition();
      return;
    }
  }

  const piece = game.get(square);
  if (piece && piece.color === game.turn()) {
    opening.selected = square;
    opening.legal = game.moves({ square, verbose: true }).map((move) => move.to);
  } else {
    opening.selected = null;
    opening.legal = [];
  }
  renderOpening();
}

function parsePgn(pgn) {
  const game = new Chess();
  game.loadPgn(pgn, { strict: false });
  const headers = game.getHeaders();
  const verboseMoves = game.history({ verbose: true });
  const startFen = headers.FEN || START_FEN;
  const replay = new Chess(startFen);
  const records = [];

  for (let index = 0; index < verboseMoves.length; index += 1) {
    const move = verboseMoves[index];
    const fenBefore = replay.fen();
    const played = replay.move({
      from: move.from,
      to: move.to,
      ...(move.promotion ? { promotion: move.promotion } : {})
    });
    if (!played) throw new Error("Не удалось прочитать ход " + (index + 1) + ".");
    records.push({
      index,
      color: played.color,
      san: played.san,
      from: played.from,
      to: played.to,
      promotion: played.promotion,
      uci: uciForMove(played),
      fenBefore,
      fenAfter: replay.fen()
    });
  }

  return { records, headers, startFen };
}

function loadPgn(pgn) {
  const message = $("#pgn-message");
  try {
    const parsed = parsePgn(pgn);
    if (!parsed.records.length) throw new Error("В PGN не найдены шахматные ходы.");
    state.analysis.records = parsed.records;
    state.analysis.results = [];
    state.analysis.cursor = 0;
    state.analysis.previewFen = null;
    state.analysis.previewTitle = "";
    state.analysis.previewEvalWhite = null;
    state.analysis.headers = parsed.headers;
    state.analysis.gameTitle = parsed.headers.Event || (
      (parsed.headers.White || "Белые") + " — " + (parsed.headers.Black || "Чёрные")
    );
    state.analysis.startFen = parsed.startFen;
    state.analysis.error = "";
    message.textContent = "Партия загружена: " + parsed.records.length + " полуходов.";
    message.style.color = "#66836b";
    $("#analysis-game-title").textContent = state.analysis.gameTitle;
    $("#analysis-game-meta").textContent =
      (parsed.headers.White || "Белые") + " vs " + (parsed.headers.Black || "Чёрные") +
      " · " + parsed.records.length + " полуходов";
    $("#analyze-btn").disabled = false;
    renderAnalysis();
    renderReview();
  } catch (error) {
    message.textContent = error?.message || "Не удалось прочитать PGN. Проверь запись ходов.";
    message.style.color = "#a15b54";
  }
}

function getPositionAt(cursor) {
  if (cursor <= 0) return state.analysis.startFen || START_FEN;
  return state.analysis.records[cursor - 1]?.fenAfter || START_FEN;
}

function getLastMoveAt(cursor) {
  if (cursor <= 0) return null;
  const move = state.analysis.records[cursor - 1];
  return move ? { from: move.from, to: move.to } : null;
}

function formatEval(cp) {
  const absolute = Math.abs(cp);
  if (absolute >= 9000) {
    const mateDistance = Math.max(0, Math.round((10000 - absolute) / 10));
    return cp > 0 ? "+M" + mateDistance : "−M" + mateDistance;
  }
  const value = cp / 100;
  return (value > 0 ? "+" : "") + value.toFixed(1);
}

function evalBarWhiteShare(cp) {
  if (cp >= 9000) return 100;
  if (cp <= -9000) return 0;
  const bounded = Math.max(-1800, Math.min(1800, cp));
  const share = 100 / (1 + Math.exp(-bounded / 300));
  return Math.max(1, Math.min(99, share));
}

function renderBestLines() {
  const analysis = state.analysis;
  const index = Math.min(analysis.cursor, analysis.records.length - 1);
  const result = index >= 0 ? analysis.results[index] : null;
  const container = $("#best-lines-list");
  if (!container) return;
  if (!result?.lines?.length) {
    container.innerHTML = '<div class="empty-state">Запусти анализ, чтобы увидеть лучшие продолжения.</div>';
    return;
  }
  container.innerHTML = result.lines.slice(0, analysis.multiPV).map((line) => {
    const moves = line.pv.map((uci, ply) => {
      const game = new Chess(analysis.records[index].fenBefore);
      for (let step = 0; step < ply; step += 1) {
        if (!uciToMove(game, line.pv[step])) break;
      }
      const moveNumber = game.moveNumber();
      const color = game.turn();
      const move = uciToMove(game, uci);
      if (!move) return "";
      const prefix = color === "w" ? moveNumber + ". " : (ply === 0 ? moveNumber + "... " : "");
      return '<button type="button" class="pv-move" data-pv-line="' + line.multiPV + '" data-pv-ply="' + (ply + 1) + '" data-pv-index="' + index + '">' +
        escapeHtml(prefix + move.san) + '</button>';
    }).join("");
    return '<article class="best-line"><div class="best-line-head"><strong>№' + line.multiPV + '</strong>' +
      '<span class="best-line-eval">' + escapeHtml(formatEval(line.score)) + '</span><span class="best-line-depth">глубина ' + line.depth + '</span></div>' +
      '<div class="pv-moves">' + moves + '</div></article>';
  }).join("");
}

function previewBestLine(lineNumber, ply, recordIndex) {
  const result = state.analysis.results[recordIndex];
  const record = state.analysis.records[recordIndex];
  const line = result?.lines?.find((item) => item.multiPV === lineNumber);
  if (!line || !record) return;
  const game = new Chess(record.fenBefore);
  let last = null;
  for (const uci of line.pv.slice(0, ply)) {
    last = uciToMove(game, uci);
    if (!last) break;
  }
  state.analysis.previewFen = game.fen();
  state.analysis.previewTitle = "Линия №" + lineNumber + " · после " + (last?.san || "начала");
  state.analysis.previewEvalWhite = record.color === "w" ? line.score : -line.score;
  renderAnalysis();
}

function renderAnalysis() {
  const analysis = state.analysis;
  const count = analysis.records.length;
  const cursor = Math.max(0, Math.min(analysis.cursor, count));
  analysis.cursor = cursor;
  const fen = analysis.previewFen || getPositionAt(cursor);
  const lastMove = analysis.previewFen ? null : getLastMoveAt(cursor);
  const lastRecord = cursor ? analysis.records[cursor - 1] : null;
  const title = lastRecord
    ? "После " + (lastRecord.color === "w" ? (Math.floor(lastRecord.index / 2) + 1) + ". " : (Math.floor(lastRecord.index / 2) + 1) + "... ") + lastRecord.san
    : "Начальная позиция";

  $("#analysis-position-label").textContent = analysis.previewTitle || title;
  $("#analysis-ply-label").textContent = cursor + " / " + count;
  $("#move-list-count").textContent = count + " полуходов";

  renderBoard("analysis-board", fen, analysis.orientation || "white", { interactive: false, lastMove });

  const result = cursor ? analysis.results[cursor - 1] : null;
  const currentEval = analysis.previewEvalWhite ?? (
    cursor === 0
      ? analysis.results[0]?.evalWhiteBefore
      : result?.evalWhiteAfter
  );
  const evalCp = Number.isFinite(currentEval) ? currentEval : null;
  renderBestLines();
  $("#eval-value").textContent = evalCp === null ? "—" : formatEval(evalCp);
  $("#eval-side-label").textContent = evalCp === null
    ? "Оценка появится после анализа"
    : analysis.previewFen
      ? "Оценка в начале выбранной линии"
      : Math.abs(evalCp) < 20
        ? "Примерно равная позиция"
        : evalCp > 0 ? "Преимущество белых" : "Преимущество чёрных";
  $("#eval-bar-white").style.height = (evalCp === null ? 50 : evalBarWhiteShare(evalCp)) + "%";

  const groups = [];
  for (let index = 0; index < count; index += 2) {
    const white = analysis.records[index];
    const black = analysis.records[index + 1];
    const whiteResult = analysis.results[index];
    const blackResult = analysis.results[index + 1];
    groups.push(
      '<div class="move-pair"><span class="move-number">' + (Math.floor(index / 2) + 1) + ".</span>" +
      '<span class="move-cell"><button class="move-chip ' + (cursor === index + 1 ? "active" : "") + '" data-ply="' + (index + 1) + '">' + escapeHtml(white?.san || "") + "</button>" +
      (whiteResult ? '<small class="move-grade ' + escapeHtml(whiteResult.type) + '">' + escapeHtml(moveLabel(whiteResult.type)) + ' · ' + escapeHtml(formatEval(whiteResult.evalWhiteAfter)) + '</small>' : "") + '</span>' +
      '<span class="move-cell"><button class="move-chip ' + (cursor === index + 2 ? "active" : "") + '" data-ply="' + (index + 2) + '"' + (!black ? " disabled" : "") + ">" +
      escapeHtml(black?.san || "") + "</button>" +
      (blackResult ? '<small class="move-grade ' + escapeHtml(blackResult.type) + '">' + escapeHtml(moveLabel(blackResult.type)) + ' · ' + escapeHtml(formatEval(blackResult.evalWhiteAfter)) + '</small>' : "") + '</span></div>'
    );
  }
  $("#move-list").innerHTML = groups.length ? groups.join("") : '<div class="empty-state">Загрузи партию, чтобы увидеть ходы.</div>';
}

function scoreFromEngine(tokens) {
  const scoreIndex = tokens.indexOf("score");
  if (scoreIndex < 0 || !tokens[scoreIndex + 1] || !tokens[scoreIndex + 2]) return null;
  const type = tokens[scoreIndex + 1];
  const amount = Number(tokens[scoreIndex + 2]);
  if (!Number.isFinite(amount)) return null;
  if (type === "mate") {
    return amount > 0 ? 10000 - Math.min(99, Math.abs(amount)) * 10 : -10000 + Math.min(99, Math.abs(amount)) * 10;
  }
  return type === "cp" ? amount : null;
}

function parseInfoLine(line) {
  const tokens = line.trim().split(/\s+/);
  if (tokens[0] !== "info") return null;
  const depthIndex = tokens.indexOf("depth");
  const depth = depthIndex >= 0 ? Number(tokens[depthIndex + 1]) : 0;
  const multiIndex = tokens.indexOf("multipv");
  const multiPV = multiIndex >= 0 ? Number(tokens[multiIndex + 1]) : 1;
  const score = scoreFromEngine(tokens);
  const pvIndex = tokens.indexOf("pv");
  const pv = pvIndex >= 0 ? tokens.slice(pvIndex + 1) : [];
  if (score === null) return null;
  return { depth, multiPV, score, pv };
}

function waitForEngineToken(token, sendCommand, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      engineWorker?.removeEventListener("message", listener);
      reject(new Error("Stockfish не ответил вовремя (" + token + ")."));
    }, timeoutMs);
    const listener = (event) => {
      if (String(event.data).includes(token)) {
        clearTimeout(timer);
        engineWorker.removeEventListener("message", listener);
        resolve();
      }
    };
    engineWorker.addEventListener("message", listener);
    sendCommand();
  });
}

async function ensureEngine() {
  if (engineReadyPromise) return engineReadyPromise;
  engineReadyPromise = (async () => {
    const engineBase = import.meta.env.BASE_URL || "/";
    const engineURL = new URL(engineBase + "engine/stockfish-19-lite-single.js", window.location.href);
    engineWorker = new Worker(engineURL);
    await waitForEngineToken("uciok", () => engineWorker.postMessage("uci"));
    await waitForEngineToken("readyok", () => engineWorker.postMessage("isready"));
    return true;
  })().catch((error) => {
    engineReadyPromise = null;
    engineWorker?.terminate();
    engineWorker = null;
    throw error;
  });
  return engineReadyPromise;
}

function searchPosition(fen, depth, multiPV = 1) {
  return new Promise((resolve, reject) => {
    if (!engineWorker) {
      reject(new Error("Движок ещё не запущен."));
      return;
    }
    const infos = new Map();
    const timer = setTimeout(() => {
      engineWorker.removeEventListener("message", listener);
      reject(new Error("Истекло время ожидания ответа Stockfish."));
    }, 180000);

    const listener = (event) => {
      const line = String(event.data || "").trim();
      if (line.startsWith("info ")) {
        const info = parseInfoLine(line);
        if (info) {
          const previous = infos.get(info.multiPV);
          if (!previous || info.depth >= previous.depth) infos.set(info.multiPV, info);
        }
      } else if (line.startsWith("bestmove ")) {
        clearTimeout(timer);
        engineWorker.removeEventListener("message", listener);
        const bestmove = line.split(/\s+/)[1] || "";
        const best = infos.get(1) || { depth: 0, score: 0, pv: [] };
        resolve({
          bestmove,
          score: best.score,
          depth: best.depth,
          pv: best.pv,
          lines: Array.from(infos.values()).sort((a, b) => a.multiPV - b.multiPV)
        });
      }
    };

    engineWorker.addEventListener("message", listener);
    engineWorker.postMessage("setoption name MultiPV value " + multiPV);
    engineWorker.postMessage("position fen " + fen);
    engineWorker.postMessage("go depth " + depth);
  });
}

function pvToSan(fen, pv, limit = 8) {
  const game = new Chess(fen);
  const sans = [];
  for (const uci of (pv || []).slice(0, limit)) {
    const move = uciToMove(game, uci);
    if (!move) break;
    sans.push(move.san);
  }
  return sans;
}

function sanForUci(fen, uci) {
  const game = new Chess(fen);
  return uciToMove(game, uci)?.san || uci || "—";
}

function classifyMove(loss, bestScore, actualScore, bestSan) {
  if (loss >= 110 && bestScore >= 250 && actualScore < 100) return "missed";
  if (loss >= 250) return "blunder";
  if (loss >= 130) return "mistake";
  if (loss >= 55) return "inaccuracy";
  if (loss <= 20) return "good";
  return "good";
}

function moveLabel(type) {
  return ({
    missed: "Упущенная возможность",
    blunder: "Зевок",
    mistake: "Ошибка",
    inaccuracy: "Неточность",
    best: "Лучший ход",
    good: "Хороший ход"
  })[type] || "Разбор";
}

function explainMove(record, result) {
  const mover = record.color === "w" ? "Белые" : "Чёрные";
  const opponent = record.color === "w" ? "чёрные" : "белые";
  const reply = result.actualPvSan?.[0];
  const best = result.bestSan;
  const line = result.bestPvSan.join(" ");
  const loss = (result.loss / 100).toFixed(1);

  if (result.type === "missed") {
    return mover + " упустили сильную возможность. Лучший ход " + best +
      (line ? " сохранял выигрышный перевес: " + line + "." : ".") +
      " После сыгранного хода преимущество заметно уменьшилось.";
  }
  if (result.type === "blunder" || result.type === "mistake") {
    if (reply && reply.includes("#")) {
      return "После " + record.san + " " + opponent + " получают матовую атаку: " + reply +
        ". Нужно было проверить угрозы королю перед ходом.";
    }
    if (reply && reply.includes("x")) {
      return "После " + record.san + " у соперника появляется сильное взятие " + reply +
        ". Проверь, какую фигуру или пешку оставляет под ударом эта позиция.";
    }
    if (best && best.includes("x") && !record.san.includes("x")) {
      return "Ты пропустил тактическое взятие " + best +
        ". Оно позволяло получить материал или создать решающую угрозу.";
    }
    return "После " + record.san + " оценка ухудшилась примерно на " + loss +
      " пешки. Сильнейший ответ соперника — " + (reply || "найти защитный ресурс") +
      ". Лучший ход для тебя был " + best + ".";
  }
  if (result.type === "inaccuracy") {
    return "Ход playable, но не самый точный. " + best +
      " сохранял больше преимуществ; после " + record.san +
      " сопернику проще уравнять игру.";
  }
  if (result.type === "best") return "Ты сыграл лучший ход по версии Stockfish. Так держать.";
  return "Ход практически не испортил позицию. Более точным продолжением было " + best + ".";
}

function renderReview() {
  const analysis = state.analysis;
  const issues = analysis.results.filter((result) => !["best", "good"].includes(result.type));
  $("#review-count").textContent = String(issues.length);

  if (!analysis.results.length) {
    $("#review-list").innerHTML = '<div class="empty-state">После анализа здесь появятся ключевые ошибки и упражнения.</div>';
    return;
  }
  if (!issues.length) {
    $("#review-list").innerHTML = '<div class="empty-state">Ключевых ошибок не найдено. Большинство ходов было точным.</div>';
    return;
  }

  $("#review-list").innerHTML = issues.map((result) => {
    const record = analysis.records[result.index];
    const moveNumber = Math.floor(result.index / 2) + 1;
    const prefix = record.color === "w" ? moveNumber + ". " : moveNumber + "... ";
    const bestLine = result.bestPvSan.length ? result.bestPvSan.join(" ") : result.bestSan;
    const replyLine = result.actualPvSan.length ? result.actualPvSan.slice(0, 5).join(" ") : "";
    const candidates = [];
    for (const line of (result.lines || [])) {
      const first = pvToSan(record.fenBefore, line.pv, 1)[0];
      if (first && !candidates.includes(first)) candidates.push(first);
    }
    if (record.san && !candidates.includes(record.san)) candidates.push(record.san);
    const legalMoves = new Chess(record.fenBefore).moves();
    for (const move of legalMoves) {
      if (candidates.length >= 4) break;
      if (!candidates.includes(move)) candidates.push(move);
    }
    const choices = candidates.slice(0, 4);
    return '<article class="review-item ' + result.type + '">' +
      '<div class="review-item-head"><span class="review-move">' + prefix + escapeHtml(record.san) + '</span>' +
      '<span class="review-tag">' + moveLabel(result.type) + '</span></div>' +
      '<div class="review-loss">Потеряно: ' + (result.loss / 100).toFixed(1) + ' пешки · глубина ' + result.depth + '</div>' +
      '<p class="review-explanation">' + escapeHtml(result.explanation) + '</p>' +
      '<div class="review-line"><span class="review-line-label">ЛУЧШЕЕ ПРОДОЛЖЕНИЕ</span>' +
      '<div class="review-line-text">' + escapeHtml(bestLine || "Вариант не получен") + '</div>' +
      (replyLine ? '<div class="review-reply">После сыгранного хода: ' + escapeHtml(replyLine) + '</div>' : "") +
      '</div><div class="move-quiz" data-quiz="' + result.index + '" data-correct="' + escapeHtml(result.bestSan) + '" data-explanation="' + escapeHtml(result.explanation) + '">' +
      '<strong>Тренировка: какой ход ты бы выбрал в этой позиции?</strong>' +
      '<span class="move-quiz-hint">Выбери лучший ход до просмотра ответа.</span>' +
      '<div class="move-quiz-options">' + choices.map((move) =>
        '<button type="button" data-quiz-choice="' + escapeHtml(move) + '">' + escapeHtml(move) + '</button>'
      ).join("") + '</div><span class="move-quiz-feedback" aria-live="polite"></span></div>' +
      '<button class="text-button" type="button" data-ply="' + result.index + '">Перейти к позиции перед ошибкой ↗</button></article>';
  }).join("");
}

function updateAnalysisProgress(done, total, message) {
  const percent = total ? Math.round((done / total) * 100) : 0;
  $("#progress-text").textContent = message;
  $("#progress-percent").textContent = percent + "%";
  $("#progress-bar").style.width = percent + "%";
}

async function runAnalysis() {
  const analysis = state.analysis;
  if (!analysis.records.length || analysis.running) return;
  analysis.running = true;
  analysis.cancelled = false;
  analysis.results = [];
  analysis.depth = 22;
  analysis.multiPV = 3;
  analysis.previewFen = null;
  analysis.previewTitle = "";
  analysis.previewEvalWhite = null;
  $("#analyze-btn").disabled = true;
  $("#cancel-analysis").hidden = false;
  $("#analysis-progress").hidden = false;
  $("#review-list").innerHTML = '<div class="loading-state"><span class="loader"></span> Движок анализирует партию…</div>';
  $("#review-count").textContent = "…";

  try {
    updateAnalysisProgress(0, analysis.records.length, "Запуск Stockfish 19…");
    await ensureEngine();

    for (let index = 0; index < analysis.records.length; index += 1) {
      if (analysis.cancelled) break;
      const record = analysis.records[index];
      updateAnalysisProgress(index, analysis.records.length, "Анализ " + (Math.floor(index / 2) + 1) +
        (record.color === "w" ? "." : "...") + record.san + " · Stockfish считает вариант");

      const best = await searchPosition(record.fenBefore, analysis.depth, analysis.multiPV);
      if (analysis.cancelled) break;

      const bestSan = sanForUci(record.fenBefore, best.bestmove);
      const playedUci = record.uci;
      const sameMove = best.bestmove.slice(0, 4) === playedUci.slice(0, 4) &&
        (best.bestmove[4] || "") === (playedUci[4] || "");
      let actual = null;
      let actualScoreForMover = best.score;

      if (!sameMove) {
        actual = await searchPosition(record.fenAfter, analysis.depth, 1);
        actualScoreForMover = -actual.score;
      }

      const loss = Math.max(0, best.score - actualScoreForMover);
      const type = sameMove ? "best" : classifyMove(loss, best.score, actualScoreForMover, bestSan);
      const bestPvSan = pvToSan(record.fenBefore, best.pv, 8);
      const actualPvSan = actual ? pvToSan(record.fenAfter, actual.pv, 6) : [];
      const evalWhiteBefore = record.color === "w" ? best.score : -best.score;
      const evalWhiteAfter = actual
        ? (record.color === "w" ? -actual.score : actual.score)
        : evalWhiteBefore;

      const result = {
        index,
        depth: best.depth || analysis.depth,
        bestmove: best.bestmove,
        bestSan,
        bestScore: best.score,
        actualScore: actualScoreForMover,
        loss,
        type,
        bestPvSan,
        lines: best.lines.map((line) => ({
          multiPV: line.multiPV,
          score: line.score,
          depth: line.depth,
          pv: line.pv
        })),
        actualPvSan,
        evalWhiteBefore,
        evalWhiteAfter
      };
      result.explanation = explainMove(record, result);
      analysis.results[index] = result;

      updateAnalysisProgress(index + 1, analysis.records.length, "Готово: " + (index + 1) + " из " + analysis.records.length + " ходов");
    }

    renderReview();
    renderAnalysis();
    if (analysis.cancelled) {
      $("#pgn-message").textContent = "Анализ остановлен. Показаны результаты уже проверенных ходов.";
      $("#pgn-message").style.color = "#a17c50";
    } else {
      updateAnalysisProgress(analysis.records.length, analysis.records.length, "Анализ завершён");
      $("#pgn-message").textContent = "Готово. Проверено " + analysis.records.length + " полуходов.";
      $("#pgn-message").style.color = "#66836b";
    }
  } catch (error) {
    $("#review-list").innerHTML = '<div class="error-state">' + escapeHtml(error?.message || "Ошибка движка.") + "</div>";
    $("#pgn-message").textContent = "Не удалось выполнить анализ. Проверь загрузку Stockfish и обнови страницу.";
    $("#pgn-message").style.color = "#a15b54";
  } finally {
    analysis.running = false;
    $("#analyze-btn").disabled = !analysis.records.length;
    $("#cancel-analysis").hidden = true;
  }
}

function cancelAnalysis() {
  state.analysis.cancelled = true;
  if (engineWorker) engineWorker.postMessage("stop");
  $("#progress-text").textContent = "Останавливаем анализ…";
}

document.addEventListener("click", (event) => {
  const nav = event.target.closest("[data-page]");
  if (nav) {
    showPage(nav.dataset.page);
    return;
  }

  const side = event.target.closest("[data-side]");
  if (side) {
    selectOpeningSide(side.dataset.side);
    return;
  }

  const openingMove = event.target.closest("[data-opening-move]");
  if (openingMove) {
    addOpeningMove(openingMove.dataset.openingMove);
    return;
  }

  const openingAction = event.target.closest("[data-opening-action]");
  if (openingAction) {
    const action = openingAction.dataset.openingAction;
    if (action === "back") {
      state.opening.line.pop();
      state.opening.selected = null;
      state.opening.legal = [];
      loadOpeningPosition();
    } else if (action === "reset") {
      state.opening.line = [];
      state.opening.selected = null;
      state.opening.legal = [];
      loadOpeningPosition();
    } else if (action === "flip") {
      state.opening.orientation = state.opening.orientation === "white" ? "black" : "white";
      renderOpening();
    } else if (action === "retry") {
      loadOpeningPosition();
    }
    return;
  }

  const square = event.target.closest("#opening-board [data-square]");
  if (square) {
    handleOpeningSquare(square.dataset.square);
    return;
  }

  const quizChoice = event.target.closest("[data-quiz-choice]");
  if (quizChoice) {
    const quiz = quizChoice.closest("[data-quiz]");
    const correct = quiz.dataset.correct;
    const explanation = quiz.dataset.explanation || "";
    const feedback = quiz.querySelector(".move-quiz-feedback");
    const isCorrect = quizChoice.dataset.quizChoice === correct;
    feedback.textContent = isCorrect
      ? "Верно! " + correct + " — лучший ход по расчёту Stockfish. " + explanation
      : "Не совсем. Лучший ход — " + correct + ". " + explanation;
    feedback.className = "move-quiz-feedback " + (isCorrect ? "correct" : "incorrect");
    quiz.querySelectorAll("button").forEach(button => {
      button.disabled = true;
      if (button.dataset.quizChoice === correct) button.classList.add("quiz-correct");
      else if (button === quizChoice) button.classList.add("quiz-wrong");
    });
    return;
  }

  const pvMove = event.target.closest("[data-pv-line]");
  if (pvMove) {
    previewBestLine(Number(pvMove.dataset.pvLine), Number(pvMove.dataset.pvPly), Number(pvMove.dataset.pvIndex));
    return;
  }

  const ply = event.target.closest("[data-ply]");
  if (ply) {
    state.analysis.cursor = Number(ply.dataset.ply);
    state.analysis.previewFen = null;
    state.analysis.previewTitle = "";
    state.analysis.previewEvalWhite = null;
    renderAnalysis();
    return;
  }

  const analysisAction = event.target.closest("[data-analysis-action]");
  if (analysisAction) {
    const count = state.analysis.records.length;
    const action = analysisAction.dataset.analysisAction;
    if (action === "start") state.analysis.cursor = 0;
    if (action === "prev") state.analysis.cursor = Math.max(0, state.analysis.cursor - 1);
    if (action === "next") state.analysis.cursor = Math.min(count, state.analysis.cursor + 1);
    if (action === "end") state.analysis.cursor = count;
    state.analysis.previewFen = null;
    state.analysis.previewTitle = "";
    state.analysis.previewEvalWhite = null;
    renderAnalysis();
  }
});

document.addEventListener("keydown", (event) => {
  if (state.page !== "analysis" || event.altKey || event.ctrlKey || event.metaKey) return;
  const target = event.target;
  if (target && (target.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(target.tagName))) return;
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  if (!state.analysis.records.length) return;
  event.preventDefault();
  state.analysis.cursor = Math.max(0, Math.min(state.analysis.records.length,
    state.analysis.cursor + (event.key === "ArrowRight" ? 1 : -1)));
  state.analysis.previewFen = null;
  state.analysis.previewTitle = "";
  state.analysis.previewEvalWhite = null;
  renderAnalysis();
});

$("#save-lichess-token").addEventListener("click", () => {
  const token = $("#lichess-token").value.trim();
  const status = $("#lichess-token-status");
  if (!token) {
    status.textContent = "Сначала вставь API-токен из своего аккаунта Lichess.";
    return;
  }
  sessionStorage.setItem(LICHESS_TOKEN_KEY, token);
  $("#lichess-token").value = "";
  status.textContent = "Токен сохранён только на время этой вкладки. Проверяем подключение…";
  loadOpeningPosition();
});
$("#clear-lichess-token").addEventListener("click", () => {
  sessionStorage.removeItem(LICHESS_TOKEN_KEY);
  $("#lichess-token").value = "";
  $("#lichess-token-status").textContent = "Токен отключён. Для загрузки дебютной базы подключи его снова.";
  state.opening.data = null;
  loadOpeningPosition();
});
if (getLichessToken()) {
  $("#lichess-token-status").textContent = "Личный токен подключён в этой вкладке.";
}


const API_BASE = localStorage.getItem("chesslab_api_base") || "";
const linkedAccounts = JSON.parse(localStorage.getItem("chesslab_accounts") || "{}");
let profileGames = [];

function saveLinkedAccounts() {
  localStorage.setItem("chesslab_accounts", JSON.stringify(linkedAccounts));
}

function renderGames() {
  const games = [...profileGames].sort((a, b) => Number(b.date || 0) - Number(a.date || 0));
  $("#games-count").textContent = games.length ? games.length + " партий загружено" : "Нет загруженных партий";
  $("#games-list").innerHTML = games.length ? games.map((game, index) => {
    const date = game.date ? new Date(Number(game.date) * 1000).toLocaleDateString("ru-RU") : "Дата неизвестна";
    const platform = game.platform === "chess.com" ? "Chess.com" : "Lichess";
    const outcomeClass = game.outcome === "Победа" ? "win" : game.outcome === "Поражение" ? "loss" : "draw";
    const resultSign = game.outcome === "Победа" ? "+" : game.outcome === "Поражение" ? "−" : "½";
    return '<article class="game-row" data-profile-game="' + index + '" tabindex="0" role="button" aria-label="Открыть партию с ' + escapeHtml(game.opponent || "соперником") + ' в анализаторе"><div class="game-platform ' + (game.platform === "chess.com" ? "chesscom" : "lichess") + '">' + (game.platform === "chess.com" ? "C" : "L") + '</div>' +
      '<div class="game-main"><strong>' + escapeHtml(game.opponent || "Соперник") + '</strong><span>' + platform + ' · ' + date + '</span></div>' +
      '<span class="game-color">' + escapeHtml(game.color || "—") + '</span><span class="game-opening">' + escapeHtml(game.opening || "Дебют не определён") + '</span>' +
      '<span class="game-result ' + outcomeClass + '"><b class="game-result-sign">' + resultSign + '</b> ' + escapeHtml(game.outcome || "—") + '</span>' +
      (game.url ? '<a class="game-open" href="' + escapeHtml(game.url) + '" target="_blank" rel="noreferrer">Открыть ↗</a>' : "") +
      '</article>';
  }).join("") : '<div class="empty-state">Партии не найдены. Проверь никнейм или привяжи другой аккаунт.</div>';
}

async function connectChessAccount(platform) {
  const input = $("#" + platform + "-username");
  const status = $("#" + platform + "-status");
  const username = input.value.trim();
  if (!username) { status.textContent = "Введи никнейм."; return; }
  status.textContent = "Проверяем аккаунт и загружаем партии…";
  try {
    const response = await fetch(API_BASE + "/api/accounts/verify", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ platform: platform === "chesscom" ? "chess.com" : "lichess", username })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || "Не удалось привязать аккаунт.");
    const key = platform === "chesscom" ? "chess.com" : "lichess";
    linkedAccounts[key] = data.username;
    saveLinkedAccounts();
    status.textContent = "Привязан: " + data.username;
    input.value = data.username;
    profileGames = profileGames.filter((game) => game.platform !== key).concat(data.games || []);
    renderGames();
  } catch (error) {
    status.textContent = error.message.includes("Failed to fetch")
      ? "Backend недоступен. Проверь, что сайт открыт через FastAPI."
      : error.message;
  }
}

async function refreshProfileGames() {
  profileGames = [];
  for (const [platform, username] of Object.entries(linkedAccounts)) {
    const key = platform === "chess.com" ? "chesscom" : "lichess";
    $("#" + key + "-username").value = username;
    $("#" + key + "-status").textContent = "Привязан: " + username;
    try {
      const response = await fetch(API_BASE + "/api/accounts/verify", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform, username })
      });
      const data = await response.json();
      if (response.ok) profileGames.push(...(data.games || []));
      else $("#" + key + "-status").textContent = data.detail || "Ошибка загрузки";
    } catch {
      $("#" + key + "-status").textContent = "Backend не запущен";
    }
  }
  renderGames();
}

$("#connect-chesscom").addEventListener("click", () => connectChessAccount("chesscom"));
$("#connect-lichess").addEventListener("click", () => connectChessAccount("lichess"));
$("#refresh-games").addEventListener("click", refreshProfileGames);
if (Object.keys(linkedAccounts).length) refreshProfileGames();



let gmSuggestTimer = null;
let selectedGmGame = null;
$("#gm-search").addEventListener("input", () => {
  clearTimeout(gmSuggestTimer);
  const q = $("#gm-search").value.trim();
  if (q.length < 2) return;
  gmSuggestTimer = setTimeout(async () => {
    try {
      const response = await fetch(API_BASE + "/api/masters/suggest?q=" + encodeURIComponent(q));
      const data = await response.json();
      $("#gm-suggestions").innerHTML = (data.players || []).map(p =>
        '<option value="' + escapeHtml(p.name) + '">' + escapeHtml([p.title, p.id].filter(Boolean).join(" · ")) + '</option>'
      ).join("");
    } catch { /* suggestions are optional */ }
  }, 250);
});
async function searchGmGames() {
  const username = $("#gm-search").value.trim();
  if (!username) return;
  $("#gm-search-status").textContent = "Ищем партии игрока…";
  $("#gm-games-list").innerHTML = '<div class="loading-state"><span class="loader"></span> Загружаем партии…</div>';
  try {
    const response = await fetch(API_BASE + "/api/masters/games?username=" + encodeURIComponent(username) + "&max_games=30");
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || "Не удалось загрузить партии.");
    $("#gm-games-title").textContent = data.username;
    $("#gm-games-count").textContent = data.games.length + " партий";
    const sourcePill = document.querySelector("#masters-page .source-pill");
    if (sourcePill) sourcePill.textContent = data.platform === "chess.com" ? "Chess.com · публичные партии" : "Lichess · резервный источник";
    $("#gm-search-status").textContent = "Показаны последние публичные партии Chess.com.";
    $("#gm-games-list").innerHTML = data.games.length ? data.games.map((g, i) =>
      '<button type="button" class="gm-game-row" data-gm-game="' + i + '" title="Открыть партию и сразу запустить анализ">' +
      '<span class="gm-game-main"><strong>' + escapeHtml(g.opening || "Дебют не указан") +
      (g.eco ? ' <small>' + escapeHtml(g.eco) + '</small>' : '') + '</strong><span>' +
      escapeHtml(g.white) + ' — ' + escapeHtml(g.black) + ' · ' +
      (g.date ? new Date(g.date * 1000).toLocaleDateString("ru-RU") : "Дата неизвестна") +
      '</span></span><span class="gm-game-action">Открыть анализ →</span></button>'
    ).join("") : '<div class="empty-state">Публичные партии не найдены.</div>';
    window.gmGames = data.games || [];
  } catch (error) {
    $("#gm-search-status").textContent = error.message;
    $("#gm-games-list").innerHTML = '<div class="error-state">' + escapeHtml(error.message) + '</div>';
  }
}
$("#gm-search-btn").addEventListener("click", searchGmGames);
$("#gm-search").addEventListener("keydown", e => { if (e.key === "Enter") searchGmGames(); });
async function openGameInAnalyzer(game) {
  if (!game?.pgn) {
    $("#gm-search-status").textContent = "У этой партии нет PGN, поэтому её нельзя загрузить в анализатор.";
    return;
  }
  $("#pgn-input").value = game.pgn;
  loadPgn(game.pgn);
  showPage("analysis");
  $("#pgn-message").textContent = "Партия загружена. Автоматически запускаем Stockfish…";
  await runAnalysis();
}
$("#gm-games-list").addEventListener("click", async e => {
  const row = e.target.closest("[data-gm-game]");
  if (!row) return;
  selectedGmGame = (window.gmGames || [])[Number(row.dataset.gmGame)];
  await openGameInAnalyzer(selectedGmGame);
});
$("#gm-send-analysis").addEventListener("click", () => openGameInAnalyzer(selectedGmGame));
$("#games-list").addEventListener("click", async e => {
  if (e.target.closest("a")) return;
  const row = e.target.closest("[data-profile-game]");
  if (!row) return;
  const games = [...profileGames].sort((a, b) => Number(b.date || 0) - Number(a.date || 0));
  await openGameInAnalyzer(games[Number(row.dataset.profileGame)]);
});
$("#games-list").addEventListener("keydown", async e => {
  if ((e.key !== "Enter" && e.key !== " ") || e.target.closest("a")) return;
  const row = e.target.closest("[data-profile-game]");
  if (!row) return;
  e.preventDefault();
  const games = [...profileGames].sort((a, b) => Number(b.date || 0) - Number(a.date || 0));
  await openGameInAnalyzer(games[Number(row.dataset.profileGame)]);
});

$("#server-analyze-btn").addEventListener("click", async () => {
  const button = $("#server-analyze-btn");
  const pgn = $("#pgn-input").value.trim();
  if (!pgn) { $("#pgn-message").textContent = "Сначала загрузи PGN."; return; }
  button.disabled = true;
  button.textContent = "Сервер анализирует…";
  $("#review-list").innerHTML = '<div class="loading-state"><span class="loader"></span> Серверный Stockfish проверяет ходы…</div>';
  try {
    const response = await fetch(API_BASE + "/api/analyze", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pgn, depth: Number($("#analysis-depth").value) || 14 })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || "Ошибка серверного анализа.");
    const issues = (data.moves || []).filter((item) => item.type !== "best" && item.type !== "good");
    $("#review-count").textContent = String(issues.length);
    $("#review-list").innerHTML = issues.length ? issues.map((item) =>
      '<article class="review-item ' + item.type + '"><div class="review-item-head"><span class="review-move">' +
      (item.color === 'black' ? item.move + '... ' : item.move + '. ') + escapeHtml(item.played) + '</span><span class="review-tag">' + moveLabel(item.type) +
      '</span></div><div class="review-loss">Потеряно: ' + item.loss.toFixed(2) + ' пешки · серверный Stockfish</div>' +
      '<p class="review-explanation">' + escapeHtml(item.explanation) + '</p><div class="review-line">' +
      '<span class="review-line-label">ЛУЧШИЙ ХОД</span><div class="review-line-text">' + escapeHtml(item.best) +
      '</div></div></article>').join("") : '<div class="empty-state">Серьёзных ошибок не найдено.</div>';
    $("#pgn-message").textContent = "Серверный анализ завершён: " + data.moves.length + " ходов.";
    $("#pgn-message").style.color = "#66836b";
  } catch (error) {
    $("#review-list").innerHTML = '<div class="error-state">' + escapeHtml(error.message.includes("Failed to fetch")
      ? "Backend недоступен или не настроен серверный Stockfish." : error.message) + '</div>';
  } finally {
    button.disabled = false;
    button.textContent = "Серверный разбор";
  }
});

$("#load-pgn").addEventListener("click", () => loadPgn($("#pgn-input").value.trim()));
$("#sample-pgn").addEventListener("click", () => {
  $("#pgn-input").value = SAMPLE_PGN;
  loadPgn(SAMPLE_PGN);
});
$("#analyze-btn").addEventListener("click", runAnalysis);
$("#cancel-analysis").addEventListener("click", cancelAnalysis);
$("#pgn-file").addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  const text = await file.text();
  $("#pgn-input").value = text;
  loadPgn(text);
  event.target.value = "";
});

$("#pgn-input").value = SAMPLE_PGN;
loadPgn(SAMPLE_PGN);
renderBoard("opening-board", START_FEN, "white", { interactive: true });
renderOpening();
loadOpeningPosition();

window.addEventListener("beforeunload", () => engineWorker?.terminate());
