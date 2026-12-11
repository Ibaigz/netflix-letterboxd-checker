# Letterboxd → Netflix, Prime Video y cines de Bilbao

Comprueba qué películas de tu watchlist (o de tus vistas) en Letterboxd están
disponibles ahora mismo en Netflix y Prime Video España, y cuáles tienen sesión
hoy en los cines de Bilbao.

## Cómo funciona

1. **Backend (FastAPI)**: dado un usuario de Letterboxd, hace scraping de sus
   páginas públicas (`/watchlist/` o `/films/`) para sacar el listado de
   películas, y por cada una consulta la API no oficial de JustWatch
   (vía la librería [`simple-justwatch-python-api`](https://pypi.org/project/simple-justwatch-python-api/))
   filtrando por Netflix España.
2. **Frontend**: un HTML suelto que llama al backend y muestra progreso en
   vivo + resultados.

## Arrancar

```bash
docker compose up -d --build
```

Abre **http://localhost:8000**: el propio backend sirve la web, así que no
hace falta abrir ningún HTML a mano. Desde otro dispositivo de la red,
usa la IP de la máquina en vez de `localhost`.

Sin Docker:

```bash
cd backend
pip install -r requirements.txt
mkdir -p static && cp -r ../frontend/* static/
uvicorn main:app --reload
```

La web recuerda tu usuario y guarda el último resultado de cada lista en el
navegador (`localStorage`), para no repetir un escaneo de varios minutos.

## Servicios de streaming

Se comprueban Netflix y Prime Video con las ofertas de JustWatch para España.
Solo cuenta lo **incluido en la suscripción** (`FLATRATE`/`ADS`):

- **Netflix:** `nfx` y `nfa` (plan Estándar con anuncios).
- **Prime Video:** `prv` y `pva` (con anuncios). No cuentan `amz` (Amazon Video,
  la tienda de alquiler y compra) ni los *Amazon Channels* (HBO Max, Apple TV,
  SkyShowtime vendidos a través de Amazon), que son suscripciones aparte.
- Para añadir otro servicio, basta una entrada más en `PROVIDERS` de
  `backend/justwatch_check.py` y su etiqueta en `PROVIDERS` de `frontend/app.js`.
- Si Letterboxd da el ID de TMDB y JustWatch tiene esa ficha, se usa solo esa:
  aunque no esté en estos servicios, la respuesta es «no está» (así no se
  confunde con otra película de título parecido). Sin ID se usa título + año.

## Sesiones de cine (pestaña «En cines hoy»)

Muestra las sesiones **de hoy** de los cines de Bilbao y alrededores
(Golem Alhóndiga, Multicines 7, Cinesa Max Ocio, Yelmo Megapark, Yelmo Artea
y Odeon Multicines Ballonti) y las cruza con tu lista de Letterboxd y con
Netflix. Cada hora enlaza a la compra de entradas en la web del cine.

- Las sesiones se leen de la ficha pública de cada cine en Sensacine
  (`/cines/cine/<id>/`), **una vez al día a las 06:00 (Madrid)** y al arrancar
  si los datos no son de hoy. Una petición por cine, con pausa y un
  User-Agent identificable. Se guardan en `data/cines.json` (volumen de Docker).
- Solo se piden las rutas que el `robots.txt` de Sensacine permite. El sitio
  carga los demás días desde rutas que ese archivo prohíbe (`/_/`, `/ws/`), y
  no se usan, así que **solo hay sesiones del día actual**. Para ver días
  futuros habría que leer las webs oficiales de cada cine.
- Sensacine no da el ID de TMDB: se busca el título en JustWatch (que sí lo
  devuelve) y se guarda en caché en `data/tmdb_map.json`. Alguna película
  recién anunciada puede quedar sin emparejar.
- Para añadir o quitar cines, edita la lista `CINES` de `backend/cines.py` (el
  id es el de la URL de Sensacine).
- API: `GET /cines` y `POST /cines/refresh` (máximo una vez cada 30 min).

## Movimiento

`frontend/motion.js` añade el pulido visual como mejora progresiva (la app funciona igual sin él):
título que se enfoca palabra a palabra, pósters y filas de cine que entran escalonados al hacer scroll,
foco de luz que sigue al cursor sobre los pósters, transición entre pestañas y scroll suave (Lenis).
Usa GSAP, ScrollTrigger, SplitText y Lenis, copiados en `frontend/vendor/` (sin CDN; licencias en
`vendor/README.md`). Todo se desactiva si el sistema pide reducir el movimiento.

## Uso detrás de un proxy (dashboard)

La app funciona bajo cualquier ruta (p. ej. `/p/8000/` del dashboard): las rutas
son relativas y la dirección de la API se deduce de la página. Como ese proxy
solo reenvía `GET`, `GET /scan` y `GET /cines/refresh` hacen lo mismo que sus
versiones `POST` (que se mantienen). `/scan` valida el usuario, reutiliza un
escaneo idéntico ya en marcha y admite como mucho 3 a la vez.

## Limitaciones que debes conocer (importante)

- **Letterboxd no tiene API pública de acceso libre.** Esto scrapea HTML.
  La primera versión de este scraper asumía enlaces `<a href="/film/slug/">`
  en el grid de pósters, pero Letterboxd los renderiza como componentes React
  (`data-target-link` en un `div.react-component`) sin `href` — por eso daba
  0 resultados. Los selectores actuales (`.react-component[data-target-link]`
  para el listado, `.paginate-nextprev .next` para paginar, `.primaryname` y
  `span.releasedate a` para título/año) están sacados del código fuente de
  [lettarrboxd](https://github.com/ryanpag3/lettarrboxd), un proyecto activo
  que sigue funcionando hoy contra letterboxd.com, no de una suposición mía.
  Probado en vivo contra letterboxd.com con una watchlist de 180 películas.
- Si Letterboxd empieza a devolver una página de verificación (Cloudflare)
  en vez del contenido normal, la petición con `httpx` sin más no la va a
  superar — hay forks de `lettarrboxd` que añaden FlareSolverr para ese caso
  concreto. Avísame si ves eso (contenido muy corto, sin `.primaryname`) y lo
  metemos.
- **JustWatch tampoco tiene API pública oficial.** La librería que uso
  (`simple-justwatch-python-api`) accede a su GraphQL interno mediante
  ingeniería inversa; puede dejar de funcionar si JustWatch cambia su
  esquema. Es de uso no comercial, como el propio proyecto indica.
- **El emparejado usa el ID de TMDB** que Letterboxd expone en cada ficha y
  que JustWatch devuelve en cada resultado, así que los títulos traducidos
  ("Cocaine Bear" / "Oso vicioso") no fallan. Si una ficha no trae ID, se
  usa título + año (±1) como respaldo.
- Solo cuenta como "disponible" lo que está incluido en la suscripción
  (`FLATRATE`/`ADS`); si una película solo se puede alquilar o comprar en
  Netflix, no se marca como disponible.
- El escaneo hace una request a Letterboxd y otra a JustWatch **por cada
  película**, con una pequeña pausa entre ellas para no ser agresivo. Para
  una watchlist grande (cientos de títulos) puede tardar varios minutos.

## Estructura

```
backend/
  main.py             # endpoints FastAPI (/scan, /status/{job_id}, /cines)
  cines.py             # sesiones de cine (Sensacine) y emparejado con TMDB
  letterboxd.py        # scraping de Letterboxd
  justwatch_check.py    # consulta a JustWatch
  requirements.txt
  Dockerfile
frontend/
  index.html, style.css, app.js
  fonts/              # Bricolage Grotesque (SIL OFL), autoalojada
docker-compose.yml
```
