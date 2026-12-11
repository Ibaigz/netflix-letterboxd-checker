import asyncio
import logging
import re
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta

import httpx
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import cines
from justwatch_check import check_providers_es, debug_check
from letterboxd import LetterboxdError, get_slugs, get_title_year

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("netflix-letterboxd-checker")

REFRESH_HOUR = 6  # hora de Madrid a la que se refrescan las sesiones cada día
MIN_MANUAL_REFRESH = 1800  # segundos entre refrescos manuales (cortesía con Sensacine)
_cines_state = {"running": False, "last_try": 0.0, "last_error": None}


async def _refresh_cines() -> None:
    if _cines_state["running"]:
        return
    _cines_state["running"] = True
    _cines_state["last_try"] = time.time()
    try:
        await cines.refresh()
        _cines_state["last_error"] = None
    except Exception as e:  # noqa: BLE001
        logger.exception("Fallo refrescando cines")
        _cines_state["last_error"] = str(e)
    finally:
        _cines_state["running"] = False


async def _cines_loop() -> None:
    """Refresca al arrancar si los datos no son de hoy y luego cada día a las 06:00."""
    if cines.is_stale(cines.load()):
        await _refresh_cines()
    while True:
        now = datetime.now(cines.TZ)
        nxt = now.replace(hour=REFRESH_HOUR, minute=0, second=0, microsecond=0)
        if nxt <= now:
            nxt += timedelta(days=1)
        await asyncio.sleep((nxt - now).total_seconds())
        await _refresh_cines()


@asynccontextmanager
async def lifespan(_: FastAPI):
    task = asyncio.create_task(_cines_loop())
    yield
    task.cancel()


app = FastAPI(title="Letterboxd -> Netflix España", lifespan=lifespan)


@app.middleware("http")
async def sin_cache_obsoleta(request, call_next):
    """El navegador revalida siempre los archivos del front (ETag): así un
    despliegue nuevo llega sin tener que vaciar la caché a mano."""
    resp = await call_next(request)
    if request.method == "GET" and "cache-control" not in resp.headers:
        resp.headers["Cache-Control"] = "no-cache"
    return resp

# CORS abierto: es una herramienta de uso personal/local, el frontend es un
# HTML suelto que puede servirse desde cualquier origen (file://, un puerto
# distinto, etc.)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Estado de jobs en memoria. Vale para uso local de una sola persona; se
# pierde al reiniciar el proceso, y no hace falta más para esto.
JOBS: dict[str, dict] = {}

DELAY_BETWEEN_FILMS = 0.4  # segundos, cortesía con Letterboxd/JustWatch


USERNAME_RE = re.compile(r"^[A-Za-z0-9_\-]{1,40}$")
MAX_RUNNING_SCANS = 3


class ScanRequest(BaseModel):
    username: str
    list_type: str = "watchlist"  # "watchlist" o "watched"


def _start_scan(username: str, list_type: str) -> dict:
    username = username.strip()
    if not username:
        raise HTTPException(400, "Falta el usuario de Letterboxd")
    if not USERNAME_RE.match(username):
        raise HTTPException(400, "Usuario de Letterboxd no válido (solo letras, números, guiones y guiones bajos)")
    if list_type not in ("watchlist", "watched"):
        raise HTTPException(400, "list_type debe ser 'watchlist' o 'watched'")

    key = (username.lower(), list_type)
    running = [(jid, j) for jid, j in JOBS.items() if j["status"] == "running"]
    # Un escaneo igual ya en marcha se reutiliza: evita duplicar peticiones a
    # Letterboxd si se pulsa dos veces o se repite la petición.
    for jid, j in running:
        if j.get("key") == key:
            return {"job_id": jid}
    if len(running) >= MAX_RUNNING_SCANS:
        raise HTTPException(429, "Hay demasiados escaneos en marcha. Prueba en un par de minutos.")

    job_id = str(uuid.uuid4())
    JOBS[job_id] = {
        "key": key,
        "status": "running",  # running | done | error
        "total": 0,
        "done": 0,
        "current": None,
        "results": [],
        "films": [],  # todas las películas comprobadas (para cruzar con cines)
        "errors": [],  # errores por película (JustWatch/Letterboxd), no cortan el escaneo
        "error": None,  # error que corta el escaneo entero
    }
    asyncio.create_task(_run_scan(job_id, username, list_type))
    return {"job_id": job_id}


@app.post("/scan")
async def start_scan(req: ScanRequest):
    return _start_scan(req.username, req.list_type)


@app.get("/scan")
async def start_scan_get(username: str = Query(...), list_type: str = "watchlist"):
    """Igual que POST /scan. Existe para poder usarse a través del proxy del
    dashboard, que solo reenvía peticiones GET."""
    return _start_scan(username, list_type)


async def _run_scan(job_id: str, username: str, list_type: str):
    job = JOBS[job_id]
    try:
        async with httpx.AsyncClient() as client:
            slugs = await get_slugs(client, username, list_type)
            job["total"] = len(slugs)
            logger.info("Escaneo %s: %d películas encontradas en %s/%s", job_id, len(slugs), username, list_type)

            for slug in slugs:
                info = await get_title_year(client, slug)
                job["current"] = info["title"]
                logger.info("[%s] comprobando: %r (año=%s, slug=%s)", job_id, info["title"], info["year"], slug)

                job["films"].append(
                    {
                        "title": info["title"],
                        "year": info["year"],
                        "tmdb_id": info.get("tmdb_id"),
                        "letterboxd_url": f"https://letterboxd.com/film/{slug}/",
                    }
                )
                nf = await check_providers_es(info["title"], info["year"], info.get("tmdb_id"))

                if nf.get("error"):
                    logger.warning("[%s] error comprobando %r: %s", job_id, info["title"], nf["error"])
                    job["errors"].append({"title": info["title"], "error": nf["error"]})

                if nf["available"]:
                    job["results"].append(
                        {
                            "title": info["title"],
                            "year": info["year"],
                            "tmdb_id": info.get("tmdb_id"),
                            "letterboxd_url": f"https://letterboxd.com/film/{slug}/",
                            "providers": nf["providers"],
                            "poster": nf["poster"],
                        }
                    )

                job["done"] += 1
                await asyncio.sleep(DELAY_BETWEEN_FILMS)

        job["status"] = "done"
        job["current"] = None
        logger.info(
            "[%s] terminado: %d/%d comprobadas, %d en streaming (Netflix/Prime), %d errores",
            job_id, job["done"], job["total"], len(job["results"]), len(job["errors"]),
        )

    except LetterboxdError as e:
        logger.error("[%s] LetterboxdError: %s", job_id, e)
        job["status"] = "error"
        job["error"] = str(e)
    except Exception as e:  # noqa: BLE001
        logger.exception("[%s] error inesperado", job_id)
        job["status"] = "error"
        job["error"] = f"Error inesperado: {e}"


@app.get("/status/{job_id}")
async def status(job_id: str):
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "job no encontrado")
    return job


@app.get("/cines")
async def get_cines():
    data = cines.load()
    if not data:
        raise HTTPException(503, "Todavía no hay sesiones: la primera carga está en marcha, prueba en un minuto.")
    return {**data, "refrescando": _cines_state["running"], "error": _cines_state["last_error"],
            "desactualizado": cines.is_stale(data)}


@app.api_route("/cines/refresh", methods=["GET", "POST"])
async def refresh_cines():
    if _cines_state["running"]:
        return {"ok": True, "estado": "ya se está actualizando"}
    espera = MIN_MANUAL_REFRESH - (time.time() - _cines_state["last_try"])
    if espera > 0:
        raise HTTPException(429, f"Se actualizó hace poco. Vuelve a intentarlo en {int(espera // 60) + 1} min.")
    asyncio.create_task(_refresh_cines())
    return {"ok": True, "estado": "actualizando"}


@app.get("/health")
async def health():
    return {"ok": True}


@app.get("/debug/check")
async def debug_check_endpoint(title: str, year: int | None = None):
    """
    Diagnóstico del lado JustWatch: qué ve JustWatch al buscar `title`, con
    todos los candidatos que devuelve (título, año, si tiene Netflix ES en
    suscripción, similitud con lo buscado). Pensado para probar en el
    navegador, ej:
    http://localhost:8000/debug/check?title=Cocaine%20Bear&year=2023
    """
    return await debug_check(title, year)


@app.get("/debug/letterboxd/{slug}")
async def debug_letterboxd_endpoint(slug: str):
    """
    Diagnóstico del lado Letterboxd: qué título/año extraemos de la ficha
    de una película a partir de su slug. El slug es la parte de la URL
    después de /film/, ej. para https://letterboxd.com/film/cocaine-bear/
    el slug es "cocaine-bear":
    http://localhost:8000/debug/letterboxd/cocaine-bear
    """
    async with httpx.AsyncClient() as client:
        return await get_title_year(client, slug)


# Frontend servido por el propio backend (misma URL, sin CORS ni abrir el HTML a mano).
# Se monta al final para que no tape las rutas de la API.
app.mount("/", StaticFiles(directory="static", html=True), name="static")
