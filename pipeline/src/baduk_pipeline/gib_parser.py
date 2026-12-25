"""Tygem UTF-8 .txt / legacy .gib and SGF parser with 19x19 board simulation."""

from __future__ import annotations

import hashlib
import os
import re
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, List, Optional, Tuple

COLS = "ABCDEFGHJKLMNOPQRST"  # GTP columns (I skipped)
SGF_COORDS = "abcdefghijklmnopqrs"


def xy_to_gtp(x: int, y: int) -> str:
    """Convert 0-indexed (x=left..right, y=top..bottom) to GTP coordinate."""
    if not (0 <= x < 19 and 0 <= y < 19):
        raise ValueError(f"Coordinates out of bounds: ({x}, {y})")
    return f"{COLS[x]}{19 - y}"


def gtp_to_xy(gtp: str) -> Optional[Tuple[int, int]]:
    """Convert GTP coordinate (e.g. 'Q4') to 0-indexed (x, y), or None for pass."""
    if not gtp or gtp.lower() == "pass":
        return None
    col = COLS.index(gtp[0].upper())
    row = 19 - int(gtp[1:])
    if not (0 <= col < 19 and 0 <= row < 19):
        raise ValueError(f"Invalid GTP coordinate: {gtp}")
    return (col, row)


def xy_to_sgf(x: int, y: int) -> str:
    return f"{SGF_COORDS[x]}{SGF_COORDS[y]}"


def sgf_to_xy(coord: str) -> Optional[Tuple[int, int]]:
    if not coord or len(coord) != 2 or coord == "tt":
        return None
    x = SGF_COORDS.index(coord[0].lower())
    y = SGF_COORDS.index(coord[1].lower())
    return (x, y)


def gtp_to_sgf(gtp: str) -> str:
    xy = gtp_to_xy(gtp)
    return "" if xy is None else xy_to_sgf(*xy)


def sgf_to_gtp(coord: str) -> str:
    xy = sgf_to_xy(coord)
    return "pass" if xy is None else xy_to_gtp(*xy)


def tygem_level_to_rank(level: int) -> str:
    """Convert Tygem numeric level (14=4k, 15=3k, 17=1k, 18=1d) to rank string."""
    if level <= 17:
        kyu = max(1, 18 - level)
        return f"{kyu}k"
    dan = level - 17
    return f"{dan}d"


@dataclass
class ParsedGame:
    game_hash: str
    source_file: str
    source_type: str  # "tygem" or "mobile_sgf"
    date: str
    black_name: str
    white_name: str
    black_rank: str
    white_rank: str
    my_color: str  # "B" or "W"
    komi: float
    condition: str
    result_raw: str
    winner: Optional[str]  # "B", "W", or None
    won: Optional[bool]
    moves: List[Tuple[str, str]]  # [("B", "Q4"), ...]
    setup_stones: List[Tuple[str, str]] = field(default_factory=list)
    scenario: Optional[str] = None

    def to_sgf(self) -> str:
        """Export as standard FF[4] SGF with Korean rules and exact komi."""
        re_str = self._sgf_result()
        parts = [
            "(;FF[4]GM[1]SZ[19]RU[Korean]",
            f"KM[{self.komi:g}]",
            f"PB[{_escape_sgf(self.black_name)}]",
            f"PW[{_escape_sgf(self.white_name)}]",
            f"BR[{_escape_sgf(self.black_rank)}]",
            f"WR[{_escape_sgf(self.white_rank)}]",
            f"DT[{_escape_sgf(self.date[:10])}]",
            f"RE[{_escape_sgf(re_str)}]",
        ]
        if self.setup_stones:
            ab = "".join(f"[{gtp_to_sgf(m)}]" for c, m in self.setup_stones if c == "B")
            aw = "".join(f"[{gtp_to_sgf(m)}]" for c, m in self.setup_stones if c == "W")
            if ab:
                parts.append(f"AB{ab}")
            if aw:
                parts.append(f"AW{aw}")
        for color, gtp in self.moves:
            parts.append(f";{color}[{gtp_to_sgf(gtp)}]")
        parts.append(")")
        return "".join(parts)

    def _sgf_result(self) -> str:
        if not self.winner:
            return "?"
        if "불계" in self.result_raw or "+R" in self.result_raw:
            return f"{self.winner}+R"
        if "시간" in self.result_raw or "+T" in self.result_raw:
            return f"{self.winner}+T"
        if "접속" in self.result_raw:
            return f"{self.winner}+F"
        m = re.search(r"(\d+)\s*집\s*반", self.result_raw)
        if m:
            return f"{self.winner}+{int(m.group(1)) + 0.5:g}"
        m2 = re.search(r"(\d+(?:\.\d+)?)\s*집", self.result_raw)
        if m2:
            return f"{self.winner}+{m2.group(1)}"
        m3 = re.search(r"[BW]\+([^\s\]]+)", self.result_raw)
        if m3:
            return f"{self.winner}+{m3.group(1)}"
        return f"{self.winner}+R"


def _escape_sgf(val: str) -> str:
    return val.replace("\\", "\\\\").replace("]", "\\]")


def decode_gibo_bytes(raw: bytes) -> Tuple[str, str]:
    """Decode gibo bytes with UTF-8 primary and CP949/EUC-KR legacy fallback."""
    for enc in ("utf-8-sig", "utf-8", "cp949", "euc-kr"):
        try:
            return raw.decode(enc), enc
        except UnicodeDecodeError:
            continue
    raise ValueError("Unable to decode gibo file as UTF-8, CP949, or EUC-KR")


def compute_game_hash(
    moves: List[Tuple[str, str]],
    komi: float,
    my_color: str,
    setup_stones: Optional[List[Tuple[str, str]]] = None,
) -> str:
    """Deterministic SHA-256 fingerprint for deduplicating games across uploads."""
    h = hashlib.sha256()
    h.update(f"komi={komi:g}|me={my_color}|".encode("utf-8"))
    if setup_stones:
        for c, m in sorted(setup_stones):
            h.update(f"S:{c}:{m};".encode("utf-8"))
    for c, m in moves:
        h.update(f"{c}:{m};".encode("utf-8"))
    return h.hexdigest()[:16]


def parse_korean_result(result_raw: str) -> Optional[str]:
    """Parse Tygem Korean result string handling both 승 (win) and 패 (loss)."""
    s = result_raw.strip()
    if not s:
        return None
    if s.startswith("백"):
        return "B" if "패" in s else "W"
    if s.startswith("흑"):
        return "W" if "패" in s else "B"
    if s.upper().startswith("B+"):
        return "B"
    if s.upper().startswith("W+"):
        return "W"
    return None


def parse_tygem_gib_text(
    text: str,
    source_file: str,
    player_id: str = "BCStone",
) -> ParsedGame:
    """Parse a Tygem .txt / .gib record into a ParsedGame."""
    hdr = {}
    for m in re.finditer(r"\\\[([A-Z0-9_]+)=(.*?)\\\]", text):
        hdr[m.group(1)] = m.group(2).strip()

    b_name = hdr.get("GAMEBLACKNAME", "") or hdr.get("GAMEBLACKNICK", "")
    w_name = hdr.get("GAMEWHITENAME", "") or hdr.get("GAMEWHITENICK", "")
    b_nick = hdr.get("GAMEBLACKNICK", "")
    w_nick = hdr.get("GAMEWHITENICK", "")

    pid = player_id.lower()
    if pid in w_name.lower() or pid in w_nick.lower():
        my_color = "W"
    elif pid in b_name.lower() or pid in b_nick.lower():
        my_color = "B"
    else:
        raise ValueError(
            f"Player '{player_id}' not found in {source_file} (B={b_name!r}, W={w_name!r})"
        )

    b_level = int(hdr.get("GAMEBLACKLEVEL", "15") or "15")
    w_level = int(hdr.get("GAMEWHITELEVEL", "15") or "15")
    b_rank = tygem_level_to_rank(b_level)
    w_rank = tygem_level_to_rank(w_level)

    gongje_str = hdr.get("GAMEGONGJE", "65")
    komi = int(gongje_str) / 10.0 if gongje_str.lstrip("-").isdigit() else 6.5

    result_raw = hdr.get("GAMERESULT", "")
    winner = parse_korean_result(result_raw)
    won = (winner == my_color) if winner else None

    date_raw = hdr.get("GAMEDATE", "")
    # Normalize YYYY-MM-DD-HH-MM-SS -> YYYY-MM-DD HH:MM:SS
    dm = re.match(r"(\d{4}-\d{2}-\d{2})-(\d{2})-(\d{2})-(\d{2})", date_raw)
    date_norm = f"{dm.group(1)}T{dm.group(2)}:{dm.group(3)}:{dm.group(4)}" if dm else date_raw

    moves: List[Tuple[str, str]] = []
    in_gs = False
    for line in text.splitlines():
        s = line.strip()
        if s == "\\GS":
            in_gs = True
            continue
        if s == "\\GE":
            in_gs = False
            continue
        if not in_gs or not s:
            continue
        parts = s.split()
        cmd = parts[0]
        if cmd == "STO" and len(parts) >= 6:
            branch = int(parts[1])
            if branch != 0:
                continue
            color = "B" if int(parts[3]) == 1 else "W"
            x, y = int(parts[4]), int(parts[5])
            moves.append((color, xy_to_gtp(x, y)))
        elif cmd == "SKI" and len(parts) >= 3:
            branch = int(parts[1])
            if branch != 0:
                continue
            next_color = "W" if (moves and moves[-1][0] == "B") else "B"
            moves.append((next_color, "pass"))

    norm_file = unicodedata.normalize("NFC", os.path.basename(source_file))
    ghash = compute_game_hash(moves, komi, my_color)
    return ParsedGame(
        game_hash=ghash,
        source_file=norm_file,
        source_type="tygem",
        date=date_norm,
        black_name=b_name,
        white_name=w_name,
        black_rank=b_rank,
        white_rank=w_rank,
        my_color=my_color,
        komi=komi,
        condition=hdr.get("GAMECONDITION", ""),
        result_raw=result_raw,
        winner=winner,
        won=won,
        moves=moves,
    )


def parse_sgf_text(
    text: str,
    source_file: str,
    player_id: str = "BCStone",
) -> ParsedGame:
    """Parse a standard FF[4] SGF (e.g. mobile 19x19 sparring match) into ParsedGame."""

    def get_prop(tag: str) -> str:
        m = re.search(rf"\b{tag}\[((?:\\.|[^\]])*)\]", text)
        return m.group(1).replace("\\]", "]").replace("\\\\", "\\") if m else ""

    b_name = get_prop("PB") or "Black"
    w_name = get_prop("PW") or "White"
    pid = player_id.lower()
    if pid in w_name.lower():
        my_color = "W"
    elif pid in b_name.lower():
        my_color = "B"
    else:
        my_color = "B"

    komi_str = get_prop("KM") or "6.5"
    try:
        komi = float(komi_str)
    except ValueError:
        komi = 6.5

    result_raw = get_prop("RE")
    winner = parse_korean_result(result_raw)
    won = (winner == my_color) if winner else None

    setup_stones: List[Tuple[str, str]] = []
    for tag, color in (("AB", "B"), ("AW", "W")):
        for block in re.finditer(rf"\b{tag}((?:\[[a-s]{{2}}\])+)", text):
            for c in re.findall(r"\[([a-s]{2})\]", block.group(1)):
                setup_stones.append((color, sgf_to_gtp(c)))

    # Parse main-line moves (stop before variations if any)
    moves: List[Tuple[str, str]] = []
    for m in re.finditer(r";\s*([BW])\[([a-t]{0,2})\]", text):
        color = m.group(1)
        coord = m.group(2)
        moves.append((color, sgf_to_gtp(coord)))

    norm_file = unicodedata.normalize("NFC", os.path.basename(source_file))
    ghash = compute_game_hash(moves, komi, my_color, setup_stones)
    return ParsedGame(
        game_hash=ghash,
        source_file=norm_file,
        source_type="mobile_sgf",
        date=get_prop("DT") or "",
        black_name=b_name,
        white_name=w_name,
        black_rank=get_prop("BR") or "3k",
        white_rank=get_prop("WR") or "1k",
        my_color=my_color,
        komi=komi,
        condition=get_prop("GN") or "Mobile 19x19 Match",
        result_raw=result_raw,
        winner=winner,
        won=won,
        moves=moves,
        setup_stones=setup_stones,
        scenario=get_prop("PC") or None,
    )


def parse_game_file(path: Path | str, player_id: str = "BCStone") -> ParsedGame:
    """Auto-detect and parse a Tygem .txt/.gib file or .sgf file."""
    p = Path(path)
    raw = p.read_bytes()
    text, _ = decode_gibo_bytes(raw)
    stripped = text.lstrip()
    if stripped.startswith("(") and ";FF" in stripped[:60]:
        return parse_sgf_text(text, str(p), player_id=player_id)
    if "\\HS" in text or "\\GS" in text:
        return parse_tygem_gib_text(text, str(p), player_id=player_id)
    if p.suffix.lower() == ".sgf":
        return parse_sgf_text(text, str(p), player_id=player_id)
    raise ValueError(f"Unrecognized game file format: {p.name}")


def reconstruct_board_state(
    moves: Iterable[Tuple[str, str]],
    up_to_turn: int,
    setup_stones: Optional[Iterable[Tuple[str, str]]] = None,
) -> List[List[Optional[str]]]:
    """Simulate 19x19 Go captures accurately up to turn `up_to_turn` (0-indexed)."""
    board: List[List[Optional[str]]] = [[None] * 19 for _ in range(19)]
    if setup_stones:
        for color, gtp in setup_stones:
            xy = gtp_to_xy(gtp)
            if xy:
                board[xy[1]][xy[0]] = color

    def neighbors(x: int, y: int):
        if x > 0:
            yield (x - 1, y)
        if x < 18:
            yield (x + 1, y)
        if y > 0:
            yield (x, y - 1)
        if y < 18:
            yield (x, y + 1)

    def group_and_liberties(sx: int, sy: int):
        c = board[sy][sx]
        stack = [(sx, sy)]
        visited = {(sx, sy)}
        libs = set()
        while stack:
            cx, cy = stack.pop()
            for nx, ny in neighbors(cx, cy):
                val = board[ny][nx]
                if val is None:
                    libs.add((nx, ny))
                elif val == c and (nx, ny) not in visited:
                    visited.add((nx, ny))
                    stack.append((nx, ny))
        return visited, libs

    for idx, (color, gtp) in enumerate(moves):
        if idx >= up_to_turn:
            break
        xy = gtp_to_xy(gtp)
        if xy is None:
            continue
        x, y = xy
        board[y][x] = color
        opp = "W" if color == "B" else "B"
        # Capture adjacent opponent groups with 0 liberties
        for nx, ny in neighbors(x, y):
            if board[ny][nx] == opp:
                grp, libs = group_and_liberties(nx, ny)
                if not libs:
                    for gx, gy in grp:
                        board[gy][gx] = None
        # Self-capture guard (rare / illegal, remove if 0 liberties)
        grp, libs = group_and_liberties(x, y)
        if not libs:
            for gx, gy in grp:
                board[gy][gx] = None

    return board


def board_to_stone_lists(board: List[List[Optional[str]]]) -> Tuple[List[str], List[str]]:
    """Convert 19x19 board matrix to sorted GTP coordinate lists (black_stones, white_stones)."""
    blacks: List[str] = []
    whites: List[str] = []
    for y in range(19):
        for x in range(19):
            c = board[y][x]
            if c == "B":
                blacks.append(xy_to_gtp(x, y))
            elif c == "W":
                whites.append(xy_to_gtp(x, y))
    return blacks, whites
