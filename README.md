# Letterboxd → Netflix España

Comprueba qué películas de tu watchlist (o de tus vistas) en Letterboxd están
disponibles ahora mismo en Netflix España.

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
  main.py             # endpoints FastAPI (/scan, /status/{job_id})
  letterboxd.py        # scraping de Letterboxd
  justwatch_check.py    # consulta a JustWatch
  requirements.txt
  Dockerfile
frontend/
  index.html, style.css, app.js
  fonts/              # Bricolage Grotesque (SIL OFL), autoalojada
docker-compose.yml
```
