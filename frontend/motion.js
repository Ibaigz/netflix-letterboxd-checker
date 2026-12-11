/* Capa de movimiento (mejora progresiva).
   La app funciona igual sin este archivo: aquí solo se añade pulido.
   Todo se desactiva si el sistema pide «reducir movimiento». */
(() => {
  "use strict";

  /* Preferencia del usuario: "on" fuerza las animaciones aunque el sistema pida
     reducir movimiento, "off" las apaga. Sin valor, se sigue al sistema. */
  const KEY = "lbx.motion";
  let pref = null;
  try { pref = localStorage.getItem(KEY); } catch (_) { /* sin almacenamiento */ }
  const systemReduces = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const note = document.getElementById("motion-note");
  function say(text, label, next) {
    if (!note) return;
    note.textContent = text + " ";
    const b = document.createElement("button");
    b.type = "button"; b.textContent = label;
    b.onclick = () => {
      try { next ? localStorage.setItem(KEY, next) : localStorage.removeItem(KEY); } catch (_) {}
      location.reload();
    };
    note.append(b);
    note.hidden = false;
  }

  if (!window.gsap || !window.ScrollTrigger) {
    say("Las animaciones no se pudieron cargar.", "Reintentar", pref);
    return;
  }
  gsap.registerPlugin(ScrollTrigger, window.SplitText);

  const enabled = pref === "on" || (pref !== "off" && !systemReduces);
  if (pref === "off") say("Animaciones desactivadas.", "Activar", "on");
  else if (pref === "on" && systemReduces) say("Animaciones activadas (tu sistema pide reducir el movimiento).", "Desactivar", "off");
  else if (systemReduces) say("Tu sistema pide reducir el movimiento, así que no hay animaciones.", "Activarlas igualmente", "on");
  else say("Animaciones activadas.", "Desactivar", "off");

  const mm = gsap.matchMedia();
  mm.add(enabled ? "all" : "not all", () => {
    document.documentElement.classList.add("has-motion");

    /* ---- Scroll suave (Lenis) sincronizado con ScrollTrigger ---- */
    let lenis = null;
    if (window.Lenis) {
      lenis = new Lenis({ anchors: true });
      lenis.on("scroll", ScrollTrigger.update);
      gsap.ticker.add((t) => lenis.raf(t * 1000));
      gsap.ticker.lagSmoothing(0);
    }

    /* ---- Título: las palabras se enfocan una a una (estilo BlurText) ---- */
    const title = document.querySelector(".hero-title");
    if (title && window.SplitText) {
      SplitText.create(title, {
        type: "words", aria: "auto",
        onSplit: (self) => gsap.from(self.words, {
          opacity: 0, y: 14, filter: "blur(10px)",
          duration: 0.7, ease: "power3.out", stagger: 0.07,
          clearProps: "filter,transform,opacity",
        }),
      });
    }
    gsap.from(".hero-copy, .ticket", {
      opacity: 0, y: 16, duration: 0.6, ease: "power2.out",
      stagger: 0.12, delay: 0.35, clearProps: "transform,opacity",
    });

    /* ---- Entrada escalonada de pósters y filas de cine ---- */
    const SEL = ".poster, .film-row";
    function reveal() {
      // Solo los visibles y aún sin preparar; los de una pestaña oculta esperan a su turno.
      const nodes = [...document.querySelectorAll(SEL)]
        .filter((n) => !n.dataset.m && n.offsetParent !== null);
      if (!nodes.length) return;
      nodes.forEach((n) => { n.dataset.m = "1"; });
      gsap.set(nodes, { opacity: 0, y: 26 });
      ScrollTrigger.batch(nodes, {
        start: "top 94%", once: true, interval: 0.08, batchMax: 8,
        onEnter: (batch) => gsap.to(batch, {
          opacity: 1, y: 0, duration: 0.6, ease: "power3.out",
          stagger: 0.06, overwrite: true, clearProps: "transform,opacity",
        }),
      });
      // Red de seguridad: nada visible puede quedarse a 0 de opacidad.
      setTimeout(() => nodes.forEach((n) => {
        if (n.style.opacity === "0" && n.getBoundingClientRect().top < innerHeight)
          gsap.to(n, { opacity: 1, y: 0, duration: 0.4, clearProps: "transform,opacity" });
      }), 3000);
    }

    let pending = 0;
    const schedule = () => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => { reveal(); ScrollTrigger.refresh(); });
    };
    const mo = new MutationObserver(schedule);
    for (const id of ["posters", "shows"]) {
      const host = document.getElementById(id);
      if (host) mo.observe(host, { childList: true });
    }

    /* ---- Cambio de pestaña: el panel entra suavemente ---- */
    document.getElementById("tabs")?.addEventListener("click", () => {
      requestAnimationFrame(() => {
        const board = document.querySelector(".board:not([hidden])");
        if (board) gsap.fromTo(board, { opacity: 0, y: 12 },
          { opacity: 1, y: 0, duration: 0.4, ease: "power2.out", clearProps: "transform,opacity" });
        schedule();
      });
    });

    schedule();

    return () => {            // si el usuario activa «reducir movimiento» en caliente
      mo.disconnect();
      lenis?.destroy();
      document.documentElement.classList.remove("has-motion");
    };
  });

  /* ---- Foco de luz que sigue al cursor sobre los pósters (estilo SpotlightCard) ---- */
  if (matchMedia("(hover: hover) and (pointer: fine)").matches) {
    document.addEventListener("pointermove", (e) => {
      const art = e.target.closest?.(".poster-art");
      if (!art) return;
      const r = art.getBoundingClientRect();
      art.style.setProperty("--mx", `${e.clientX - r.left}px`);
      art.style.setProperty("--my", `${e.clientY - r.top}px`);
    }, { passive: true });
  }
})();
