(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const el = {
    form: $("scan-form"),
    user: $("username"),
    api: $("api-url"),
    btn: $("scan-btn"),
    formError: $("form-error"),
    reel: $("reel"),
    reelNow: $("reel-now"),
    reelCount: $("reel-count"),
    strip: $("strip"),
    fill: $("strip-fill"),
    notice: $("notice"),
    board: $("resultados"),
    meta: $("board-meta"),
    filter: $("filter"),
    sort: $("sort"),
    copy: $("copy-btn"),
    posters: $("posters"),
    empty: $("empty"),
    problems: $("problems"),
    problemsSummary: $("problems-summary"),
    problemsList: $("problems-list"),
    tabNetflix: $("tab-netflix"),
    tabCines: $("tab-cines"),
    cinesBoard: $("cines-board"),
    cinesMeta: $("cines-meta"),
    cinesHint: $("cines-hint"),
    chips: $("cine-chips"),
    shows: $("shows"),
    cinesEmpty: $("cines-empty"),
    onlyMine: $("only-mine"),
    mineLabel: $("mine-label"),
    version: $("version"),
    cinesRefresh: $("cines-refresh"),
  };

  const KEY_USER = "lbx.user";
  const KEY_LIST = "lbx.list";
  const KEY_API = "lbx.api";
  const lastKey = (user, list) => `lbx.last.${user.toLowerCase()}.${list}`;

  const state = {
    results: [],          // películas encontradas, en el orden de la lista
    nodes: new Map(),     // url de Letterboxd -> <li>, para no recrear pósters
    total: 0,
    done: 0,
    scanning: false,
    timer: null,
    scanned: null,        // { user, list } del escaneo en pantalla
    films: [],            // todas las películas de la lista escaneada (con tmdb_id)
    tab: "cines",
    cines: null,          // respuesta de /cines
    cineOff: new Set(),   // cines desactivados en los filtros
  };

  /* ---------- utilidades ---------- */

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } },
  };

  function defaultApi() {
    return location.protocol.startsWith("http") ? location.origin : "http://localhost:8000";
  }

  function cleanUser(raw) {
    // Acepta "ibaii", "@ibaii" o una URL pegada de Letterboxd.
    let v = raw.trim().replace(/^@/, "");
    const m = v.match(/letterboxd\.com\/([^/?#\s]+)/i);
    if (m) v = m[1];
    return v.replace(/\/+$/, "");
  }

  function showFormError(msg) {
    el.formError.textContent = msg;
    el.formError.hidden = !msg;
  }

  function showNotice(msg) {
    el.notice.textContent = msg || "";
    el.notice.hidden = !msg;
  }

  function plural(n, one, many) { return `${n} ${n === 1 ? one : many}`; }

  function ago(ts) {
    const s = Math.max(0, (Date.now() - ts) / 1000);
    if (s < 90) return "hace un momento";
    const m = s / 60;
    if (m < 90) return `hace ${Math.round(m)} min`;
    const h = m / 60;
    if (h < 36) return `hace ${Math.round(h)} h`;
    return `hace ${Math.round(h / 24)} días`;
  }

  function posterSrc(url) {
    // JustWatch sirve el mismo póster en varios tamaños; 332 px sobra para la rejilla.
    return url ? url.replace("{profile}", "s332").replace("/s718/", "/s332/") : "";
  }

  /* ---------- cartelera ---------- */

  function buildCard(film) {
    const li = document.createElement("li");
    li.className = "poster is-new";

    const art = document.createElement("a");
    art.className = "poster-art";
    art.href = film.netflix_url || film.letterboxd_url;
    art.target = "_blank";
    art.rel = "noopener noreferrer";
    art.setAttribute("aria-label", `${film.title}: ver en Netflix`);
    art.tabIndex = -1; // el enlace de texto de abajo es el que recibe el foco

    const src = posterSrc(film.poster);
    const fallback = () => {
      art.replaceChildren();
      const f = document.createElement("span");
      f.className = "poster-fallback";
      f.textContent = film.title;
      art.append(f);
    };
    if (src) {
      const img = document.createElement("img");
      img.src = src;
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      img.addEventListener("error", fallback, { once: true });
      art.append(img);
    } else {
      fallback();
    }

    const title = document.createElement("p");
    title.className = "poster-title";
    title.textContent = film.title;
    if (film.year) {
      const y = document.createElement("span");
      y.className = "poster-year";
      y.textContent = film.year;
      title.append(y);
    }

    const links = document.createElement("div");
    links.className = "poster-links";
    if (film.netflix_url) {
      const n = document.createElement("a");
      n.href = film.netflix_url;
      n.target = "_blank";
      n.rel = "noopener noreferrer";
      n.textContent = "Ver en Netflix";
      links.append(n);
    }
    const l = document.createElement("a");
    l.href = film.letterboxd_url;
    l.target = "_blank";
    l.rel = "noopener noreferrer";
    l.textContent = "Letterboxd";
    links.append(l);

    li.append(art, title, links);
    return li;
  }

  function sortedFiltered() {
    const q = el.filter.value.trim().toLowerCase();
    let list = state.results.filter((f) => !q || f.title.toLowerCase().includes(q));
    switch (el.sort.value) {
      case "title":
        list = [...list].sort((a, b) => a.title.localeCompare(b.title, "es", { sensitivity: "base" }));
        break;
      case "year-desc":
        list = [...list].sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
        break;
      case "year-asc":
        list = [...list].sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999));
        break;
    }
    return list;
  }

  function render() {
    const list = sortedFiltered();
    const wanted = new Set(list.map((f) => f.letterboxd_url));

    // Reutiliza los nodos ya creados: así los pósters no se recargan ni parpadean.
    const frag = document.createDocumentFragment();
    for (const film of list) {
      let node = state.nodes.get(film.letterboxd_url);
      if (!node) {
        node = buildCard(film);
        state.nodes.set(film.letterboxd_url, node);
      }
      frag.append(node);
    }
    el.posters.replaceChildren(frag);
    for (const [url, node] of state.nodes) {
      if (!wanted.has(url) && !state.results.some((f) => f.letterboxd_url === url)) {
        state.nodes.delete(url);
        node.remove();
      }
    }

    const found = state.results.length;
    el.board.hidden = state.tab !== "netflix" || !(state.scanning || found > 0 || state.done > 0);
    el.copy.disabled = found === 0;

    const parts = [];
    parts.push(`${plural(found, "película", "películas")} de ${state.total || state.done || 0}`);
    if (el.filter.value.trim() && list.length !== found) parts.push(`${list.length} con el filtro`);
    el.meta.textContent = parts.join(", ");

    if (list.length === 0) {
      el.empty.hidden = false;
      if (found > 0) {
        el.empty.textContent = "Ninguna película coincide con ese filtro.";
      } else if (state.scanning) {
        el.empty.textContent = "Todavía no ha salido ninguna. Las que estén en Netflix irán apareciendo aquí.";
      } else {
        el.empty.textContent = "Ninguna película de esta lista está ahora en Netflix España. Prueba otra lista o vuelve a mirar en unos días.";
      }
    } else {
      el.empty.hidden = true;
    }
  }

  /* ---------- progreso ---------- */

  function setProgress(done, total, current, finished) {
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    el.fill.style.width = pct + "%";
    el.strip.setAttribute("aria-valuenow", String(pct));
    el.reel.classList.toggle("is-done", !!finished);
    el.reelNow.textContent = finished ? "Sesión terminada." : current || "Preparando la sala…";
    el.reelCount.textContent = finished
      ? `Hemos revisado ${plural(done, "película", "películas")}.`
      : total > 0
        ? `${done} de ${total} revisadas (${pct} %)`
        : "Leyendo tu lista de Letterboxd…";
  }

  function renderProblems(errors) {
    if (!errors || errors.length === 0) {
      el.problems.hidden = true;
      return;
    }
    el.problems.hidden = false;
    el.problemsSummary.textContent =
      `${plural(errors.length, "película no se pudo", "películas no se pudieron")} comprobar`;
    el.problemsList.replaceChildren(
      ...errors.slice(0, 50).map((e) => {
        const li = document.createElement("li");
        li.textContent = `${e.title}: ${e.error}`;
        return li;
      })
    );
  }

  /* ---------- escaneo ---------- */

  function stopTimer() {
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
  }

  function finish() {
    stopTimer();
    state.scanning = false;
    el.btn.disabled = false;
    el.btn.textContent = "Buscar mi lista";
  }

  function persist() {
    if (!state.scanned) return;
    store.set(
      lastKey(state.scanned.user, state.scanned.list),
      JSON.stringify({ at: Date.now(), total: state.total, results: state.results, films: state.films })
    );
  }

  async function poll(api, jobId) {
    try {
      const res = await fetch(`${api}/status/${jobId}`);
      if (res.status === 404) {
        throw new Error("El servidor se reinició durante el escaneo. Vuelve a lanzarlo.");
      }
      if (!res.ok) throw new Error(`El servidor respondió ${res.status}.`);
      const job = await res.json();

      state.total = job.total;
      state.done = job.done;
      state.results = job.results;
      state.films = job.films || [];
      const finished = job.status === "done";
      setProgress(job.done, job.total, job.current, finished);
      renderProblems(job.errors);
      render();

      if (job.status === "error") {
        finish();
        showFormError(job.error || "El escaneo falló por un motivo desconocido.");
        el.reel.hidden = true;
      } else if (finished) {
        finish();
        persist();
        showNotice(
          job.results.length
            ? ""
            : "Terminado: ninguna película de la lista está ahora en Netflix España."
        );
      }
    } catch (e) {
      finish();
      const net = e instanceof TypeError;
      showFormError(
        net
          ? `No se pudo conectar con el backend en ${api}. Comprueba que está arrancado o cambia la dirección en Ajustes.`
          : e.message
      );
    }
  }

  async function startScan(event) {
    event.preventDefault();
    if (state.scanning) return;

    showFormError("");
    showNotice("");
    const user = cleanUser(el.user.value);
    const list = el.form.elements.list_type.value;
    const api = (el.api.value.trim() || defaultApi()).replace(/\/+$/, "");

    if (!user) {
      showFormError("Escribe tu usuario de Letterboxd.");
      el.user.focus();
      return;
    }
    if (!/^[A-Za-z0-9_\-]+$/.test(user)) {
      showFormError("Ese usuario no es válido: solo letras, números, guiones y guiones bajos.");
      el.user.focus();
      return;
    }
    el.user.value = user;
    store.set(KEY_USER, user);
    store.set(KEY_LIST, list);
    store.set(KEY_API, api);

    // Pantalla limpia para el nuevo escaneo.
    state.results = [];
    state.films = [];
    state.nodes.clear();
    el.posters.replaceChildren();
    state.total = 0;
    state.done = 0;
    state.scanned = { user, list };
    setTab("netflix");
    state.scanning = true;
    renderProblems([]);
    el.btn.disabled = true;
    el.btn.textContent = "Buscando…";
    el.reel.hidden = false;
    setProgress(0, 0, "", false);
    render();
    el.reel.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });

    try {
      const res = await fetch(`${api}/scan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: user, list_type: list }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail || `El servidor respondió ${res.status}.`);
      }
      const { job_id } = await res.json();
      state.timer = setInterval(() => poll(api, job_id), 1200);
      poll(api, job_id);
    } catch (e) {
      finish();
      el.reel.hidden = true;
      showFormError(
        e instanceof TypeError
          ? `No se pudo conectar con el backend en ${api}. Comprueba que está arrancado o cambia la dirección en Ajustes.`
          : e.message
      );
    }
  }

  /* ---------- último escaneo guardado ---------- */

  function loadLast() {
    const user = cleanUser(el.user.value);
    if (!user || state.scanning) return;
    const list = el.form.elements.list_type.value;
    const raw = store.get(lastKey(user, list));
    if (!raw) return;
    try {
      const saved = JSON.parse(raw);
      state.results = saved.results || [];
      state.films = saved.films || [];
      state.total = saved.total || 0;
      state.done = saved.total || 0;
      state.scanned = { user, list };
      el.reel.hidden = true;
      render();
      showNotice(`Resultado guardado de ${ago(saved.at)}. Vuelve a buscar para actualizarlo.`);
    } catch { /* guardado corrupto: se ignora */ }
  }

  /* ---------- copiar lista ---------- */

  async function copyList() {
    const text = sortedFiltered()
      .map((f) => (f.year ? `${f.title} (${f.year})` : f.title))
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      el.copy.textContent = "Copiada";
    } catch {
      // Sin clipboard (HTTP en la LAN): selección manual como alternativa.
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand && document.execCommand("copy");
      ta.remove();
      el.copy.textContent = ok ? "Copiada" : "No se pudo copiar";
    }
    setTimeout(() => { el.copy.textContent = "Copiar lista"; }, 1800);
  }


  /* ---------- pestañas ---------- */

  function setTab(tab, focus) {
    state.tab = tab;
    const net = tab === "netflix";
    el.tabNetflix.setAttribute("aria-selected", String(net));
    el.tabNetflix.tabIndex = net ? 0 : -1;
    el.tabCines.setAttribute("aria-selected", String(!net));
    el.tabCines.tabIndex = net ? -1 : 0;
    el.cinesBoard.hidden = net;
    render();
    if (!net) renderCines();
    if (focus) (net ? el.tabNetflix : el.tabCines).focus();
  }

  /* ---------- sesiones de cine ---------- */

  const hhmm = new Intl.DateTimeFormat("es-ES", {
    hour: "2-digit", minute: "2-digit", timeZone: "Europe/Madrid",
  });
  const fechaLarga = new Intl.DateTimeFormat("es-ES", {
    weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Madrid",
  });

  function mineIds() {
    return new Set(state.films.map((f) => f.tmdb_id).filter(Boolean));
  }
  function netflixIds() {
    return new Set(state.results.map((f) => f.tmdb_id).filter(Boolean));
  }

  async function loadCines(retries = 8) {
    const api = (el.api.value.trim() || defaultApi()).replace(/\/+$/, "");
    try {
      const res = await fetch(`${api}/cines`);
      if (res.status === 503 && retries > 0) {
        el.cinesMeta.textContent = "Preparando las sesiones de hoy…";
        setTimeout(() => loadCines(retries - 1), 5000);
        return;
      }
      if (!res.ok) throw new Error(`El servidor respondió ${res.status}.`);
      state.cines = await res.json();
      renderCines();
    } catch (e) {
      state.cines = null;
      el.cinesMeta.textContent = "";
      el.cinesEmpty.hidden = false;
      el.cinesEmpty.textContent =
        e instanceof TypeError
          ? "No se pudo conectar con el backend para leer las sesiones."
          : e.message;
    }
  }

  function buildChips() {
    const cs = state.cines ? state.cines.cines : [];
    el.chips.replaceChildren(
      ...cs.map((c) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "chip";
        b.dataset.id = c.id;
        b.setAttribute("aria-pressed", String(!state.cineOff.has(c.id)));
        b.textContent = c.name;
        b.title = c.city;
        return b;
      })
    );
  }

  function buildShow(p, cinesById, opts) {
    const li = document.createElement("li");
    li.className = "show";

    const art = document.createElement("div");
    art.className = "show-art";
    if (p.poster) {
      const img = document.createElement("img");
      img.src = p.poster;
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      img.addEventListener("error", () => {
        art.replaceChildren(Object.assign(document.createElement("span"), { textContent: p.title }));
      }, { once: true });
      art.append(img);
    } else {
      art.append(Object.assign(document.createElement("span"), { textContent: p.title }));
    }

    const body = document.createElement("div");
    body.className = "show-body";

    const h = document.createElement("h3");
    h.className = "show-title";
    h.textContent = p.title;
    body.append(h);

    const tags = document.createElement("div");
    tags.className = "tags";
    if (opts.mine) {
      const t = document.createElement("span");
      t.className = "tag tag-mine";
      t.textContent = state.scanned && state.scanned.list === "watched" ? "Ya la has visto" : "En tu watchlist";
      tags.append(t);
    }
    if (opts.netflix) {
      const t = document.createElement("span");
      t.className = "tag tag-netflix";
      t.textContent = "También en Netflix";
      tags.append(t);
    }
    if (tags.children.length) body.append(tags);

    const byCine = new Map();
    for (const s of p.sesiones) {
      if (!byCine.has(s.cine_id)) byCine.set(s.cine_id, []);
      byCine.get(s.cine_id).push(s);
    }
    const list = document.createElement("ul");
    list.className = "show-cines";
    for (const [cid, sess] of byCine) {
      const row = document.createElement("li");
      const name = document.createElement("span");
      name.className = "cine-name";
      name.textContent = (cinesById.get(cid) || { name: cid }).name;
      const times = document.createElement("span");
      times.className = "times";
      for (const s of sess) {
        const hora = hhmm.format(new Date(s.time));
        const node = document.createElement(s.url ? "a" : "span");
        node.className = "time" + (s.version === "vo" ? " vo" : "");
        if (s.url) {
          node.href = s.url;
          node.target = "_blank";
          node.rel = "noopener noreferrer";
        }
        const aria = `${hora}${s.version === "vo" ? ", versión original" : ", doblada"}` +
          `${s.url ? ", comprar entrada" : ""}`;
        node.setAttribute("aria-label", `${name.textContent}: ${aria}`);
        node.textContent = hora;
        if (s.version === "vo") {
          const v = document.createElement("small");
          v.textContent = "V.O.";
          node.append(v);
        }
        times.append(node);
      }
      row.append(name, times);
      list.append(row);
    }
    body.append(list);

    li.append(art, body);
    return li;
  }

  function renderCines() {
    if (state.tab !== "cines") return;
    const data = state.cines;
    const hasList = state.films.some((f) => f.tmdb_id);
    el.onlyMine.disabled = !hasList;
    el.mineLabel.classList.toggle("is-off", !hasList);
    el.mineLabel.title = hasList ? "" : "Busca tu lista en la pestaña En Netflix para activarlo";
    if (!hasList) el.onlyMine.checked = false;

    if (!data) { el.shows.replaceChildren(); return; }
    if (!el.chips.children.length) buildChips();
    el.chips.querySelectorAll(".chip").forEach((c) =>
      c.setAttribute("aria-pressed", String(!state.cineOff.has(c.dataset.id))));

    const cinesById = new Map(data.cines.map((c) => [c.id, c]));
    const mine = mineIds();
    const nf = netflixIds();
    const ver = el.version.value;
    const now = Date.now();

    const items = [];
    for (const p of data.peliculas) {
      const sesiones = p.sesiones.filter((s) =>
        !state.cineOff.has(s.cine_id) &&
        new Date(s.time).getTime() >= now &&
        (ver === "all" || s.version === ver));
      if (!sesiones.length) continue;
      const isMine = !!p.tmdb_id && mine.has(p.tmdb_id);
      if (el.onlyMine.checked && !isMine) continue;
      items.push({ p: { ...p, sesiones }, mine: isMine, netflix: !!p.tmdb_id && nf.has(p.tmdb_id) });
    }
    items.sort((a, b) => (b.mine - a.mine) || a.p.title.localeCompare(b.p.title, "es", { sensitivity: "base" }));

    el.shows.replaceChildren(...items.map((i) => buildShow(i.p, cinesById, i)));

    const dia = data.fecha ? fechaLarga.format(new Date(data.fecha + "T12:00:00")) : "hoy";
    const hora = data.updated_at ? hhmm.format(new Date(data.updated_at)) : "";
    const nMine = items.filter((i) => i.mine).length;
    el.cinesMeta.textContent =
      `${dia}. ${plural(items.length, "película", "películas")} con sesiones por venir` +
      (hasList ? `, ${nMine} de tu lista` : "") +
      (hora ? `. Actualizado a las ${hora}.` : ".");

    const hint = [];
    if (data.desactualizado) hint.push("Estas sesiones no son de hoy: se están actualizando.");
    if (data.errores && data.errores.length)
      hint.push(`No se pudo leer: ${data.errores.map((e) => e.cine).join(", ")}.`);
    hint.push("Las horas sin etiqueta son en versión doblada. Pulsa una hora para comprar la entrada en la web del cine.");
    el.cinesHint.textContent = hint.join(" ");
    el.cinesHint.hidden = false;

    if (items.length === 0) {
      el.cinesEmpty.hidden = false;
      el.cinesEmpty.textContent = el.onlyMine.checked
        ? "Ninguna película de tu lista tiene ya sesiones hoy en estos cines. Desmarca «Solo mi lista» para ver toda la cartelera."
        : "No quedan sesiones hoy con estos filtros.";
    } else {
      el.cinesEmpty.hidden = true;
    }
  }

  async function refreshCines() {
    const api = (el.api.value.trim() || defaultApi()).replace(/\/+$/, "");
    el.cinesRefresh.disabled = true;
    el.cinesRefresh.textContent = "Actualizando…";
    try {
      const res = await fetch(`${api}/cines/refresh`, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.detail || `El servidor respondió ${res.status}.`);
      // El refresco tarda ~1 min: se consulta hasta que cambie la hora de actualización.
      const antes = state.cines && state.cines.updated_at;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        const r2 = await fetch(`${api}/cines`);
        if (r2.ok) {
          const d = await r2.json();
          if (d.updated_at !== antes && !d.refrescando) { state.cines = d; break; }
        }
      }
      buildChips();
      renderCines();
    } catch (e) {
      el.cinesHint.hidden = false;
      el.cinesHint.textContent = e.message;
    } finally {
      el.cinesRefresh.disabled = false;
      el.cinesRefresh.textContent = "Actualizar";
    }
  }

  /* ---------- arranque ---------- */

  el.api.value = store.get(KEY_API) || defaultApi();
  el.user.value = store.get(KEY_USER) || "";
  const savedList = store.get(KEY_LIST);
  if (savedList) {
    const r = el.form.querySelector(`input[name="list_type"][value="${savedList}"]`);
    if (r) r.checked = true;
  }

  el.form.addEventListener("submit", startScan);
  el.filter.addEventListener("input", render);
  el.sort.addEventListener("change", render);
  el.copy.addEventListener("click", copyList);
  el.form.querySelectorAll('input[name="list_type"]').forEach((r) =>
    r.addEventListener("change", () => {
      if (!state.scanning) {
        state.results = []; state.nodes.clear(); state.done = 0; state.total = 0;
        el.posters.replaceChildren();
        el.board.hidden = true;
        showNotice("");
        loadLast();
      }
    })
  );

  el.tabNetflix.addEventListener("click", () => setTab("netflix"));
  el.tabCines.addEventListener("click", () => setTab("cines"));
  [el.tabNetflix, el.tabCines].forEach((t) =>
    t.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        setTab(state.tab === "netflix" ? "cines" : "netflix", true);
      }
    })
  );
  el.chips.addEventListener("click", (e) => {
    const b = e.target.closest(".chip");
    if (!b) return;
    const id = b.dataset.id;
    if (state.cineOff.has(id)) state.cineOff.delete(id); else state.cineOff.add(id);
    renderCines();
  });
  el.onlyMine.addEventListener("change", renderCines);
  el.version.addEventListener("change", renderCines);
  el.cinesRefresh.addEventListener("click", refreshCines);

  loadLast();
  // Con resultado guardado se abre en Netflix; si no, en las sesiones de hoy.
  setTab(state.results.length || state.films.length ? "netflix" : "cines");
  loadCines();
})();
