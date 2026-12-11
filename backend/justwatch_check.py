"""
Comprobación de disponibilidad en Netflix y Prime Video España usando la API GraphQL no
oficial de JustWatch, a través de la librería `simple-justwatch-python-api`
(https://pypi.org/project/simple-justwatch-python-api/).

Es una API no documentada y de terceros: puede cambiar sin aviso. Uso
personal/no comercial, tal y como indica la propia librería.

Nota sobre el parámetro `providers` de la búsqueda: la librería permite
pasarlo para filtrar ya en la propia query de JustWatch (`packages` dentro
de `searchTitlesFilter`). En teoría eso debería bastar para pedir "solo
títulos con oferta de Netflix", pero es un campo no documentado y de
comportamiento no garantizado. En vez de depender de que ese filtro haga
exactamente lo que promete, aquí se busca sin filtrar por proveedor y se
comprueba directamente, en las ofertas que trae cada resultado para el país
pedido (ES), si Netflix o Prime Video están ahí. Es más lento (la búsqueda puede traer
resultados sin Netflix que luego se descartan) pero no depende de una
suposición sobre un campo no oficial.
"""

import asyncio
import re
import unicodedata
from difflib import SequenceMatcher

from simplejustwatchapi.justwatch import search as jw_search

# Servicios que se comprueban. Cada uno agrupa los "paquetes" de JustWatch que
# cuentan como incluidos en esa suscripción:
# - Netflix: nfx (plan normal) y nfa (Estándar con anuncios).
# - Prime Video: prv y pva (con anuncios). NO cuentan "amz" (Amazon Video, la
#   tienda de alquiler/compra) ni los "Amazon Channels" (HBO Max, Apple TV,
#   SkyShowtime vendidos a través de Amazon), que son suscripciones aparte.
PROVIDERS = {
    "netflix": {"label": "Netflix", "short_names": {"nfx", "nfa"}},
    "prime": {"label": "Prime Video", "short_names": {"prv", "pva"}},
}
# Tipos de monetización que cuentan como "incluido en la suscripción".
# Se excluye deliberadamente RENT y BUY: eso no es "está en Netflix",
# es "se puede alquilar/comprar a través del enlace de Netflix".
SUBSCRIPTION_TYPES = {"FLATRATE", "ADS"}

# Umbral de similitud de título (0-1). Por debajo de esto, se descarta el
# resultado aunque tenga oferta de Netflix: es señal de que es una película
# distinta con nombre parecido, no la que se buscaba.
TITLE_SIMILARITY_THRESHOLD = 0.6

SEARCH_COUNT = 10


def _normalize(text: str) -> str:
    """minúsculas, sin acentos, sin puntuación, espacios colapsados."""
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii")
    text = text.lower()
    text = re.sub(r"[^a-z0-9]+", " ", text)
    return text.strip()


def _title_similarity(a: str, b: str) -> float:
    return SequenceMatcher(None, _normalize(a), _normalize(b)).ratio()


def _offers_by_provider(entry) -> dict[str, object]:
    """{"netflix": oferta, "prime": oferta} con lo que está incluido en suscripción."""
    found: dict[str, object] = {}
    for offer in entry.offers:
        if offer.monetization_type not in SUBSCRIPTION_TYPES:
            continue
        for key, info in PROVIDERS.items():
            if offer.package.short_name in info["short_names"] and (
                key not in found or (not found[key].url and offer.url)
            ):
                found[key] = offer
    return found


def _search(title: str) -> list:
    return jw_search(
        title=title,
        country="ES",
        language="es",
        count=SEARCH_COUNT,
        best_only=True,
        object_types="MOVIE",
    )


def _check_sync(title: str, year: int | None, tmdb_id: str | None = None) -> dict:
    try:
        results = _search(title)
    except Exception as e:  # noqa: BLE001 - queremos capturar cualquier fallo de red/API
        return {"available": False, "providers": {}, "poster": None, "error": str(e)}

    best_match = None  # (similitud, entry, ofertas por servicio)

    # Si conocemos el ID de TMDB y JustWatch tiene esa ficha, nos fiamos solo
    # de ella: aunque no esté en Netflix/Prime (p. ej. solo en Disney+), la
    # respuesta correcta es "no está". Sin esto, una película distinta con un
    # título parecido ("Encanto" / "El encanto") daba un falso positivo.
    id_entries = [e for e in results if tmdb_id and str(e.tmdb_id) == str(tmdb_id)]

    if id_entries:
        candidates = [(e, 2.0) for e in id_entries]
    else:
        # Sin ID (o JustWatch no lo devuelve): título + año como respaldo.
        candidates = []
        for entry in results:
            if year and entry.release_year and abs(entry.release_year - year) > 1:
                continue
            similarity = _title_similarity(title, entry.title or "")
            if similarity >= TITLE_SIMILARITY_THRESHOLD:
                candidates.append((entry, similarity))

    for entry, similarity in candidates:
        offers = _offers_by_provider(entry)
        if offers and (best_match is None or similarity > best_match[0]):
            best_match = (similarity, entry, offers)

    if not best_match:
        return {"available": False, "providers": {}, "poster": None, "error": None}

    _, entry, offers = best_match
    return {
        "available": True,
        "providers": {key: (offer.url or entry.url) for key, offer in offers.items()},
        "poster": entry.poster,
        "error": None,
    }


async def check_providers_es(title: str, year: int | None, tmdb_id: str | None = None) -> dict:
    # La librería usa httpx de forma síncrona; la delegamos a un hilo para
    # no bloquear el event loop de FastAPI.
    return await asyncio.to_thread(_check_sync, title, year, tmdb_id)


def _debug_sync(title: str, year: int | None) -> dict:
    """
    Para depurar: qué ve JustWatch cuando buscamos este título, sin aplicar
    ningún filtro de similitud ni de año, para poder ver a ojo por qué algo
    no está matcheando.
    """
    try:
        results = _search(title)
    except Exception as e:  # noqa: BLE001
        return {"query": title, "error": str(e), "candidates": []}

    candidates = []
    for entry in results:
        offers = _offers_by_provider(entry)
        candidates.append(
            {
                "title": entry.title,
                "release_year": entry.release_year,
                "tmdb_id": entry.tmdb_id,
                "similarity_to_query": round(_title_similarity(title, entry.title or ""), 3),
                "included_in": sorted(offers),
                "urls": {k: o.url for k, o in offers.items()},
                "all_providers_es": sorted(
                    {o.package.short_name for o in entry.offers}
                ),
            }
        )

    return {"query": title, "requested_year": year, "error": None, "candidates": candidates}


async def debug_check(title: str, year: int | None) -> dict:
    return await asyncio.to_thread(_debug_sync, title, year)
