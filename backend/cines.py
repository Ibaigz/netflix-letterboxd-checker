"""
Sesiones de cine de hoy en los cines de Bilbao y alrededores, leídas de las
fichas públicas de cada cine en Sensacine (https://www.sensacine.com/cines/).

Reglas que sigue este módulo:
- Solo se piden las páginas /cines/cine/<id>/, que el robots.txt de Sensacine
  permite. No se tocan /_/ ni /ws/ (prohibidas), que es de donde el propio
  sitio carga los demás días. Por eso solo hay sesiones del día actual.
- Una petición por cine, con pausa entre ellas, una vez al día.
- User-Agent identificable, no se hace pasar por un navegador.

Cada sesión del HTML trae la hora ISO, la versión (doblada/original) y, si se
puede comprar, un enlace de compra del propio cine, que Sensacine ofusca en
base64 dentro de una clase CSS ("ACr" + base64 con "ACr" intercalado).

El emparejado con Letterboxd se hace por ID de TMDB: Sensacine no lo da, así
que se resuelve buscando el título en JustWatch (que sí devuelve tmdb_id) y se
guarda en caché en disco para no repetir búsquedas.
"""

import asyncio
import base64
import binascii
import json
import logging
import os
import re
import unicodedata
from datetime import datetime
from difflib import SequenceMatcher
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx
from bs4 import BeautifulSoup
from simplejustwatchapi.justwatch import search as jw_search

logger = logging.getLogger("netflix-letterboxd-checker.cines")

TZ = ZoneInfo("Europe/Madrid")
BASE = "https://www.sensacine.com"
DATA_DIR = Path(os.environ.get("DATA_DIR", "data"))
CINES_FILE = DATA_DIR / "cines.json"
TMDB_CACHE_FILE = DATA_DIR / "tmdb_map.json"

USER_AGENT = (
    "letterboxd-netflix-checker/1.0 (uso personal; una pasada diaria; "
    "+https://github.com/Ibaigz/netflix-letterboxd-checker)"
)
DELAY_BETWEEN_CINEMAS = 3.0  # segundos

# Cines de Bilbao y alrededores (~25 km). El id es el de Sensacine.
CINES = [
    {"id": "E0737", "name": "Golem Alhóndiga", "city": "Bilbao"},
    {"id": "E0488", "name": "Multicines 7", "city": "Bilbao"},
    {"id": "E0424", "name": "Cinesa Max Ocio", "city": "Barakaldo"},
    {"id": "E0626", "name": "Yelmo Megapark", "city": "Barakaldo"},
    {"id": "E0376", "name": "Yelmo Artea", "city": "Leioa"},
    {"id": "G05BL", "name": "Odeon Multicines Ballonti", "city": "Portugalete"},
]


# ---------------------------------------------------------------- parseo

def _decode_booking(el) -> str | None:
    """Enlace de compra: va ofuscado en una clase que empieza por 'ACr'."""
    for cls in el.get("class", []):
        if cls.startswith("ACr"):
            raw = cls.replace("ACr", "")
            raw += "=" * (-len(raw) % 4)
            try:
                url = base64.b64decode(raw).decode("utf-8")
            except (binascii.Error, UnicodeDecodeError):
                return None
            return url if url.startswith(("http://", "https://")) else None
    return None


def _norm_version(label: str) -> str:
    low = label.lower()
    if "doblada" in low or "dobla" in low:
        return "dob"
    if "original" in low or "vose" in low or "v.o" in low or "subtit" in low:
        return "vo"
    return "otra"


def parse_cinema(html: str, cine: dict) -> dict:
    """Devuelve {cine, fecha, peliculas:[{sens_id,title,year,thumb,sesiones:[...]}]}."""
    soup = BeautifulSoup(html, "html.parser")

    holder = soup.select_one("#theaterpage-showtimes-index-ui")
    fecha = holder.get("data-selected-date") if holder else None

    peliculas = []
    for card in soup.select(".movie-card-theater"):
        link = card.select_one(".meta-title-link")
        if not link:
            continue
        m = re.search(r"pelicula-(\d+)", link.get("href", ""))
        if not m:
            continue

        year = None
        date_el = card.select_one(".meta-body-info .date")
        if date_el:
            ym = re.search(r"(\d{4})", date_el.get_text())
            year = int(ym.group(1)) if ym else None

        thumb_el = card.select_one("img.thumbnail-img")
        thumb = None
        if thumb_el:
            thumb = thumb_el.get("data-src") or thumb_el.get("src")

        sesiones = []
        for ver in card.select(".showtimes-version"):
            label_el = ver.select_one(".text")
            label = re.sub(r"\s+", " ", label_el.get_text(" ", strip=True)) if label_el else ""
            # "11 de diciembre de 2026 - En Versión doblada" -> "Versión doblada"
            label = re.sub(r"^.*? - ", "", label)
            label = re.sub(r"^[Ee]n\s+", "", label).strip()
            for h in ver.select(".showtimes-hour-item"):
                when = h.get("data-showtime-time")
                if not when:
                    continue
                try:
                    exps = json.loads(h.get("data-experiences", "[]"))
                except json.JSONDecodeError:
                    exps = []
                sesiones.append(
                    {
                        "cine_id": cine["id"],
                        "time": when,
                        "version": _norm_version(label),
                        "version_label": label,
                        "experiences": [e.split(".")[-1] for e in exps],
                        "url": _decode_booking(h),
                    }
                )

        if sesiones:
            peliculas.append(
                {
                    "sens_id": m.group(1),
                    "title": link.get_text(strip=True),
                    "year": year,
                    "thumb": thumb,
                    "sesiones": sesiones,
                }
            )

    return {"cine": cine, "fecha": fecha, "peliculas": peliculas}


# ----------------------------------------------------- TMDB vía JustWatch

def _normalize(text: str) -> str:
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii").lower()
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


def _resolve_sync(title: str, year: int | None) -> dict | None:
    try:
        results = jw_search(
            title=title, country="ES", language="es", count=10,
            best_only=True, object_types="MOVIE",
        )
    except Exception as e:  # noqa: BLE001
        logger.warning("JustWatch falló buscando %r: %s", title, e)
        return None

    target = _normalize(title)
    best = None  # (puntuación, entry)
    for e in results:
        if not e.tmdb_id:
            continue
        sim = SequenceMatcher(None, target, _normalize(e.title or "")).ratio()
        if sim < 0.8:
            continue
        score = sim
        # a igualdad de título, favorece el año cercano y lo más popular
        if year and e.release_year and abs(e.release_year - year) <= 1:
            score += 0.3
        votes = getattr(getattr(e, "scoring", None), "imdb_votes", None) or 0
        score += min(votes, 1_000_000) / 10_000_000
        if best is None or score > best[0]:
            best = (score, e)

    if not best:
        return None
    e = best[1]
    return {
        "tmdb_id": str(e.tmdb_id),
        "poster": (e.poster or "").replace("{profile}", "s332").replace("/s718/", "/s332/") or None,
        "title_es": e.title,
    }


def _load_json(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def _save_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)  # escritura atómica: nunca se lee un JSON a medias


# -------------------------------------------------------------- scraping

async def refresh() -> dict:
    """Descarga los cines, empareja con TMDB y guarda data/cines.json."""
    peliculas: dict[str, dict] = {}
    cines_ok, errores = [], []
    fecha_datos = None

    async with httpx.AsyncClient(headers={"User-Agent": USER_AGENT, "Accept-Language": "es-ES,es;q=0.9"},
                                 follow_redirects=True, timeout=30) as client:
        for i, cine in enumerate(CINES):
            if i:
                await asyncio.sleep(DELAY_BETWEEN_CINEMAS)
            url = f"{BASE}/cines/cine/{cine['id']}/"
            try:
                resp = await client.get(url)
                resp.raise_for_status()
                parsed = parse_cinema(resp.text, cine)
            except Exception as e:  # noqa: BLE001
                logger.warning("No se pudo leer %s: %s", cine["name"], e)
                errores.append({"cine": cine["name"], "error": str(e)})
                continue

            fecha_datos = fecha_datos or parsed["fecha"]
            n = sum(len(p["sesiones"]) for p in parsed["peliculas"])
            logger.info("%s: %d películas, %d sesiones", cine["name"], len(parsed["peliculas"]), n)
            cines_ok.append(cine)
            for p in parsed["peliculas"]:
                dest = peliculas.setdefault(
                    p["sens_id"],
                    {"sens_id": p["sens_id"], "title": p["title"], "year": p["year"],
                     "thumb": p["thumb"], "sesiones": []},
                )
                dest["sesiones"].extend(p["sesiones"])

    # Emparejado con TMDB (caché en disco; solo se busca lo que falta).
    cache = _load_json(TMDB_CACHE_FILE, {})
    for p in peliculas.values():
        if p["sens_id"] not in cache:
            cache[p["sens_id"]] = await asyncio.to_thread(_resolve_sync, p["title"], p["year"])
            await asyncio.sleep(0.4)
        hit = cache[p["sens_id"]]
        p["tmdb_id"] = hit["tmdb_id"] if hit else None
        p["poster"] = (hit or {}).get("poster") or p["thumb"]
    # Los fallos (None) se reintentan otro día: no se cachean de forma permanente.
    _save_json(TMDB_CACHE_FILE, {k: v for k, v in cache.items() if v})

    for p in peliculas.values():
        p["sesiones"].sort(key=lambda s: s["time"])

    if not cines_ok:
        raise RuntimeError("No se pudo leer ningún cine: " + "; ".join(e["error"] for e in errores))

    out = {
        "updated_at": datetime.now(TZ).isoformat(timespec="seconds"),
        "fecha": fecha_datos,
        "cines": cines_ok,
        "errores": errores,
        "peliculas": sorted(peliculas.values(), key=lambda p: p["title"].lower()),
    }
    _save_json(CINES_FILE, out)
    sin_id = sum(1 for p in out["peliculas"] if not p["tmdb_id"])
    logger.info("Cines: %d películas (%d sin ID de TMDB), %d cines con error",
                len(out["peliculas"]), sin_id, len(errores))
    return out


def load() -> dict | None:
    return _load_json(CINES_FILE, None)


def is_stale(data: dict | None) -> bool:
    """Los datos valen solo para su día: si no son de hoy, hay que refrescar."""
    return not data or data.get("fecha") != datetime.now(TZ).date().isoformat()
