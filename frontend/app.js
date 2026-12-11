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
    el.board.hidden = !(state.scanning || found > 0 || state.done > 0);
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
    el.btn.textContent = "Buscar en Netflix";
  }

  function persist() {
    if (!state.scanned) return;
    store.set(
      lastKey(state.scanned.user, state.scanned.list),
      JSON.stringify({ at: Date.now(), total: state.total, results: state.results })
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
    state.nodes.clear();
    el.posters.replaceChildren();
    state.total = 0;
    state.done = 0;
    state.scanned = { user, list };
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

  loadLast();
})();
