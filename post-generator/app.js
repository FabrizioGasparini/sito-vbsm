// Generatore dei post risultati (area admin → /admin/post)
// Interfaccia in JavaScript "vanilla": viene montata dentro il contenitore della pagina React
// e smontata quando si cambia pagina (tutti i listener globali vengono rimossi).
import { render, clampPhoto, coverScale, fonts, LAYOUT, W } from "./render.js";
import { OLD_CAMPIONATI } from "./campionati-vecchi.js";

/**
 * @param {HTMLElement} root contenitore con il markup di ./markup.js
 * @returns {() => void} funzione di pulizia
 */
export function mount(root) {
  const listeners = [];
  const on = (target, event, handler, options) => {
    target.addEventListener(event, handler, options);
    listeners.push([target, event, handler, options]);
  };
  const $ = (s, el = root) => el.querySelector(s);
  const $$ = (s, el = root) => [...el.querySelectorAll(s)];



  const canvas = $("#canvas");
  const ctx = canvas.getContext("2d");

  const VBSM_LOGO = "/api/post/assets/loghi/vbsm.png";
  const RECENT_DAYS = 21;
  const UPCOMING_DAYS = 14;
  /** Data di oggi nel fuso locale, nel formato delle partite ("2026-12-06") */
  const localDateKey = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const ICON = {
    home: '<svg viewBox="0 0 24 24"><path d="M3 11l9-7 9 7M5 10v10h14V10"/></svg>',
    away: '<svg viewBox="0 0 24 24"><path d="M3 12h13M12 7l5 5-5 5M20 4v16"/></svg>',
    shield: '<svg viewBox="0 0 24 24"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
    link: '<svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
  };

  let config = null;
  let matches = [];
  let matchesLoading = true;
  const assets = {};
  const imageCache = new Map();

  /**
   * Stato del post. I parziali sono salvati come [punti VBSM, punti avversari]:
   * a sinistra va chi gioca in casa, quindi "casa/trasferta" decide solo l'ordine.
   */
  const post = {
    squadraIdx: -1,
    lato: "casa",
    categoria: "",
    genere: "femminile",
    /** Colore della squadra, se ne ha uno suo (Serie C e D); vuoto = colore del genere */
    colore: "",
    vbsmLines: ["VBSM"],
    sponsorId: "",
    sponsorScale: 1,
    matchId: null,
    manual: false,
    date: null,
    opp: { name: "", lines: [], entry: null, logoSrc: null, logo: null, scale: 1, apiLogo: null },
    sets: [],
    photo: null,
  };
  let vbsmLogo = null;

  // ---------------------------------------------------------------------------
  // Utilità
  // ---------------------------------------------------------------------------

  function toast(msg, err = false, ms = 3500) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.toggle("err", err);
    t.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove("show"), ms);
  }

  function loadImage(src) {
    if (!src) return Promise.resolve(null);
    if (imageCache.has(src)) return imageCache.get(src);
    const p = new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => {
        imageCache.delete(src);
        resolve(null);
      };
      img.src = src;
    });
    imageCache.set(src, p);
    return p;
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  async function api(path, options = {}) {
    const res = await fetch(path, options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Errore ${res.status}`);
    return data;
  }

  const postJson = (path, body) =>
    api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  const saveConfig = () =>
    api("/api/post/config", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(config) });

  const norm = (s) => (s || "").toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  /** La parola chiave compare nel testo come parola intera? ("OCL" sì in "OCL LAVANDERIA", no in "SOCLE") */
  function hasKeyword(text, kw) {
    const k = norm(kw);
    if (!k) return false;
    return new RegExp(`(^|[^A-Z0-9])${escapeRe(k)}([^A-Z0-9]|$)`).test(norm(text));
  }

  /** Chiave per confrontare i nomi dei campionati: ignora punteggiatura e "Gir." abbreviato */
  const campKey = (s) =>
    norm(s).replace(/[^A-Z0-9°]+/g, " ").replace(/\bGIR\b/g, "GIRONE").replace(/\s+/g, " ").trim();
  /** Nomi con cui è noto il campionato di una partita (nome attuale e nome breve della fonte) */
  const campKeysOf = (m) => [campKey(m.campionato), campKey(m.alias)].filter(Boolean);

  const vbsmTeamOf = (m) => (m.home_team.is_vbsm ? m.home_team : m.away_team);
  const oppTeamOf = (m) => (m.home_team.is_vbsm ? m.away_team : m.home_team);

  /**
   * A quale squadra VBSM appartiene una partita:
   * 1. abbinamento fatto a mano (campionato + nome FIPAV della squadra)
   * 2. parole chiave sul nome della squadra
   * 3. parole chiave sul nome del campionato
   */
  function squadraOf(m) {
    const title = norm(vbsmTeamOf(m).title);
    const camp = norm(m.campionato);
    const camps = campKeysOf(m);
    const manual = config.squadre.findIndex((s) =>
      (s.abbinamenti || []).some(
        (a) => (a.id ? a.id === m.campId : camps.includes(campKey(a.campionato))) && (!a.squadra || norm(a.squadra) === title)
      )
    );
    if (manual >= 0) return manual;
    const byName = config.squadre.findIndex((s) => (s.cerca || []).some((kw) => hasKeyword(title, kw)));
    if (byName >= 0) return byName;
    return config.squadre.findIndex((s) => (s.cerca || []).some((kw) => hasKeyword(camp, kw)));
  }

  /**
   * Abbinamenti salvati con la vecchia fonte dei risultati: il nome del campionato viene aggiornato a quello
   * attuale e si aggiunge l'id del girone, così da qui in poi l'abbinamento non dipende più dal nome.
   */
  async function migrateAbbinamenti() {
    if (!config?.squadre || !matches.length) return;
    let changed = 0;
    for (const s of config.squadre) {
      for (const a of s.abbinamenti || []) {
        if (a.id && matches.some((m) => m.campId === a.id)) continue;
        const key = campKey(a.campionato);
        const sq = norm(a.squadra);
        const sameTeam = (m) => !a.squadra || norm(vbsmTeamOf(m).title) === sq;
        const oldIds = (OLD_CAMPIONATI[key] || []).map((id) => `fipav:${id}`);
        const m =
          matches.find((x) => oldIds.includes(x.campId) && sameTeam(x)) ||
          matches.find((x) => campKeysOf(x).includes(key) && sameTeam(x));
        if (!m?.campId || (a.campionato === m.campionato && a.id === m.campId)) continue;
        a.campionato = m.campionato;
        a.id = m.campId;
        changed++;
      }
    }
    if (!changed) return;
    try {
      await saveConfig();
      toast(`${changed === 1 ? "1 abbinamento aggiornato" : `${changed} abbinamenti aggiornati`} ai nuovi nomi dei campionati`);
    } catch (err) {
      toast(`Abbinamenti non aggiornati: ${err.message}`, true);
    }
  }

  /** Squadra avversaria in archivio: prima nome identico, poi l'alias più lungo contenuto nel nome */
  function findAvversario(name) {
    const n = norm(name);
    if (!n) return null;
    const exact = config.avversari.find((a) => [a.nome, ...(a.alias || [])].some((x) => norm(x) === n));
    if (exact) return exact;
    let best = null;
    for (const a of config.avversari) {
      for (const al of a.alias || []) {
        const k = norm(al);
        if (k.length >= 3 && hasKeyword(n, al) && (!best || k.length > best.len)) best = { a, len: k.length };
      }
    }
    return best?.a || null;
  }

  function logoForTeam(team) {
    const entry = findAvversario(team.title);
    if (entry?.logo) return entry.logo;
    return team.logo ? `/api/post/img?url=${encodeURIComponent(team.logo)}` : null;
  }

  function deriveCategoria(campionato) {
    const t = norm(campionato);
    const genere = /FEMM/.test(t) ? "FEMMINILE" : /MASCH/.test(t) ? "MASCHILE" : /MISTO/.test(t) ? "MISTO" : "";
    if (/MISTO/.test(t) && /CSI/.test(t)) return "MISTO CSI";
    const u = t.match(/(?:UNDER|\bU)\s*-?\s*(\d{1,2})\b/);
    if (u) return `UNDER ${u[1]} ${genere}`.trim();
    return t.replace(/\s*-?\s*(GIRONE|GIR\.|FASE|POOL)\b.*$/, "").trim() || t;
  }

  /** "HERON VOLLEY" → ["HERON", "VOLLEY"]: due righe il più possibile bilanciate */
  function splitName(title) {
    const words = norm(title).split(" ").filter(Boolean);
    if (words.length <= 1) return words;
    if (words.at(-1) === "VBSM") return [words.slice(0, -1).join(" "), "VBSM"];
    let best = null;
    for (let i = 1; i < words.length; i++) {
      const a = words.slice(0, i).join(" ");
      const b = words.slice(i).join(" ");
      const score = Math.max(a.length, b.length);
      if (!best || score < best.score) best = { score, lines: [a, b] };
    }
    return best.lines;
  }

  function wins() {
    let v = 0, o = 0;
    for (const [a, b] of post.sets) {
      if (a === "" || b === "" || a == null || b == null) continue;
      if (+a > +b) v++;
      else if (+b > +a) o++;
    }
    return [v, o];
  }

  const MONTHS = ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"];
  const WEEKDAYS = ["dom", "lun", "mar", "mer", "gio", "ven", "sab"];

  // ---------------------------------------------------------------------------
  // Disegno
  // ---------------------------------------------------------------------------

  let raf = 0;
  function draw() {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(drawNow);
  }

  function drawNow() {
    if (!config) return;
    const [v, o] = wins();
    const sets = post.sets.filter(([a, b]) => a !== "" || b !== "");
    const vbsm = { score: v, lines: post.vbsmLines, logo: vbsmLogo, logoScale: 1 };
    const opp = { score: o, lines: post.opp.lines, logo: post.opp.logo, logoScale: post.opp.scale };
    const casa = post.lato === "casa";
    const sponsor = config.sponsor.find((s) => s.id === post.sponsorId);
    render(
      ctx,
      {
        accent: accentColor(),
        genere: post.genere,
        customColor: Boolean(post.colore),
        categoria: post.categoria,
        photo: post.photo,
        home: casa ? vbsm : opp,
        away: casa ? opp : vbsm,
        sets: casa ? sets : sets.map(([a, b]) => [b, a]),
        sponsor: sponsor ? { img: assets.sponsor, larghezza: sponsor.larghezza, scale: post.sponsorScale } : null,
      },
      assets
    );
    updateProgress();
  }

  // ---------------------------------------------------------------------------
  // Passaggi: si vede un passaggio alla volta, si avanza da soli scegliendo squadra e partita
  // ---------------------------------------------------------------------------

  const STEPS = ["stepTeam", "stepMatch", "stepOpp", "stepPhoto"];
  let currentStep = 0;
  const sheetOpen = () => !$("#sheet").hidden;

  function openSheet() {
    $("#sheet").hidden = false;
    root.classList.add("sheet-open");
    $$("#stepper button").forEach((b, k) => b.classList.toggle("on", k === currentStep));
  }
  function closeSheet() {
    $("#sheet").hidden = true;
    root.classList.remove("sheet-open");
    $$("#stepper button").forEach((b) => b.classList.remove("on"));
  }

  function goStep(i) {
    currentStep = Math.max(0, Math.min(STEPS.length - 1, i));
    openSheet();
    STEPS.forEach((id, k) => $(`#${id}`).classList.toggle("current", k === currentStep));
    $$("#stepper button").forEach((b, k) => b.classList.toggle("on", k === currentStep));
    $("#stepBack").disabled = currentStep === 0;
    const last = currentStep === STEPS.length - 1;
    $("#stepNext").innerHTML = last
      ? `<svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>Scarica`
      : `Avanti<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>`;
    $(".panel-scroll").scrollTop = 0;
  }

  function syncStepper() {
    const [v, o] = wins();
    const s = config?.squadre[post.squadraIdx];
    $("#sumTeam").textContent = s ? s.nome : post.categoria || "Da scegliere";
    let match = "Da scegliere";
    if (post.matchId || post.manual) {
      const [, mo, d] = (post.date || "").split("-").map(Number);
      match = post.manual ? "Inserita a mano" : d ? `${d} ${MONTHS[mo - 1]} · ${post.lato === "casa" ? "casa" : "trasferta"}` : "Scelta";
    }
    $("#sumMatch").textContent = match;
    $("#sumOpp").textContent = post.opp.name ? `${v}-${o} · ${post.opp.name}` : "—";
    $("#sumPhoto").textContent = post.photo ? "Caricata" : "Da caricare";
    $$("#stepper button").forEach((b, k) => b.classList.toggle("done", $(`#${STEPS[k]}`).classList.contains("done")));
  }

  // un secondo clic sulla stessa voce chiude il pannello
  $$("#stepper button").forEach(
    (b) => (b.onclick = () => (sheetOpen() && currentStep === +b.dataset.step ? closeSheet() : goStep(+b.dataset.step)))
  );
  $("#sheetClose").onclick = closeSheet;
  on(document, "keydown", (e) => {
    if (e.key === "Escape" && sheetOpen() && !document.querySelector(".vbsm-post dialog[open]")) closeSheet();
  });
  // clic sullo sfondo, fuori dal post e dal pannello: si chiude
  on($(".stage"), "pointerdown", (e) => {
    if (e.target === e.currentTarget || e.target.classList.contains("canvas-wrap")) closeSheet();
  });
  $("#stepBack").onclick = () => goStep(currentStep - 1);
  $("#stepNext").onclick = () => (currentStep === STEPS.length - 1 ? $("#save").click() : goStep(currentStep + 1));

  function updateProgress() {
    const [v, o] = wins();
    $("#scoreLabel").innerHTML = `<span>${v}</span><em>–</em><span>${o}</span>`;
    $("#stepTeam").classList.toggle("done", post.squadraIdx >= 0);
    $("#stepMatch").classList.toggle("done", Boolean(post.matchId || post.manual));
    $("#stepOpp").classList.toggle("done", Boolean(post.opp.name) && v + o > 0);
    $("#stepPhoto").classList.toggle("done", Boolean(post.photo));
    syncStepper();
    $("#fileHint").textContent = post.squadraIdx >= 0 || post.opp.name ? `${fileName()}.png` : "";
    $$("#setsGrid input").forEach((inp) => {
      const [a, b] = post.sets[+inp.dataset.i] || [];
      const mine = inp.dataset.s === "0" ? a : b;
      const other = inp.dataset.s === "0" ? b : a;
      inp.classList.toggle("win", mine !== "" && other !== "" && +mine > +other);
    });
  }

  /** Colore del post: quello della squadra se ne ha uno, altrimenti quello del genere */
  function accentColor() {
    return post.colore || config.colori[post.genere] || "#5E17EB";
  }

  /** Testo scuro sui colori chiari (giallo, verde acqua, arancione), bianco sugli altri */
  function isLightColor(hex) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || "");
    if (!m) return false;
    const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16) / 255);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55;
  }

  function applyAccent() {
    const color = accentColor();
    root.style.setProperty("--accent", color);
    root.style.setProperty("--on-accent", isLightColor(color) ? "#111" : "#fff");
    root.classList.toggle("maschile", !post.colore && post.genere === "maschile");
    $("#coloreDot").style.background = post.colore || "conic-gradient(#C6007E, #00A9E0, #9DE7D7, #F8972E, #C6007E)";
    $("#colore").value = post.colore || "#C6007E";
  }

  // ---------------------------------------------------------------------------
  // 1. Squadra VBSM
  // ---------------------------------------------------------------------------

  /** Gruppo della squadra nella scelta: CSI a parte, poi femminile / maschile */
  const TEAM_GROUPS = [
    ["femminile", "Femminile"],
    ["maschile", "Maschile"],
    ["csi", "CSI"],
  ];
  const teamGroupOf = (s) =>
    /\bCSI\b/.test(norm(`${s.nome} ${s.categoria || ""}`)) ? "csi" : s.genere === "maschile" ? "maschile" : "femminile";

  /** Ordine nel gruppo: serie C, serie D, divisioni, poi giovanili dalla più grande */
  function teamLevel(s) {
    const t = norm(`${s.nome} ${s.categoria || ""}`);
    if (/SERIE C\b/.test(t)) return 0;
    if (/SERIE D\b/.test(t)) return 1;
    const div = t.match(/\b(PRIMA|SECONDA|TERZA|1|2|3)\S*\s*DIV/);
    if (div) return 2 + ["PRIMA", "SECONDA", "TERZA"].indexOf(div[1].replace(/^1$/, "PRIMA").replace(/^2$/, "SECONDA").replace(/^3$/, "TERZA"));
    const u = t.match(/(?:UNDER|\bU)\s*-?\s*(\d{1,2})/);
    if (u) return 10 + (30 - Number(u[1]));
    return 60;
  }

  function renderTeams() {
    const box = $("#teamGrid");
    box.innerHTML = "";
    const indexed = config.squadre.map((s, i) => ({ s, i }));
    for (const [key, label] of TEAM_GROUPS) {
      const items = indexed
        .filter(({ s }) => teamGroupOf(s) === key)
        .sort((a, b) => teamLevel(a.s) - teamLevel(b.s) || a.i - b.i);
      if (!items.length) continue;
      const group = document.createElement("div");
      group.className = "team-group";
      group.innerHTML = `<div class="tg-label">${label}</div>`;
      const grid = document.createElement("div");
      grid.className = "team-grid";
      for (const { s, i } of items) {
        const color = s.colore || config.colori[s.genere] || config.colori.femminile;
        const sponsor = config.sponsor.find((x) => x.id === s.sponsor);
        // il gruppo dice già genere e CSI: nel riquadro basta "Under 19", "Serie C"…
        const short = s.nome.replace(/\s*\b(femminile|maschile|csi)\b/gi, "").trim() || s.nome;
        const tile = document.createElement("button");
        tile.className = `team-tile${i === post.squadraIdx ? " on" : ""}`;
        tile.style.setProperty("--tile-color", color);
        tile.innerHTML = `<span class="tt-name">${esc(short)}</span>
          <span class="tt-sub">${esc(sponsor?.nome || s.nomeSquadra?.split("\n")[0] || "")}</span>`;
        tile.title = s.nome;
        tile.onclick = () => {
          if (i !== post.squadraIdx) {
            resetMatch();
            applySquadra(i);
          }
          goStep(1);
        };
        grid.appendChild(tile);
      }
      group.appendChild(grid);
      box.appendChild(group);
    }
  }
  $("#newTeam").onclick = () => newSquadra();

  function fillSponsorSelect() {
    $("#sponsor").innerHTML =
      `<option value="">Nessuno sponsor</option>` + config.sponsor.map((s) => `<option value="${s.id}">${esc(s.nome)}</option>`).join("");
    $("#sponsor").value = post.sponsorId;
  }

  function renderTeamCard() {
    const s = config.sponsor.find((x) => x.id === post.sponsorId);
    const has = post.squadraIdx >= 0 || post.categoria;
    $("#tcTitle").textContent = has ? post.categoria || "—" : "Scegli la squadra";
    $("#tcSub").textContent = has
      ? `${post.vbsmLines.join(" ")} · ${s ? s.nome : "nessuno sponsor"}`
      : "Campionato, nome, colore e sponsor si compilano da soli";
    $("#tcSponsor").innerHTML = s ? `<img src="${s.file}" alt="">` : "";
    $("#toggleDetails").hidden = !has;
  }

  function fillVbsmForm() {
    $$("#lato button").forEach((b) => b.classList.toggle("on", b.dataset.v === post.lato));
    $("#categoria").value = post.categoria;
    $("#vbsmLines").value = post.vbsmLines.join("\n");
    $$("#genere button").forEach((b) =>
      b.classList.toggle("on", post.colore ? b.dataset.v === "custom" : b.dataset.v === post.genere)
    );
    $("#sponsor").value = post.sponsorId;
    $("#sponsorScale").value = Math.round(post.sponsorScale * 100);
    renderTeamCard();
    applyAccent();
  }

  let sponsorToken = 0;
  async function setSponsor(id) {
    post.sponsorId = id;
    const token = ++sponsorToken;
    const s = config.sponsor.find((x) => x.id === id);
    const img = s ? await loadImage(s.file) : null;
    if (token !== sponsorToken) return; // nel frattempo è stato scelto un altro sponsor
    assets.sponsor = img;
    $("#sponsor").value = id;
    renderTeamCard();
    draw();
  }

  function applySquadra(idx) {
    post.squadraIdx = idx;
    const s = config.squadre[idx];
    if (s) {
      post.categoria = s.categoria || s.nome.toUpperCase();
      post.genere = s.genere || "femminile";
      post.colore = s.colore || "";
      post.vbsmLines = (s.nomeSquadra || "VBSM").split("\n");
      post.sponsorScale = s.sponsorScala || 1;
      setSponsor(s.sponsor || "");
    }
    renderTeams();
    fillVbsmForm();
    renderMatches();
    draw();
  }

  async function newSquadra() {
    const nome = prompt("Nome della nuova squadra (es. Under 16 Femminile):");
    if (!nome) return;
    config.squadre.push({
      nome,
      cerca: [],
      categoria: nome.toUpperCase(),
      genere: /MASCH|MISTO/i.test(nome) ? "maschile" : "femminile",
      nomeSquadra: "VBSM",
      sponsor: "",
    });
    await saveConfig().catch((err) => toast(err.message, true));
    resetMatch();
    applySquadra(config.squadre.length - 1);
    $("#vbsmDetails").hidden = false;
    $("#toggleDetails").classList.add("on");
    toast("Squadra creata: completa nome e sponsor, poi abbina il suo campionato");
  }

  $$("#lato button").forEach((b) => {
    b.onclick = () => {
      post.lato = b.dataset.v;
      fillVbsmForm();
      draw();
    };
  });

  $("#toggleDetails").onclick = () => {
    const d = $("#vbsmDetails");
    d.hidden = !d.hidden;
    $("#toggleDetails").classList.toggle("on", !d.hidden);
  };
  $("#categoria").oninput = (e) => {
    post.categoria = e.target.value;
    renderTeamCard();
    draw();
  };
  $("#vbsmLines").oninput = (e) => {
    post.vbsmLines = e.target.value.split("\n").slice(0, 2);
    renderTeamCard();
    draw();
  };
  $$("#genere button").forEach((b) => {
    b.onclick = () => {
      // "Personalizzato" apre il selettore di colore; femminile/maschile tornano al colore del genere
      if (b.dataset.v === "custom") return $("#colore").click();
      post.genere = b.dataset.v;
      post.colore = "";
      fillVbsmForm();
      draw();
    };
  });
  $("#colore").oninput = (e) => {
    post.colore = e.target.value.toUpperCase();
    fillVbsmForm();
    renderTeamCard();
    draw();
  };
  $("#sponsor").onchange = (e) => setSponsor(e.target.value);
  $("#sponsorScale").oninput = (e) => {
    post.sponsorScale = +e.target.value / 100;
    draw();
  };
  // ---------------------------------------------------------------------------
  // Editor immagine per sponsor e loghi: ritaglia i bordi trasparenti e,
  // se serve, aggiunge uno sfondo con margine e angoli arrotondati
  // ---------------------------------------------------------------------------

  class LogoEditor {
    constructor(root, onChange) {
      this.root = root;
      this.onChange = onChange;
      this.img = null;
      this.preview = $(".bg-preview", root);
      this.on = $(".bg-on", root);
      this.color = $(".bg-color", root);
      this.pad = $(".bg-pad", root);
      this.radius = $(".bg-radius", root);
      for (const el of [this.on, this.color, this.pad, this.radius]) on(el, "input", () => this.update());
    }

    reset() {
      this.img = null;
      this.on.checked = false;
      this.color.value = "#ffffff";
      this.pad.value = 12;
      this.radius.value = 10;
      this.root.hidden = true;
    }

    async load(src) {
      const img = await loadImage(src);
      if (!img) return false;
      this.img = trimTransparent(img);
      // logo scuro (si vedrebbe poco sul nero del post): sfondo attivato in automatico
      this.on.checked = isMostlyDark(this.img);
      this.root.hidden = false;
      this.update();
      return true;
    }

    /** Immagine finale (canvas) con l'eventuale sfondo */
    compose() {
      const src = this.img;
      if (!this.on.checked) return src;
      const pad = Math.round((Math.max(src.width, src.height) * +this.pad.value) / 100);
      const w = src.width + pad * 2;
      const h = src.height + pad * 2;
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const g = c.getContext("2d");
      const r = (Math.min(w, h) / 2) * (+this.radius.value / 50);
      g.fillStyle = this.color.value;
      g.beginPath();
      g.roundRect(0, 0, w, h, r);
      g.fill();
      g.drawImage(src, pad, pad);
      return c;
    }

    update() {
      $(".bg-controls", this.root).classList.toggle("off", !this.on.checked);
      if (!this.img) return;
      const out = this.compose();
      const pv = this.preview;
      const g = pv.getContext("2d");
      g.clearRect(0, 0, pv.width, pv.height);
      const k = Math.min((pv.width * 0.6) / out.width, (pv.height * 0.7) / out.height);
      g.imageSmoothingQuality = "high";
      g.drawImage(out, (pv.width - out.width * k) / 2, (pv.height - out.height * k) / 2, out.width * k, out.height * k);
      this.onChange?.();
    }

    dataUrl() {
      const out = this.compose();
      if (out instanceof HTMLCanvasElement) return out.toDataURL("image/png");
      const c = document.createElement("canvas");
      c.width = out.width;
      c.height = out.height;
      c.getContext("2d").drawImage(out, 0, 0);
      return c.toDataURL("image/png");
    }
  }

  /** Toglie i bordi completamente trasparenti */
  function trimTransparent(img) {
    const c = document.createElement("canvas");
    c.width = img.naturalWidth || img.width;
    c.height = img.naturalHeight || img.height;
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    const { data, width, height } = g.getImageData(0, 0, c.width, c.height);
    let x0 = width, y0 = height, x1 = -1, y1 = -1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (data[(y * width + x) * 4 + 3] > 8) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    if (x1 < 0 || (x0 === 0 && y0 === 0 && x1 === width - 1 && y1 === height - 1)) return c;
    const t = document.createElement("canvas");
    t.width = x1 - x0 + 1;
    t.height = y1 - y0 + 1;
    t.getContext("2d").drawImage(c, -x0, -y0);
    return t;
  }

  /** I pixel visibili sono quasi tutti scuri? (es. logo nero su trasparente) */
  function isMostlyDark(c) {
    const s = document.createElement("canvas");
    const k = Math.min(1, 120 / Math.max(c.width, c.height));
    s.width = Math.max(1, Math.round(c.width * k));
    s.height = Math.max(1, Math.round(c.height * k));
    const g = s.getContext("2d");
    g.drawImage(c, 0, 0, s.width, s.height);
    const d = g.getImageData(0, 0, s.width, s.height).data;
    let n = 0, dark = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 128) continue;
      n++;
      if (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] < 70) dark++;
    }
    return n > 0 && dark / n > 0.6;
  }

  // --- nuovo sponsor (file, trascinamento o Ctrl+V) ---
  let sponsorData = null;
  const sponsorEditor = new LogoEditor($("#sponsorEditor"));

  function openSponsorDlg() {
    sponsorData = null;
    sponsorEditor.reset();
    $("#sponsorName").value = "";
    $("#sponsorPreview").src = "";
    $("#sponsorHint").textContent = "PNG con sfondo trasparente, se possibile";
    const squadra = config.squadre[post.squadraIdx];
    $("#sponsorAssign").closest(".check-row").hidden = !squadra;
    $("#sponsorTeamName").textContent = squadra?.nome || "";
    if (!$("#sponsorDlg").open) $("#sponsorDlg").showModal();
    $("#sponsorName").focus();
  }

  async function pickSponsorFile(file, label) {
    if (!file?.type.startsWith("image/")) return;
    sponsorData = await readFileAsDataUrl(file);
    $("#sponsorPreview").src = sponsorData;
    $("#sponsorHint").textContent = label || file.name;
    if (!(await sponsorEditor.load(sponsorData))) return toast("Immagine non valida", true);
    if (sponsorEditor.on.checked) toast("Sponsor scuro: ho attivato lo sfondo, regolalo o toglilo");
    if (!$("#sponsorName").value && file.name && !/^image\./i.test(file.name)) {
      $("#sponsorName").value = file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
    }
  }

  $("#uploadSponsor").onclick = openSponsorDlg;
  $("#sponsorInput").onchange = (e) => {
    pickSponsorFile(e.target.files[0]);
    e.target.value = "";
  };
  const sponsorDrop = $("#sponsorInput").closest(".drop");
  on(sponsorDrop, "dragover", (e) => e.preventDefault());
  on(sponsorDrop, "drop", (e) => {
    e.preventDefault();
    pickSponsorFile(e.dataTransfer.files[0]);
  });
  $("#sponsorCancel").onclick = () => $("#sponsorDlg").close();

  $("#sponsorForm").onsubmit = async (e) => {
    e.preventDefault();
    const nome = $("#sponsorName").value.trim();
    if (!nome) return;
    if (!sponsorData) return toast("Aggiungi l'immagine dello sponsor (anche con Ctrl+V)", true);
    $("#sponsorOk").disabled = true;
    try {
      const { file: saved } = await postJson("/api/post/carica", { tipo: "sponsor", nome, dataUrl: sponsorEditor.dataUrl() });
      const id = `${norm(nome).toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now().toString(36)}`;
      config.sponsor.push({ id, nome, file: saved, larghezza: 240 });
      const squadra = config.squadre[post.squadraIdx];
      if (squadra && $("#sponsorAssign").checked) squadra.sponsor = id;
      await saveConfig();
      $("#sponsorDlg").close();
      fillSponsorSelect();
      renderTeams();
      await setSponsor(id);
      toast(squadra && $("#sponsorAssign").checked ? `${nome} è ora lo sponsor di ${squadra.nome}` : `Sponsor "${nome}" aggiunto`);
    } catch (err) {
      toast(`Sponsor non salvato: ${err.message}`, true);
    } finally {
      $("#sponsorOk").disabled = false;
    }
  };

  $("#saveDefaults").onclick = async () => {
    let s = config.squadre[post.squadraIdx];
    if (!s) {
      const nome = prompt("Nome della squadra (es. Under 16 Femminile):", post.categoria);
      if (!nome) return;
      s = { nome, cerca: [] };
      config.squadre.push(s);
      post.squadraIdx = config.squadre.length - 1;
    }
    Object.assign(s, {
      categoria: post.categoria,
      genere: post.genere,
      colore: post.colore || undefined,
      nomeSquadra: post.vbsmLines.join("\n"),
      sponsor: post.sponsorId,
      sponsorScala: post.sponsorScale !== 1 ? post.sponsorScale : undefined,
    });
    try {
      await saveConfig();
      renderTeams();
      renderMatches();
      toast(`Salvato: "${s.nome}" userà sempre questi dati`);
    } catch (err) {
      toast(`Non salvato: ${err.message}`, true);
    }
  };

  // ---------------------------------------------------------------------------
  // 2. Partite
  // ---------------------------------------------------------------------------

  /** Tab dell'elenco partite: "giocate" (anche senza risultato pubblicato) o "programma" */
  let matchTab = "giocate";

  /** Partita non ancora iniziata: conta anche l'ora, così quella di stasera è ancora "in programma" */
  function isUpcoming(m) {
    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    return m.date > localDateKey() || (m.date === localDateKey() && Boolean(m.time) && m.time > hhmm);
  }

  /** "Oggi", "Ieri", "Domani" oppure "sabato 5 dicembre" */
  function dayLabel(date) {
    const [y, mo, d] = date.split("-").map(Number);
    const day = new Date(y, mo - 1, d);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const diff = Math.round((day - today) / 864e5);
    if (diff === 0) return "Oggi";
    if (diff === -1) return "Ieri";
    if (diff === 1) return "Domani";
    return day.toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" });
  }

  function matchCard(m) {
    const casa = m.home_team.is_vbsm;
    const opp = oppTeamOf(m);
    const [v, o] = casa ? [m.home_setwin, m.away_setwin] : [m.away_setwin, m.home_setwin];
    const logo = logoForTeam(opp);
    const squadra = post.squadraIdx >= 0 ? "" : config.squadre[squadraOf(m)]?.nome || deriveCategoria(m.campionato);
    const future = !m.played && isUpcoming(m);
    let res;
    if (m.played) {
      const win = v > o;
      res = `<span class="m-score">${v}<i>-</i>${o}</span><span class="m-wl ${win ? "w" : "l"}">${win ? "Vinta" : "Persa"}</span>`;
    } else if (future) {
      res = `<span class="m-time">${esc(m.time || "—")}</span>`;
    } else {
      res = `<span class="m-pending" title="Risultato non pubblicato: lo inserisci tu">Da inserire</span>`;
    }
    const el = document.createElement("button");
    // le sconfitte non si pubblicano: restano selezionabili ma in secondo piano
    const lost = m.played && v < o;
    el.className = `match${m.id === post.matchId ? " active" : ""}${!m.played && !future ? " no-result" : ""}${lost ? " lost" : ""}`;
    el.dataset.id = m.id;
    el.innerHTML = `
      <div class="m-logo">${logo ? `<img src="${logo}" alt="" onerror="this.remove()">` : ICON.shield}</div>
      <div class="m-main">
        <div class="m-opp" title="${esc(opp.title)}">${esc(opp.title)}</div>
        <div class="m-meta">
          <span class="m-side">${casa ? ICON.home : ICON.away}${casa ? "Casa" : "Trasferta"}</span>
          ${m.played || !future ? (m.time ? `<span>${esc(m.time)}</span>` : "") : ""}
          ${squadra ? `<span class="m-team">${esc(squadra)}</span>` : ""}
          ${doneGare().has(m.gara) ? `<span class="m-done">✓ Fatto</span>` : ""}
        </div>
      </div>
      <div class="m-res">${res}</div>`;
    el.onclick = () => selectMatch(m);
    return el;
  }

  function renderMatches() {
    const box = $("#matches");
    if (!config) return;
    box.innerHTML = "";
    $$("#matchTabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === matchTab));
    if (matchesLoading && !matches.length) {
      $("#countGiocate").textContent = $("#countProgramma").textContent = "";
      box.innerHTML = '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>';
      return;
    }
    const idx = post.squadraIdx;
    $("#champLink").hidden = idx < 0 || !matches.length;

    // Giocate: anche quelle senza risultato pubblicato (frequenti nel CSI), il punteggio si inserisce a mano.
    // Senza squadra scelta solo le ultime RECENT_DAYS e le prossime UPCOMING_DAYS, con la squadra tutta la stagione.
    const limit = new Date(Date.now() - RECENT_DAYS * 864e5).toISOString().slice(0, 10);
    const horizon = new Date(Date.now() + UPCOMING_DAYS * 864e5).toISOString().slice(0, 10);
    const mine = idx >= 0 ? matches.filter((m) => squadraOf(m) === idx) : matches;
    const played = mine.filter((m) => (m.played || !isUpcoming(m)) && (idx >= 0 || m.date >= limit));
    const upcoming = mine
      .filter((m) => !m.played && isUpcoming(m) && (idx >= 0 || m.date <= horizon))
      .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
    // nel contatore solo le partite da pubblicare (vinte o senza risultato), non le sconfitte
    const isLost = (m) => {
      if (!m.played) return false;
      const casa = m.home_team.is_vbsm;
      return (casa ? m.home_setwin : m.away_setwin) < (casa ? m.away_setwin : m.home_setwin);
    };
    $("#countGiocate").textContent = played.filter((m) => !isLost(m)).length || "";
    $("#countProgramma").textContent = upcoming.length || "";
    const list = matchTab === "giocate" ? played : upcoming;

    if (!list.length) {
      const s = config.squadre[idx];
      const empty = document.createElement("div");
      empty.className = "empty";
      if (!matches.length) empty.innerHTML = "Nessuna partita scaricata.<br>Puoi inserirla a mano.";
      else if (matchTab === "programma")
        empty.textContent = s
          ? `Nessuna partita in programma per ${s.nome}.`
          : `Nessuna partita nei prossimi ${UPCOMING_DAYS} giorni. Scegli una squadra per vedere tutta la stagione.`;
      else if (!s) empty.textContent = `Nessuna partita negli ultimi ${RECENT_DAYS} giorni. Scegli una squadra per vedere tutta la stagione.`;
      else {
        empty.innerHTML = `Nessuna gara trovata per <b>${esc(s.nome)}</b>.<br>Se nei risultati il campionato ha un altro nome, abbinalo:`;
        const b = document.createElement("button");
        b.className = "btn accent-outline";
        b.innerHTML = `${ICON.link} Abbina campionato`;
        b.onclick = openChampDialog;
        empty.appendChild(b);
        $("#champLink").hidden = true; // il bottone è già nel messaggio
      }
      box.appendChild(empty);
      return;
    }

    // raggruppate per giorno
    let lastDay = null;
    for (const m of list) {
      if (m.date !== lastDay) {
        lastDay = m.date;
        const h = document.createElement("div");
        h.className = "m-day";
        h.textContent = dayLabel(m.date);
        box.appendChild(h);
      }
      box.appendChild(matchCard(m));
    }
  }

  $$("#matchTabs button").forEach((b) => {
    b.onclick = () => {
      if (matchTab === b.dataset.tab) return;
      matchTab = b.dataset.tab;
      renderMatches();
      $("#matches").scrollTop = 0;
    };
  });

  async function loadMatches(force = false) {
    const status = $("#matchesStatus");
    status.classList.remove("err");
    status.textContent = "Carico i risultati…";
    matchesLoading = true;
    renderMatches();
    $("#refresh").disabled = true;
    $("#refresh").classList.add("spin");
    try {
      // Risposta di /api/fipav: { "nome campionato": [partite VBSM normalizzate] }
      const data = await api("/api/fipav", { cache: force ? "reload" : "no-store" });
      matches = Object.entries(data)
        .flatMap(([campionato, list]) =>
          (list || []).map((m) => ({
            id: `${campionato}|${m.id}`,
            campionato,
            alias: m.championship_alias || "",
            campId: m.championship_id || "",
            gara: String(m.id),
            date: m.date,
            time: m.time,
            played: Boolean(m.played),
            home_setwin: m.home_setwin,
            away_setwin: m.away_setwin,
            sets: (m.sets || []).map((x) => String(x).split("-").map((n) => Number(n.trim()))),
            home_team: m.home_team,
            away_team: m.away_team,
          }))
        )
        .sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
      migrateAbbinamenti();
      weekStart ||= defaultWeek();
      const when = new Date().toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
      status.textContent = `${matches.length} gare · aggiornato alle ${when}`;
    } catch (err) {
      status.textContent = `Risultati non disponibili: ${err.message}`;
      status.classList.add("err");
    } finally {
      matchesLoading = false;
      renderMatches();
      renderWeek();
      $("#refresh").disabled = false;
      $("#refresh").classList.remove("spin");
    }
  }

  async function selectMatch(m, { quiet = false } = {}) {
    const idx = squadraOf(m);
    if (idx >= 0 && idx !== post.squadraIdx) applySquadra(idx);
    else if (idx < 0 && post.squadraIdx < 0) {
      post.categoria = deriveCategoria(m.campionato);
      post.genere = /FEMM/.test(norm(m.campionato)) ? "femminile" : "maschile";
      post.vbsmLines = splitName(vbsmTeamOf(m).title);
    }
    post.matchId = m.id;
    post.manual = false;
    igCaptionEdited = false;
    post.date = m.date;
    post.lato = m.home_team.is_vbsm ? "casa" : "fuori";
    const opp = oppTeamOf(m);
    post.sets = m.played
      ? m.sets.map(([h, a]) => (post.lato === "casa" ? [h, a] : [a, h]))
      : [["", ""], ["", ""], ["", ""]];
    fillVbsmForm();
    renderSets();
    await setOpponent(opp.title, opp.logo);
    $$(".match").forEach((el) => el.classList.toggle("active", el.dataset.id === m.id));
    if (quiet) return;
    // con risultato e logo dell'avversario già pronti si passa direttamente alla foto
    goStep(m.played && post.opp.logo ? 3 : 2);
    if (!m.played) {
      toast(isUpcoming(m) ? "Partita in programma: inserisci i parziali dei set" : "Risultato non pubblicato: inserisci i parziali dei set");
      $("#setsGrid input")?.focus();
    }
  }

  /**
   * Squadre di Serie C e D (ognuna con il suo colore), aggiunte una sola volta alla configurazione salvata:
   * se poi ne viene cancellata una, non ricompare. L'abbinamento al girone evita che "AMA VOLLEY BALL SAN
   * MARTINO RE" (stesso nome in C maschile e femminile) o "S.E.A DI LADURINI" finiscano alla squadra sbagliata.
   */
  async function addSquadreSerie() {
    const KEY = "serie-c-d-2026";
    config.aggiunte ||= [];
    if (config.aggiunte.includes(KEY)) return;
    const sponsorId = (id, nome, file, larghezza) => {
      const key = (s) => norm(s).replace(/[^A-Z]/g, "");
      const k = key(nome);
      // stesso sponsor già caricato a mano: nome uguale (o contenuto, se abbastanza lungo da non confondersi)
      const found =
        config.sponsor.find((s) => s.id === id) || config.sponsor.find((s) => key(s.nome) === k || (k.length >= 6 && key(s.nome).includes(k)));
      if (found) return found.id;
      if (!file) return "";
      config.sponsor.push({ id, nome, file, larghezza });
      return id;
    };
    const ama = sponsorId("ama", "AMA", "/api/post/assets/sponsor/ama.png", 242);
    const ladurini = sponsorId("sea-ladurini", "S.E.A. di Ladurini", "/api/post/assets/sponsor/sea-ladurini.png", 244);
    const monkeydu = sponsorId("monkeydu", "MonkeyDu", "/api/post/assets/sponsor/monkeydu.png", 236);
    const squadre = [
      ["Serie C Femminile", "#C6007E", "femminile", "AMA\nVBSM", ama, "92489", "Serie C Femminile - Girone A", "AMA VOLLEY BALL SAN MARTINO RE"],
      ["Serie C Maschile", "#00A9E0", "maschile", "AMA\nVBSM", ama, "92487", "Serie C Maschile - Girone A", "AMA VOLLEY BALL SAN MARTINO RE"],
      ["Serie D Femminile", "#9DE7D7", "femminile", "S.E.A. DI LADURINI A.\nVBSM", ladurini, "92496", "Serie D Femminile - Girone B", "S.E.A DI LADURINI A. VBSM RE"],
      ["Serie D Maschile", "#F8972E", "maschile", "MONKEYDU\nVBSM", monkeydu, "92492", "Serie D Maschile - Girone A", "MONKEYDU VBSM RE"],
    ];
    for (const [nome, colore, genere, nomeSquadra, sponsor, girone, campionato, squadra] of squadre) {
      if (config.squadre.some((s) => norm(s.nome) === norm(nome))) continue;
      config.squadre.push({
        nome,
        cerca: [nome.toUpperCase()],
        categoria: nome.toUpperCase(),
        genere,
        colore,
        nomeSquadra,
        sponsor,
        abbinamenti: [{ campionato, squadra, id: `fipav:${girone}` }],
      });
    }
    config.aggiunte.push(KEY);
    try {
      await saveConfig();
      toast("Aggiunte Serie C e D, ognuna con il suo colore");
    } catch (err) {
      toast(`Squadre di Serie C e D non salvate: ${err.message}`, true);
    }
  }

  /** Cambiando squadra si riparte da zero con partita e avversario */
  function resetMatch() {
    post.matchId = null;
    post.manual = false;
    post.date = null;
    post.sets = [];
    renderSets();
    setOpponent("", null);
  }

  $("#manual").onclick = () => {
    post.matchId = null;
    post.manual = true;
    post.date = new Date().toISOString().slice(0, 10);
    post.sets = [["", ""], ["", ""], ["", ""]];
    renderSets();
    setOpponent("", null);
    $$(".match").forEach((el) => el.classList.remove("active"));
    goStep(2);
    setTimeout(() => $("#oppName").focus(), 100);
  };

  $("#refresh").onclick = () => loadMatches(true);

  // --- abbinamento squadra ↔ campionato scaricato ---

  function championshipGroups() {
    const groups = new Map();
    for (const m of matches) {
      const squadra = vbsmTeamOf(m).title;
      const key = `${norm(m.campionato)}|${norm(squadra)}`;
      if (!groups.has(key)) groups.set(key, { campionato: m.campionato, squadra, gare: 0, giocate: 0, m });
      const g = groups.get(key);
      g.gare++;
      if (m.played) g.giocate++;
    }
    // prima i campionati ancora senza squadra, poi gli altri
    return [...groups.values()].sort((a, b) => (squadraOf(a.m) >= 0) - (squadraOf(b.m) >= 0) || a.campionato.localeCompare(b.campionato));
  }

  function openChampDialog() {
    const s = config.squadre[post.squadraIdx];
    if (!s) return toast("Scegli prima la squadra VBSM", true);
    $("#champFor").textContent = `Scegli il campionato di ${s.nome}: le sue gare verranno riconosciute sempre da qui in poi.`;
    $("#champSearch").value = "";
    renderChampList();
    $("#champDlg").showModal();
    $("#champSearch").focus();
  }

  function renderChampList() {
    const q = norm($("#champSearch").value);
    const box = $("#champList");
    box.innerHTML = "";
    const list = championshipGroups().filter((g) => !q || norm(`${g.campionato} ${g.squadra}`).includes(q));
    if (!list.length) box.innerHTML = '<div class="empty">Nessun campionato trovato.</div>';
    for (const g of list) {
      const owner = config.squadre[squadraOf(g.m)];
      const mine = owner && owner === config.squadre[post.squadraIdx];
      const el = document.createElement("button");
      el.className = `champ${mine ? " on" : ""}`;
      el.innerHTML = `<b>${esc(g.campionato)}</b><span class="c-count">${g.giocate} ${g.giocate === 1 ? "giocata" : "giocate"}<br>${
        owner ? `<span class="${mine ? "" : "c-owner"}">${esc(owner.nome)}</span>` : "non abbinato"
      }</span><span>${esc(g.squadra)}</span>`;
      el.onclick = () => assignChampionship(g);
      box.appendChild(el);
    }
  }

  async function assignChampionship(g) {
    const s = config.squadre[post.squadraIdx];
    const camps = campKeysOf(g.m);
    const sq = norm(g.squadra);
    // lo stesso campionato non può appartenere a due squadre
    for (const other of config.squadre) {
      other.abbinamenti = (other.abbinamenti || []).filter(
        (a) => !((a.id ? a.id === g.m.campId : camps.includes(campKey(a.campionato))) && (!a.squadra || norm(a.squadra) === sq))
      );
    }
    s.abbinamenti = [...(s.abbinamenti || []), { campionato: g.campionato, squadra: g.squadra, ...(g.m.campId ? { id: g.m.campId } : {}) }];
    try {
      await saveConfig();
      $("#champDlg").close();
      renderMatches();
      toast(`${g.campionato} abbinato a ${s.nome}`);
    } catch (err) {
      toast(`Abbinamento non salvato: ${err.message}`, true);
    }
  }

  $("#champLink").onclick = openChampDialog;
  $("#champSearch").oninput = renderChampList;
  $("#champClose").onclick = () => $("#champDlg").close();

  // ---------------------------------------------------------------------------
  // 3. Avversario: archivio squadre con loghi e nomi alternativi
  // ---------------------------------------------------------------------------

  async function setOpponent(name, apiLogo = null) {
    post.opp.name = name;
    post.opp.apiLogo = apiLogo;
    post.opp.lines = splitName(name);
    $("#oppName").value = name;
    $("#oppLines").value = post.opp.lines.join("\n");
    await refreshOpponentLogo();
  }

  async function refreshOpponentLogo() {
    const entry = findAvversario(post.opp.name);
    post.opp.entry = entry;
    post.opp.scale = entry?.scala || 1;
    $("#oppScale").value = Math.round(post.opp.scale * 100);
    const src = entry?.logo || (post.opp.apiLogo ? `/api/post/img?url=${encodeURIComponent(post.opp.apiLogo)}` : null);
    post.opp.logoSrc = src;
    post.opp.logo = await loadImage(src);
    const shown = post.opp.logo ? src : "";
    $("#oppLogo").src = shown;
    $("#setsOppLogo").src = shown;
    $("#setsOppName").textContent = post.opp.lines.join(" ") || "Avversari";

    const st = $("#oppStatus");
    if (!post.opp.name) {
      st.className = "badge";
      st.textContent = "Scegli una partita o scrivi il nome";
    } else if (entry) {
      st.className = "badge ok";
      st.textContent = `In archivio · ${entry.nome}`;
    } else if (post.opp.logo) {
      st.className = "badge warn";
      st.textContent = "Non in archivio · logo dai risultati";
    } else {
      st.className = "badge warn";
      st.textContent = "Non in archivio · senza logo";
    }
    $("#oppLink").lastChild.textContent = entry ? "Cambia squadra" : "Cerca nell'archivio";
    draw();
  }

  let oppTimer = 0;
  $("#oppName").oninput = (e) => {
    post.opp.name = e.target.value;
    post.opp.apiLogo = null;
    post.opp.lines = splitName(e.target.value);
    $("#oppLines").value = post.opp.lines.join("\n");
    $("#setsOppName").textContent = post.opp.lines.join(" ") || "Avversari";
    draw();
    clearTimeout(oppTimer);
    oppTimer = setTimeout(refreshOpponentLogo, 250);
  };
  $("#oppLines").oninput = (e) => {
    post.opp.lines = e.target.value.split("\n").slice(0, 2);
    draw();
  };
  $("#oppScale").oninput = (e) => {
    post.opp.scale = +e.target.value / 100;
    draw();
  };
  // a slider rilasciato la dimensione resta salvata per quella squadra
  $("#oppScale").onchange = () => {
    if (!post.opp.entry) return;
    post.opp.entry.scala = post.opp.scale;
    saveConfig().catch((err) => toast(`Dimensione non salvata: ${err.message}`, true));
  };

  function openArchive() {
    $("#archiveFor").textContent = post.opp.name
      ? `Scegli la squadra da collegare a "${norm(post.opp.name)}": la prossima volta verrà riconosciuta da sola.`
      : "Scegli una squadra dall'archivio.";
    $("#archiveSearch").value = "";
    renderArchive();
    $("#archive").showModal();
    $("#archiveSearch").focus();
  }

  function renderArchive() {
    const q = norm($("#archiveSearch").value);
    const grid = $("#archiveGrid");
    grid.innerHTML = "";
    const list = config.avversari
      .filter((a) => !q || norm(`${a.nome} ${(a.alias || []).join(" ")}`).includes(q))
      .sort((a, b) => a.nome.localeCompare(b.nome));
    if (!list.length) grid.innerHTML = '<div class="empty" style="grid-column:1/-1">Nessuna squadra trovata: creala con il pulsante qui sotto.</div>';
    for (const a of list) {
      const card = document.createElement("button");
      card.className = `logo-card${a === post.opp.entry ? " on" : ""}`;
      card.innerHTML = `<div class="thumb">${a.logo ? `<img src="${a.logo}" alt="">` : ICON.shield}</div><b>${esc(a.nome)}</b><span class="teams-of">${esc((a.alias || []).join(" · "))}</span>`;
      card.onclick = () => linkOpponent(a);
      grid.appendChild(card);
    }
  }

  /** Collega il nome attuale dell'avversario a una squadra dell'archivio (come nome alternativo) */
  async function linkOpponent(entry) {
    const key = norm(post.opp.name);
    $("#archive").close();
    if (!key) return setOpponent(entry.alias?.[0] || entry.nome.toUpperCase());
    for (const a of config.avversari) a.alias = (a.alias || []).filter((x) => norm(x) !== key);
    entry.alias = [key, ...(entry.alias || [])];
    try {
      await saveConfig();
      toast(`"${key}" collegata a ${entry.nome}`);
    } catch (err) {
      toast(`Collegamento non salvato: ${err.message}`, true);
    }
    await refreshOpponentLogo();
    renderMatches();
  }

  $("#oppLink").onclick = openArchive;
  $("#oppLogoBtn").onclick = openArchive;
  $("#archiveSearch").oninput = renderArchive;
  $("#archiveClose").onclick = () => $("#archive").close();
  $("#archiveNew").onclick = () => {
    $("#archive").close();
    openCreate();
  };
  $("#oppCreate").onclick = () => openCreate();

  // --- nuova squadra avversaria ---
  let createLogoData = null;
  const createEditor = new LogoEditor($("#createEditor"));

  function openCreate() {
    $("#createName").value = norm(post.opp.name).toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase());
    createLogoData = null;
    createEditor.reset();
    const current = post.opp.logo ? post.opp.logoSrc : "";
    $("#createPreview").src = current;
    if (current) createEditor.load(current);
    $("#createHint").textContent = current ? "Se non scegli un file, si salva il logo attuale" : "PNG con sfondo trasparente, se possibile";
    if (!$("#createDlg").open) $("#createDlg").showModal();
    $("#createName").focus();
  }

  async function pickCreateFile(file, label) {
    if (!file?.type.startsWith("image/")) return;
    createLogoData = await readFileAsDataUrl(file);
    $("#createPreview").src = createLogoData;
    $("#createHint").textContent = label || file.name;
    if (!(await createEditor.load(createLogoData))) return toast("Immagine non valida", true);
    if (createEditor.on.checked) toast("Logo scuro: ho attivato lo sfondo, regolalo o toglilo");
  }
  $("#createFile").onchange = (e) => pickCreateFile(e.target.files[0]);
  const createDrop = $("#createFile").closest(".drop");
  on(createDrop, "dragover", (e) => e.preventDefault());
  on(createDrop, "drop", (e) => {
    e.preventDefault();
    pickCreateFile(e.dataTransfer.files[0]);
  });
  $("#createCancel").onclick = () => $("#createDlg").close();

  $("#createForm").onsubmit = async (e) => {
    e.preventDefault();
    const nome = $("#createName").value.trim();
    if (!nome) return;
    $("#createOk").disabled = true;
    try {
      const data = createEditor.img ? createEditor.dataUrl() : null;
      const logo = data ? (await postJson("/api/post/carica", { tipo: "loghi", nome, dataUrl: data })).file : null;
      const key = norm(post.opp.name);
      for (const a of config.avversari) a.alias = (a.alias || []).filter((x) => norm(x) !== key);
      config.avversari.push({ nome, alias: [...new Set([key, norm(nome)].filter(Boolean))], logo });
      await saveConfig();
      $("#createDlg").close();
      if (!post.opp.name) await setOpponent(norm(nome));
      else await refreshOpponentLogo();
      renderMatches();
      toast(`${nome} aggiunta all'archivio`);
    } catch (err) {
      toast(`Non salvata: ${err.message}`, true);
    } finally {
      $("#createOk").disabled = false;
    }
  };

  // --- parziali ---
  function renderSets() {
    const grid = $("#setsGrid");
    $$(".sg-n, .sg-in", grid).forEach((el) => el.remove());
    post.sets.forEach(([a, b], i) => {
      const n = document.createElement("span");
      n.className = "sg-n";
      n.textContent = `${i + 1}° set`;
      grid.appendChild(n);
      [a, b].forEach((val, side) => {
        const inp = document.createElement("input");
        inp.type = "number";
        inp.min = 0;
        inp.max = 99;
        inp.value = val;
        inp.className = "sg-in";
        inp.dataset.i = i;
        inp.dataset.s = side;
        inp.oninput = () => {
          post.sets[i][side] = inp.value === "" ? "" : +inp.value;
          draw();
        };
        grid.appendChild(inp);
      });
    });
    draw();
  }
  $("#addSet").onclick = () => {
    if (post.sets.length >= 5) return;
    post.sets.push(["", ""]);
    renderSets();
    $$("#setsGrid input").at(-2)?.focus();
  };
  $("#removeSet").onclick = () => {
    post.sets.pop();
    renderSets();
  };

  // ---------------------------------------------------------------------------
  // 4. Foto: caricamento e inquadratura
  // ---------------------------------------------------------------------------

  async function setPhoto(file) {
    if (!file || !file.type.startsWith("image/")) return toast("Il file non è un'immagine", true);
    const url = URL.createObjectURL(file);
    const img = await loadImage(url);
    if (!img) return toast("Non riesco ad aprire questa immagine", true);
    const scale = coverScale(img);
    post.photo = clampPhoto({ img, scale, x: (LAYOUT.photo.w - img.width * scale) / 2, y: (LAYOUT.photo.h - img.height * scale) / 2 });
    $("#zoom").value = 100;
    $("#photoTools").hidden = false;
    $("#photoThumb").src = url;
    $("#photoThumb").hidden = false;
    canvas.style.touchAction = "none";
    $("#drop").classList.add("has-photo");
    $("#dropText").innerHTML = `<b>${esc(file.name || "Foto incollata")}</b><small>${img.width}×${img.height} · clicca per sostituirla</small>`;
    if (mode === "settimana" && weekActiveId) {
      weekPhotos.set(weekActiveId, { photo: post.photo, url });
      renderWeek();
    }
    draw();
    autoFrame(post.photo);
  }

  function zoomPhoto(factor, cx = LAYOUT.photo.w / 2, cy = LAYOUT.photo.h / 2) {
    const p = post.photo;
    if (!p) return;
    const min = coverScale(p.img);
    const next = Math.min(min * 4, Math.max(min, p.scale * factor));
    const k = next / p.scale;
    p.x = cx - (cx - p.x) * k;
    p.y = cy - (cy - p.y) * k;
    p.scale = next;
    clampPhoto(p);
    $("#zoom").value = Math.round((p.scale / min) * 100);
    draw();
  }

  function canvasPoint(e) {
    const r = canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * canvas.height, k: W / r.width };
  }

  // Un dito (o il mouse) sposta la foto, due dita fanno lo zoom
  const pointers = new Map();
  let pinch = null;
  function pinchInfo() {
    const [p1, p2] = [...pointers.values()];
    const r = canvas.getBoundingClientRect();
    const k = W / r.width;
    return {
      dist: Math.hypot(p1.x - p2.x, p1.y - p2.y),
      cx: ((p1.x + p2.x) / 2 - r.left) * k,
      cy: ((p1.y + p2.y) / 2 - r.top) * k,
    };
  }
  // Zone del post (coordinate del template 1080×1350): clic = apre il passaggio giusto
  const SPOTS = {
    photo: { x: 0, y: 0, w: 1080, h: 800 },
    title: { x: 90, y: 805, w: 900, h: 90 },
    result: { x: 255, y: 895, w: 570, h: 215 },
    homeLogo: { x: 30, y: 905, w: 225, h: 205 },
    awayLogo: { x: 825, y: 905, w: 225, h: 205 },
    homeName: { x: 150, y: 1110, w: 330, h: 85 },
    awayName: { x: 600, y: 1110, w: 330, h: 85 },
    sponsor: { x: 300, y: 1195, w: 480, h: 150 },
  };
  function spotAt({ x, y }) {
    for (const [k, r] of Object.entries(SPOTS)) if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) return k;
    return null;
  }
  /** Lato VBSM o avversario per le zone "home"/"away" */
  const spotSide = (k) => (k.startsWith("home") === (post.lato === "casa") ? "vbsm" : "opp");
  function spotLabel(k) {
    if (!k) return "";
    if (k === "photo") return post.photo ? "Trascina per inquadrare · clic per gli strumenti" : "Carica la foto";
    if (k === "title") return "Squadra e titolo";
    if (k === "result") return "Parziali";
    if (k === "sponsor") return "Sponsor";
    if (k.endsWith("Logo")) return spotSide(k) === "vbsm" ? "Squadra VBSM" : "Logo avversario";
    return spotSide(k) === "vbsm" ? "Nome sul post" : "Nome avversario";
  }
  function showSpot(k) {
    const hot = $("#hot");
    if (!k || (k === "photo" && pointers.size)) return (hot.hidden = true);
    const r = SPOTS[k];
    Object.assign(hot.style, {
      left: `${(r.x / W) * 100}%`,
      top: `${(r.y / canvas.height) * 100}%`,
      width: `${(r.w / W) * 100}%`,
      height: `${(r.h / canvas.height) * 100}%`,
    });
    hot.classList.toggle("below", r.y < 60);
    $("#hotLabel").textContent = spotLabel(k);
    hot.hidden = false;
  }
  function showVbsmDetails() {
    const d = $("#vbsmDetails");
    if (post.squadraIdx >= 0 && d.hidden) $("#toggleDetails").click();
  }
  function openSpot(k) {
    $("#hot").hidden = true;
    if (k === "photo") return goStep(3);
    if (k === "result") {
      goStep(2);
      return setTimeout(() => $("#setsGrid input")?.focus({ preventScroll: true }), 60);
    }
    if (k === "title" || k === "sponsor") {
      goStep(0);
      showVbsmDetails();
      const field = k === "title" ? $("#categoria") : $("#sponsor");
      return setTimeout(() => field?.scrollIntoView({ block: "center", behavior: "smooth" }), 60);
    }
    if (spotSide(k) === "vbsm") {
      goStep(0);
      if (k.endsWith("Name")) {
        showVbsmDetails();
        setTimeout(() => $("#vbsmLines")?.scrollIntoView({ block: "center", behavior: "smooth" }), 60);
      }
      return;
    }
    goStep(2);
    if (k.endsWith("Name") && post.opp.name) $(".more").open = true;
  }

  let tap = null;
  on(canvas, "pointerdown", (e) => {
    const k = spotAt(canvasPoint(e));
    tap = pointers.size ? null : { id: e.pointerId, x: e.clientX, y: e.clientY, k };
    if (k !== "photo") return;
    if (!post.photo) {
      tap = null;
      return $("#photoInput").click();
    }
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // alcuni browser rifiutano la cattura: il gesto funziona comunque
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    canvas.classList.add("dragging");
    if (pointers.size === 2) pinch = pinchInfo();
  });
  on(canvas, "pointermove", (e) => {
    if (tap && tap.id === e.pointerId && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 6) tap = null;
    if (e.pointerType === "mouse" && !pointers.size) showSpot(spotAt(canvasPoint(e)));
    const prev = pointers.get(e.pointerId);
    if (!prev || !post.photo) return;
    const k = canvasPoint(e).k;
    if (pointers.size === 1) {
      post.photo.x += (e.clientX - prev.x) * k;
      post.photo.y += (e.clientY - prev.y) * k;
      clampPhoto(post.photo);
      draw();
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2 && pinch) {
      const now = pinchInfo();
      // spostamento del punto centrale + zoom attorno a quel punto
      post.photo.x += now.cx - pinch.cx;
      post.photo.y += now.cy - pinch.cy;
      zoomPhoto(now.dist / pinch.dist, now.cx, Math.min(now.cy, LAYOUT.photo.h));
      pinch = now;
    }
  });
  const endPointer = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (!pointers.size) canvas.classList.remove("dragging");
  };
  // il pannello si apre al "click" (dopo il rilascio): sul telefono il tocco non finisce sul pannello appena aperto
  let tapSpot = null;
  on(canvas, "pointerup", (e) => {
    const t = tap;
    tap = null;
    endPointer(e);
    tapSpot = t && t.id === e.pointerId ? t.k : null;
  });
  on(canvas, "click", () => {
    const k = tapSpot;
    tapSpot = null;
    if (k) openSpot(k);
  });
  on(canvas, "pointerleave", () => ($("#hot").hidden = true));
  on(canvas, "pointercancel", (e) => {
    tap = null;
    endPointer(e);
  });
  on(
    canvas,
    "wheel",
    (e) => {
      if (!post.photo) return;
      e.preventDefault();
      const pt = canvasPoint(e);
      zoomPhoto(Math.exp(-e.deltaY * 0.0015), pt.x, Math.min(pt.y, LAYOUT.photo.h));
    },
    { passive: false }
  );

  $("#zoom").oninput = (e) => {
    const p = post.photo;
    if (p) zoomPhoto((coverScale(p.img) * (+e.target.value / 100)) / p.scale);
  };
  $("#centerPhoto").onclick = () => {
    const p = post.photo;
    if (!p) return;
    p.scale = coverScale(p.img);
    p.x = (LAYOUT.photo.w - p.img.width * p.scale) / 2;
    p.y = (LAYOUT.photo.h - p.img.height * p.scale) / 2;
    $("#zoom").value = 100;
    draw();
  };

  $("#photoInput").onchange = (e) => setPhoto(e.target.files[0]);
  const drop = $("#drop");
  for (const target of [drop, canvas]) {
    on(target, "dragover", (e) => {
      e.preventDefault();
      drop.classList.add("over");
    });
    on(target, "dragleave", () => drop.classList.remove("over"));
    on(target, "drop", (e) => {
      e.preventDefault();
      drop.classList.remove("over");
      setPhoto(e.dataTransfer.files[0]);
    });
  }
  // ---------------------------------------------------------------------------
  // Ctrl+V: l'immagine va dove stai lavorando
  //   finestra sponsor/squadra aperta → lì · mouse sopra sponsor o logo avversario → lì · altrimenti foto
  // ---------------------------------------------------------------------------

  let hoverZone = null;
  on(document, "mousemove", (e) => {
    const z = e.target.closest?.("[data-paste]") || null;
    if (z === hoverZone) return;
    hoverZone?.classList.remove("paste-hover");
    hoverZone = z;
    if (z && (e.ctrlKey || e.metaKey)) z.classList.add("paste-hover");
  });
  on(document, "keydown", (e) => {
    if ((e.key === "Control" || e.key === "Meta") && hoverZone) hoverZone.classList.add("paste-hover");
  });
  on(document, "keyup", (e) => {
    if (e.key === "Control" || e.key === "Meta") $$(".paste-hover").forEach((el) => el.classList.remove("paste-hover"));
  });

  function flash(el) {
    el?.classList.remove("paste-flash");
    void el?.offsetWidth;
    el?.classList.add("paste-flash");
  }

  on(document, "paste", (e) => {
    const item = [...(e.clipboardData?.items || [])].find((i) => i.kind === "file" && i.type.startsWith("image/"));
    if (!item) return;
    // in un campo di testo con del testo negli appunti si incolla il testo
    const active = document.activeElement;
    if (active?.matches?.("input[type=text], input[type=search], textarea") && e.clipboardData.types.includes("text/plain")) return;
    e.preventDefault();
    const file = item.getAsFile();

    if ($("#sponsorDlg").open) return pickSponsorFile(file, "Immagine incollata");
    if ($("#createDlg").open) return pickCreateFile(file, "Logo incollato");
    if ($("#archive").open) {
      $("#archive").close();
      openCreate();
      return pickCreateFile(file, "Logo incollato");
    }
    if ($("#champDlg").open) return;

    const target = hoverZone?.dataset.paste;
    if (target === "sponsor") {
      openSponsorDlg();
      return pickSponsorFile(file, "Immagine incollata");
    }
    if (target === "logo") {
      openCreate();
      return pickCreateFile(file, "Logo incollato");
    }
    setPhoto(file);
    flash($("#drop"));
    toast("Foto incollata · per uno sponsor o un logo, tieni il mouse sopra quella zona mentre incolli");
  });

  // ---------------------------------------------------------------------------
  // Esportazione
  // ---------------------------------------------------------------------------

  function fileName() {
    const [v, o] = wins();
    const vb = norm(post.vbsmLines.join(" ")).replace(/\bVBSM\b/, "").trim() || "VBSM";
    const op = norm(post.opp.lines.join(" ")) || "avversari";
    const [l, r, sl, sr] = post.lato === "casa" ? [vb, op, v, o] : [op, vb, o, v];
    return `${post.date || new Date().toISOString().slice(0, 10)} ${post.categoria} ${l} ${sl}-${sr} ${r}`
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
  }

  function canvasBlob(type = "image/png", quality) {
    drawNow();
    return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  }

  async function downloadPng() {
    const blob = await canvasBlob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${fileName()}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  $("#save").onclick = async () => {
    if (!post.photo && !confirm("Non hai caricato la foto. Scaricare comunque?")) return;
    await downloadPng();
    toast("Immagine scaricata");
    markPublished("scaricato");
  };

  $("#copy").onclick = async () => {
    const blob = await canvasBlob();
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      toast("Immagine copiata negli appunti");
    } catch {
      toast("Il browser non permette di copiare l'immagine: usa Scarica", true);
    }
  };

  // Condivisione nativa del telefono: da qui si sceglie Instagram, WhatsApp, ecc.
  const canShareFiles = (() => {
    try {
      return Boolean(navigator.canShare?.({ files: [new File([""], "x.png", { type: "image/png" })] }));
    } catch {
      return false;
    }
  })();
  $("#share").hidden = !canShareFiles;
  $("#share").onclick = async () => {
    const blob = await canvasBlob("image/jpeg", 0.95);
    const file = new File([blob], `${fileName()}.jpg`, { type: "image/jpeg" });
    try {
      await navigator.clipboard?.writeText(buildCaption()).catch(() => {});
      await navigator.share({ files: [file] });
      toast("Didascalia copiata: incollala quando pubblichi");
      markPublished("condiviso");
    } catch (err) {
      if (err?.name !== "AbortError") toast(`Condivisione non riuscita: ${err.message}`, true);
    }
  };


  // ---------------------------------------------------------------------------
  // Instagram
  // ---------------------------------------------------------------------------

  const DEFAULT_HASHTAGS = "#vbsm #volleyballsanmartino #pallavolo #volley";
  let igState = { collegato: false, username: null };
  let igCaptionEdited = false;

  const SMALL_WORDS = new Set(["di", "de", "del", "della", "dei", "da", "e", "la", "le", "il", "in", "a"]);
  const pretty = (t) =>
    norm(t)
      .toLowerCase()
      .split(" ")
      .map((w, i) => (i > 0 && SMALL_WORDS.has(w) ? w : w.replace(/(^|[.'(-])\S/g, (c) => c.toUpperCase())))
      .join(" ");

  function buildCaption() {
    const [v, o] = wins();
    const casa = post.lato === "casa";
    const vb = pretty(post.vbsmLines.join(" ")).replace(/\bVbsm\b/, "VBSM");
    const op = pretty(post.opp.lines.join(" ")) || "Avversari";
    const [l, r, sl, sr] = casa ? [vb, op, v, o] : [op, vb, o, v];
    const sets = post.sets
      .filter(([a, b]) => a !== "" && b !== "")
      .map(([a, b]) => (casa ? `${a}-${b}` : `${b}-${a}`))
      .join(" · ");
    const tagCat = norm(post.categoria).replace(/\b(UNDER)\s*(\d+)\b/, "U$2").split(" ")[0].toLowerCase();
    const hashtags = config.instagram?.hashtag ?? DEFAULT_HASHTAGS;
    return [
      `🏐 ${post.categoria}`,
      "",
      `${l} ${sl}-${sr} ${r}`,
      sets,
      "",
      `${hashtags}${tagCat && /^u\d+$/.test(tagCat) ? ` #${tagCat}` : ""}`.trim(),
    ].join("\n");
  }

  function igUpdateCount() {
    $("#igCount").textContent = `${$("#igCaption").value.length}/2200`;
  }

  async function igRefreshState() {
    try {
      igState = await api("/api/post/instagram/stato");
    } catch {}
    $("#igCheckAccount").classList.toggle("ok", igState.collegato);
    $("#igSetup").hidden = igState.collegato;
    $("#igAccount").innerHTML = igState.collegato
      ? `@<b>${esc(igState.username)}</b> · <button class="link-btn" id="igDisconnect">scollega</button>`
      : "non collegato";
    const disc = $("#igDisconnect");
    if (disc) disc.onclick = async () => {
      if (!confirm("Scollegare l'account Instagram da questa app?")) return;
      await postJson("/api/post/instagram/scollega", {});
      igRefreshState();
    };
    $("#igPublish").disabled = !igState.collegato;
  }

  $("#igOpen").onclick = async () => {
    drawNow();
    $("#igPreview").src = canvas.toDataURL("image/jpeg", 0.85);
    if (!igCaptionEdited) $("#igCaption").value = buildCaption();
    $("#igHashtags").value = config.instagram?.hashtag ?? DEFAULT_HASHTAGS;
    igUpdateCount();
    $("#igSteps").hidden = true;
    $("#igResult").textContent = "";
    $("#igResult").className = "ig-result";
    $("#igDlg").showModal();
    igRefreshState();
  };
  $("#igClose").onclick = () => $("#igDlg").close();
  $("#igCaption").oninput = () => {
    igCaptionEdited = true;
    igUpdateCount();
  };
  $("#igHashtags").onchange = async (e) => {
    config.instagram = { ...(config.instagram || {}), hashtag: e.target.value.trim() };
    await saveConfig().catch(() => {});
    if (!igCaptionEdited) {
      $("#igCaption").value = buildCaption();
      igUpdateCount();
    }
  };
  $("#igConnect").onclick = async () => {
    const accessToken = $("#igToken").value.trim();
    if (!accessToken) return toast("Incolla prima il token", true);
    $("#igConnect").disabled = true;
    try {
      const { username } = await postJson("/api/post/instagram/collega", { accessToken });
      $("#igToken").value = "";
      toast(`Collegato a @${username}`);
      igRefreshState();
    } catch (err) {
      toast(`Token non valido: ${err.message}`, true, 6000);
    } finally {
      $("#igConnect").disabled = false;
    }
  };

  /** Ripiego senza API: didascalia negli appunti, JPG salvato, Instagram aperto nel browser */
  $("#igManual").onclick = async () => {
    try {
      await navigator.clipboard.writeText($("#igCaption").value);
    } catch {}
    await downloadPng();
    toast("Didascalia copiata e immagine scaricata", false, 5000);
    window.open("https://www.instagram.com/", "_blank");
  };

  $("#igPublish").onclick = async () => {
    const caption = $("#igCaption").value;
    if (!post.photo && !confirm("Non hai caricato la foto. Pubblicare comunque?")) return;
    drawNow();
    const jpeg = canvas.toDataURL("image/jpeg", 0.95);
    $("#igPublish").disabled = true;
    $("#igSteps").hidden = false;
    $("#igResult").textContent = "";
    $("#igResult").className = "ig-result";
    const order = ["preparazione", "caricamento", "pubblicazione", "fatto"];
    const paint = (fase) => {
      const k = order.indexOf(fase);
      $$("#igSteps li").forEach((li, i) => {
        li.className = i < k || fase === "fatto" ? "ok" : i === k ? "run" : "";
      });
    };
    paint("preparazione");
    try {
      const { id } = await postJson("/api/post/instagram/pubblica", { dataUrl: jpeg, caption });
      for (;;) {
        await new Promise((r) => setTimeout(r, 1000));
        const job = await api(`/api/post/instagram/lavoro/${id}`);
        if (job.fase === "errore") throw new Error(job.errore);
        paint(job.fase);
        if (job.fase === "fatto") {
          $("#igResult").innerHTML = job.permalink
            ? `Fatto! <a href="${esc(job.permalink)}" target="_blank" rel="noopener">Apri il post su Instagram →</a>`
            : "Fatto! Il post è online.";
          igCaptionEdited = false;
          toast("Pubblicato su Instagram 🎉");
          markPublished("instagram");
          break;
        }
      }
    } catch (err) {
      $$("#igSteps li.run").forEach((li) => (li.className = ""));
      $("#igResult").className = "ig-result err";
      $("#igResult").textContent = `Non pubblicato: ${err.message}`;
    } finally {
      $("#igPublish").disabled = !igState.collegato;
    }
  };


  // ---------------------------------------------------------------------------
  // Storico dei post fatti (scaricati, condivisi o pubblicati)
  // ---------------------------------------------------------------------------

  let storico = [];
  const doneGare = () => new Set(storico.map((v) => v.gara).filter(Boolean));

  async function loadStorico() {
    try {
      storico = (await api("/api/post/storico")).voci || [];
    } catch {
      storico = [];
    }
  }

  const currentGara = () => matches.find((x) => x.id === post.matchId)?.gara || null;

  /** Segna il post attuale come fatto, con una copia JPEG dell'immagine */
  async function markPublished(canale) {
    const [v, o] = wins();
    const gara = currentGara();
    drawNow();
    try {
      const { voce } = await postJson("/api/post/storico", {
        gara,
        data: post.date,
        squadra: config.squadre[post.squadraIdx]?.nome || post.categoria || post.vbsmLines.join(" "),
        avversario: post.opp.name,
        risultato: `${v}-${o}`,
        canale,
        dataUrl: canvas.toDataURL("image/jpeg", 0.88),
      });
      if (voce) storico = [voce, ...storico.filter((x) => !gara || x.gara !== gara)];
      renderMatches();
      renderWeek();
    } catch (err) {
      toast(`Storico non aggiornato: ${err.message}`, true);
    }
  }

  const CANALI = { scaricato: "Scaricato", condiviso: "Condiviso", instagram: "Instagram" };

  function renderStorico() {
    const q = norm($("#storicoSearch").value);
    const box = $("#storicoGrid");
    const list = storico.filter((v) => !q || norm(`${v.squadra} ${v.avversario}`).includes(q));
    if (!list.length) {
      box.innerHTML = `<div class="empty">${storico.length ? "Nessun post trovato." : "Ancora nessun post: quelli che scarichi o pubblichi compariranno qui."}</div>`;
      return;
    }
    box.innerHTML = "";
    for (const v of list) {
      const el = document.createElement("div");
      el.className = "st-item";
      const [y, mo, d] = (v.data || v.creato.slice(0, 10)).split("-").map(Number);
      el.innerHTML = `
        ${v.immagine ? `<a class="st-img" href="${esc(v.immagine)}" target="_blank" rel="noopener"><img src="${esc(v.immagine)}" alt="" loading="lazy"></a>` : `<div class="st-img empty-img">${ICON.shield}</div>`}
        <div class="st-main">
          <b>${esc(v.squadra)}</b>
          <span>${esc(v.risultato)} · ${esc(v.avversario || "—")}</span>
          <small>${d} ${MONTHS[mo - 1]} ${y} · ${esc(CANALI[v.canale] || v.canale)}</small>
        </div>
        <button class="icon-btn st-del" title="Togli dallo storico"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`;
      el.querySelector(".st-del").onclick = async () => {
        if (!confirm(`Togliere "${v.squadra} – ${v.avversario}" dai post fatti?`)) return;
        try {
          await api(`/api/post/storico?id=${encodeURIComponent(v.id)}`, { method: "DELETE" });
          storico = storico.filter((x) => x.id !== v.id);
          renderStorico();
          renderMatches();
          renderWeek();
        } catch (err) {
          toast(err.message, true);
        }
      };
      box.appendChild(el);
    }
  }

  const openStorico = async () => {
    $("#storicoSearch").value = "";
    renderStorico();
    $("#storicoDlg").showModal();
    await loadStorico();
    renderStorico();
  };
  $("#storicoBtn").onclick = openStorico;
  $("#storicoClose").onclick = () => $("#storicoDlg").close();
  $("#storicoSearch").oninput = renderStorico;

  // ---------------------------------------------------------------------------
  // Settimana: le vittorie della settimana, pronte, manca solo la foto
  // ---------------------------------------------------------------------------

  let mode = "singolo";
  let weekStart = null; // lunedì (Date, ore 0)
  let weekActiveId = null;
  /** Foto scelte per le partite della settimana: id partita → { photo, url } */
  const weekPhotos = new Map();

  const dateKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  function mondayOf(d) {
    const x = new Date(d);
    x.setHours(0, 0, 0, 0);
    x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
    return x;
  }
  const vbsmWon = (m) => {
    if (!m.played) return false;
    const casa = m.home_team.is_vbsm;
    return (casa ? m.home_setwin : m.away_setwin) > (casa ? m.away_setwin : m.home_setwin);
  };

  /** Vittorie e gare senza risultato della settimana mostrata */
  function weekItems(start = weekStart) {
    if (!start) return { wins: [], pending: [] };
    const end = new Date(start);
    end.setDate(end.getDate() + 6);
    const [a, b] = [dateKey(start), dateKey(end)];
    const inWeek = matches.filter((m) => m.date >= a && m.date <= b);
    const byDate = (x, y) => `${x.date} ${x.time}`.localeCompare(`${y.date} ${y.time}`);
    return {
      wins: inWeek.filter(vbsmWon).sort(byDate),
      pending: inWeek.filter((m) => !m.played && !isUpcoming(m)).sort(byDate),
    };
  }

  /** Settimana iniziale: quella corrente, o la precedente se a inizio settimana non ci sono ancora vittorie */
  function defaultWeek() {
    const now = mondayOf(new Date());
    if (weekItems(now).wins.length || new Date().getDay() > 3 || new Date().getDay() === 0) return now;
    const prev = new Date(now);
    prev.setDate(prev.getDate() - 7);
    return prev;
  }

  function weekCard(m, pending = false) {
    const casa = m.home_team.is_vbsm;
    const opp = oppTeamOf(m);
    const idx = squadraOf(m);
    const s = config.squadre[idx];
    const color = s ? s.colore || config.colori[s.genere] : "var(--muted)";
    const [v, o] = casa ? [m.home_setwin, m.away_setwin] : [m.away_setwin, m.home_setwin];
    const [y, mo, d] = m.date.split("-").map(Number);
    const wd = WEEKDAYS[new Date(y, mo - 1, d).getDay()];
    const shot = weekPhotos.get(m.id);
    const done = doneGare().has(m.gara);
    const el = document.createElement("div");
    el.className = `w-item${m.id === weekActiveId ? " active" : ""}${shot ? " ready" : ""}${done ? " done" : ""}${pending ? " pending" : ""}`;
    el.style.setProperty("--tile-color", color);
    el.innerHTML = `
      <div class="w-photo" title="${pending ? "" : "Trascina qui la foto"}">${shot ? `<img src="${shot.url}" alt="">` : pending ? ICON.shield : `<svg viewBox="0 0 24 24"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>`}</div>
      <div class="w-main">
        <div class="w-team">${esc(s?.nome || deriveCategoria(m.campionato) || m.campionato)}</div>
        <div class="w-opp" title="${esc(opp.title)}">${casa ? "vs" : "@"} ${esc(opp.title)}</div>
        <div class="w-meta">${wd} ${d} ${MONTHS[mo - 1]} · ${casa ? "casa" : "trasferta"}</div>
      </div>
      <div class="w-res">
        ${pending ? `<span class="m-pending">Da inserire</span>` : `<span class="m-score">${v}<i>-</i>${o}</span>`}
        <span class="w-status">${done ? "✓ Fatto" : pending ? "" : shot ? "Pronta" : "Manca la foto"}</span>
      </div>`;
    el.onclick = () => (pending ? openPending(m) : openWeekItem(m));
    if (!pending) {
      // tocco sul riquadro della foto: si sceglie subito il file (deve partire nello stesso tocco)
      el.querySelector(".w-photo").onclick = (e) => {
        e.stopPropagation();
        $("#photoInput").click();
        openWeekItem(m);
      };
      el.addEventListener("dragover", (e) => {
        e.preventDefault();
        el.classList.add("over");
      });
      el.addEventListener("dragleave", () => el.classList.remove("over"));
      el.addEventListener("drop", async (e) => {
        e.preventDefault();
        el.classList.remove("over");
        const file = e.dataTransfer.files[0];
        await openWeekItem(m);
        if (file) await setPhoto(file);
      });
    }
    return el;
  }

  function renderWeek() {
    if (!config) return;
    if (!weekStart && matches.length) weekStart = defaultWeek();
    const thisWeek = weekItems(mondayOf(new Date()));
    $("#weekCount").textContent = thisWeek.wins.filter((m) => !doneGare().has(m.gara)).length || "";
    if (mode !== "settimana") return;
    const box = $("#weekList");
    box.innerHTML = "";
    if (!weekStart) {
      box.innerHTML = matchesLoading ? '<div class="skeleton"></div><div class="skeleton"></div>' : '<div class="empty">Risultati non disponibili.</div>';
      return;
    }
    const end = new Date(weekStart);
    end.setDate(end.getDate() + 6);
    const fmt = (d) => `${d.getDate()} ${MONTHS[d.getMonth()]}`;
    const current = dateKey(weekStart) === dateKey(mondayOf(new Date()));
    $("#weekLabel").textContent = current ? `Questa settimana · ${fmt(weekStart)} – ${fmt(end)}` : `${fmt(weekStart)} – ${fmt(end)}`;
    const { wins: list, pending } = weekItems();
    const ready = list.filter((m) => weekPhotos.has(m.id)).length;
    $("#weekSub").textContent = list.length
      ? `${list.length} ${list.length === 1 ? "vittoria" : "vittorie"} · ${ready} ${ready === 1 ? "pronta" : "pronte"}`
      : "Nessuna vittoria";
    $("#weekNext").disabled = weekStart >= mondayOf(new Date());
    if (!list.length && !pending.length) {
      box.innerHTML = '<div class="empty">Nessuna vittoria in questa settimana.</div>';
    }
    if (list.length) {
      const hint = document.createElement("p");
      hint.className = "hint w-hint";
      hint.textContent = "Tocca il riquadro della foto per sceglierla, oppure trascinala sulla riga o incollala con Ctrl+V.";
      box.appendChild(hint);
      list.forEach((m) => box.appendChild(weekCard(m)));
    }
    if (pending.length) {
      const h = document.createElement("div");
      h.className = "m-day";
      h.textContent = "Senza risultato";
      box.appendChild(h);
      pending.forEach((m) => box.appendChild(weekCard(m, true)));
    }
    $("#weekExportLabel").textContent = ready ? `Scarica ${ready === 1 ? "il post pronto" : `i ${ready} post pronti`}` : "Aggiungi le foto per scaricare";
    $("#weekExport").disabled = !ready;
  }

  /** Mostra (o toglie) una foto già scelta, senza ricaricarla */
  const DROP_TEXT = $("#dropText").innerHTML;
  function applyPhotoState(shot) {
    post.photo = shot?.photo || null;
    $("#photoTools").hidden = !shot;
    $("#photoThumb").hidden = !shot;
    if (shot) $("#photoThumb").src = shot.url;
    $("#drop").classList.toggle("has-photo", Boolean(shot));
    $("#dropText").innerHTML = shot ? `<b>Foto scelta</b><small>clicca per sostituirla</small>` : DROP_TEXT;
    $("#faceStatus").textContent = "";
    canvas.style.touchAction = shot ? "none" : "";
    draw();
  }

  async function openWeekItem(m) {
    weekActiveId = m.id;
    await selectMatch(m, { quiet: true });
    applyPhotoState(weekPhotos.get(m.id));
    renderWeek();
  }

  /** Gara senza risultato: si apre nel post singolo per inserire i parziali */
  async function openPending(m) {
    setMode("singolo");
    await selectMatch(m);
  }

  function setMode(next) {
    mode = next;
    const week = mode === "settimana";
    $$("#modeSwitch button").forEach((b) => b.classList.toggle("on", b.dataset.mode === mode));
    $("#weekView").hidden = !week;
    $("#stepper").hidden = week;
    closeSheet();
    root.classList.toggle("week-mode", week);
    if (!week) weekActiveId = null;
    renderWeek();
  }
  $$("#modeSwitch button").forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
  $("#weekPrev").onclick = () => {
    weekStart = new Date(weekStart);
    weekStart.setDate(weekStart.getDate() - 7);
    renderWeek();
  };
  $("#weekNext").onclick = () => {
    weekStart = new Date(weekStart);
    weekStart.setDate(weekStart.getDate() + 7);
    renderWeek();
  };

  // ZIP senza compressione (le PNG sono già compresse), per scaricare tutti i post insieme
  const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  async function makeZip(files) {
    const parts = [];
    const central = [];
    let offset = 0;
    const now = new Date();
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
    const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    for (const f of files) {
      const data = new Uint8Array(await f.blob.arrayBuffer());
      const name = new TextEncoder().encode(f.name);
      const crc = crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true);
      local.setUint16(10, time, true);
      local.setUint16(12, date, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, name.length, true);
      parts.push(local, name, data);
      const cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true);
      cen.setUint16(4, 20, true);
      cen.setUint16(6, 20, true);
      cen.setUint16(8, 0x0800, true);
      cen.setUint16(12, time, true);
      cen.setUint16(14, date, true);
      cen.setUint32(16, crc, true);
      cen.setUint32(20, data.length, true);
      cen.setUint32(24, data.length, true);
      cen.setUint16(28, name.length, true);
      cen.setUint32(42, offset, true);
      central.push(cen, name);
      offset += 30 + name.length + data.length;
    }
    const size = central.reduce((n, p) => n + p.byteLength, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end], { type: "application/zip" });
  }

  function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  $("#weekExport").onclick = async () => {
    const ready = weekItems().wins.filter((m) => weekPhotos.has(m.id));
    if (!ready.length) return;
    const btn = $("#weekExport");
    btn.disabled = true;
    const back = weekActiveId && matches.find((m) => m.id === weekActiveId);
    const files = [];
    try {
      for (const [i, m] of ready.entries()) {
        $("#weekExportLabel").textContent = `Preparo ${i + 1} di ${ready.length}…`;
        await openWeekItem(m);
        await setSponsor(post.sponsorId);
        const blob = await canvasBlob();
        files.push({ name: `${fileName()}.png`, blob });
        await markPublished("scaricato");
      }
      const mobileShare =
        window.matchMedia("(max-width: 900px)").matches &&
        navigator.canShare?.({ files: files.map((f) => new File([f.blob], f.name, { type: "image/png" })) });
      if (files.length === 1) downloadBlob(files[0].blob, files[0].name);
      else if (mobileShare) {
        await navigator.share({ files: files.map((f) => new File([f.blob], f.name, { type: "image/png" })) }).catch(() => {});
      } else downloadBlob(await makeZip(files), `post-vbsm-${dateKey(weekStart)}.zip`);
      toast(files.length === 1 ? "Post scaricato" : `${files.length} post scaricati`);
    } catch (err) {
      toast(`Esportazione non riuscita: ${err.message}`, true);
    } finally {
      if (back) await openWeekItem(back);
      btn.disabled = false;
      renderWeek();
    }
  };

  // ---------------------------------------------------------------------------
  // Inquadratura automatica sui volti (face-api, caricato solo al primo uso)
  // ---------------------------------------------------------------------------

  const FACE_BASE = "/api/post/assets/modelli";
  let faceApi = null;
  function loadFaceApi() {
    faceApi ||= (async () => {
      const lib = await import(/* webpackIgnore: true */ `${FACE_BASE}/face-api.esm.js`);
      await lib.tf.setBackend("webgl").catch(() => lib.tf.setBackend("cpu"));
      await lib.tf.ready();
      await lib.nets.ssdMobilenetv1.loadFromUri(FACE_BASE);
      return lib;
    })().catch((err) => {
      faceApi = null;
      throw err;
    });
    return faceApi;
  }

  async function detectFaces(img) {
    const lib = await loadFaceApi();
    // foto grandi ridotte: più veloce e i volti restano riconoscibili
    const k = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * k);
    c.height = Math.round(img.height * k);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    const found = await lib.detectAllFaces(c, new lib.SsdMobilenetv1Options({ minConfidence: 0.35, maxResults: 80 }));
    return found.map((f) => ({ x: f.box.x / k, y: f.box.y / k, w: f.box.width / k, h: f.box.height / k }));
  }

  /** Centra la foto sui volti: tutti dentro, nella parte sopra lo strappo, senza zoom eccessivo */
  function frameOnFaces(p, faces) {
    if (!faces.length) return 0;
    const heights = faces.map((f) => f.h).sort((a, b) => a - b);
    const med = heights[Math.floor(heights.length / 2)];
    // i volti molto più piccoli degli altri sono il pubblico sullo sfondo
    const team = faces.filter((f) => f.h >= med * 0.55);
    const box = {
      l: Math.min(...team.map((f) => f.x)) - med * 1.2,
      r: Math.max(...team.map((f) => f.x + f.w)) + med * 1.2,
      t: Math.min(...team.map((f) => f.y)) - med * 0.9,
      b: Math.max(...team.map((f) => f.y + f.h)) + med * 2.2,
    };
    const W = LAYOUT.photo.w;
    const visible = LAYOUT.photo.h * 0.86; // sotto, la foto è coperta dallo strappo
    const min = coverScale(p.img);
    const fit = Math.min(W / (box.r - box.l), visible / (box.b - box.t));
    p.scale = Math.max(min, Math.min(fit, min * 1.8));
    p.x = W / 2 - ((box.l + box.r) / 2) * p.scale;
    p.y = visible / 2 - ((box.t + box.b) / 2) * p.scale;
    clampPhoto(p);
    $("#zoom").value = Math.round((p.scale / min) * 100);
    return team.length;
  }

  /** auto: si applica solo se intanto la foto non è stata spostata a mano */
  async function autoFrame(p, auto = true) {
    if (!p?.img) return;
    const before = `${p.x}|${p.y}|${p.scale}`;
    const status = $("#faceStatus");
    status.textContent = "Cerco i volti per inquadrare la foto…";
    try {
      p.faces ||= await detectFaces(p.img);
      if (auto && `${p.x}|${p.y}|${p.scale}` !== before) {
        if (p === post.photo) status.textContent = "";
        return;
      }
      const n = frameOnFaces(p, p.faces);
      if (p === post.photo) {
        status.textContent = n ? `Inquadrata su ${n} ${n === 1 ? "volto" : "volti"} · puoi sempre spostarla` : "Nessun volto trovato: inquadra a mano";
        draw();
      }
    } catch (err) {
      console.error("Riconoscimento volti:", err);
      if (p === post.photo) status.textContent = "Inquadratura automatica non disponibile";
    }
  }
  $("#faceFrame").onclick = () => autoFrame(post.photo, false);

  // ---------------------------------------------------------------------------
  // Avvisi delle vittorie (notifiche del browser)
  // ---------------------------------------------------------------------------

  const pushSupported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent);

  const urlKey = (base64) => {
    const raw = atob(base64.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (base64.length % 4)) % 4));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  };

  async function currentSubscription() {
    if (!pushSupported) return null;
    const reg = await navigator.serviceWorker.getRegistration("/admin/");
    return (await reg?.pushManager.getSubscription()) || null;
  }

  async function refreshPush() {
    const sub = await currentSubscription().catch(() => null);
    const active = Boolean(sub) && Notification.permission === "granted";
    $("#pushBtn").classList.toggle("on", active);
    if (!$("#pushDlg").open) return active;
    const state = $("#pushState");
    const hint = $("#pushHint");
    hint.textContent = "";
    if (!pushSupported) {
      state.className = "push-state off";
      state.textContent = "Notifiche non disponibili in questo browser";
      hint.textContent = isIos
        ? "Su iPhone: apri il sito con Safari, tocca Condividi → Aggiungi alla schermata Home, poi apri il generatore dall'icona e attiva qui gli avvisi."
        : "Prova con Chrome, Edge o Firefox.";
      $("#pushToggle").hidden = true;
      $("#pushTest").hidden = true;
      return active;
    }
    $("#pushToggle").hidden = false;
    if (Notification.permission === "denied") {
      state.className = "push-state off";
      state.textContent = "Notifiche bloccate per questo sito";
      hint.textContent = "Riattivale dalle impostazioni del browser (icona accanto all'indirizzo → Notifiche), poi riprova.";
    } else {
      state.className = `push-state ${active ? "on" : "off"}`;
      state.textContent = active ? "Attivi su questo dispositivo" : "Non attivi su questo dispositivo";
    }
    $("#pushToggle").textContent = active ? "Disattiva su questo dispositivo" : "Attiva su questo dispositivo";
    $("#pushToggle").className = active ? "btn" : "btn primary";
    $("#pushTest").hidden = !active;
    return active;
  }

  const openPush = () => {
    $("#pushDlg").showModal();
    refreshPush();
  };
  $("#pushBtn").onclick = openPush;
  $("#pushClose").onclick = () => $("#pushDlg").close();

  $("#pushToggle").onclick = async () => {
    const btn = $("#pushToggle");
    btn.disabled = true;
    try {
      const sub = await currentSubscription();
      if (sub && Notification.permission === "granted") {
        await api("/api/post/push", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        }).catch(() => {});
        await sub.unsubscribe();
        toast("Avvisi disattivati su questo dispositivo");
      } else {
        if ((await Notification.requestPermission()) !== "granted") throw new Error("permesso negato");
        const reg = await navigator.serviceWorker.register("/api/post/sw.js", { scope: "/admin/" });
        await navigator.serviceWorker.ready;
        const { publicKey } = await api("/api/post/push");
        const fresh =
          (await reg.pushManager.getSubscription()) ||
          (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlKey(publicKey) }));
        await postJson("/api/post/push", { subscription: fresh.toJSON() });
        await postJson("/api/post/push", { prova: fresh.toJSON() }).catch(() => {});
        toast("Avvisi attivi: ti ho mandato una notifica di prova");
      }
    } catch (err) {
      toast(`Avvisi non attivati: ${err.message}`, true);
    } finally {
      btn.disabled = false;
      refreshPush();
    }
  };

  $("#pushTest").onclick = async () => {
    try {
      const sub = await currentSubscription();
      if (!sub) throw new Error("questo dispositivo non è iscritto");
      await postJson("/api/post/push", { prova: sub.toJSON() });
      toast("Notifica di prova inviata");
    } catch (err) {
      toast(`Prova non riuscita: ${err.message}`, true);
    }
  };

  /** Link della notifica (/admin/post?gara=…): apre il post della partita, con i parziali della diretta se servono */
  async function openFromUrl() {
    const params = new URLSearchParams(location.search);
    const gara = params.get("gara");
    if (!gara) return;
    history.replaceState(null, "", location.pathname);
    const m = matches.find((x) => x.gara === gara);
    if (!m) return toast("Partita non ancora nel calendario: riprova tra qualche minuto", true);
    setMode("singolo");
    await selectMatch(m, { quiet: true });
    if (!m.played) {
      const live = await api("/api/fipav/live").catch(() => null);
      const l = live?.matches?.find((x) => x.id === gara);
      if (l?.status === "terminata" && l.sets.length) {
        post.sets = l.sets.map((s) => (post.lato === "casa" ? [s.home, s.away] : [s.away, s.home]));
        renderSets();
      }
    }
    goStep(3);
    toast("Post pronto: aggiungi la foto");
  }

  // ---------------------------------------------------------------------------
  // Avvio
  // ---------------------------------------------------------------------------

  (async function init() {
    config = await api("/api/post/config");
    config.squadre ||= [];
    config.sponsor ||= [];
    config.avversari ||= [];
    await addSquadreSerie();
    renderMatches();
    await Promise.all([
      document.fonts.load('65px "League Gothic"'),
      document.fonts.load('700 25px "Roboto"'),
      document.fonts.load('500 25px "Roboto"'),
      document.fonts.load('700 32px "Roboto Mono"'),
      document.fonts.load('500 14px "Inter"'),
    ]);
    // Font originali del template: si usano solo se presenti (installati sul PC o in public/fonts)
    const has = async (family) => (await document.fonts.load(`100px "${family}"`).catch(() => [])).length > 0;
    fonts.digits = (await has("Yearbook Solid")) ? "Yearbook Solid" : null;
    fonts.title = (await has("Paalalabas Condensed")) ? "Paalalabas Condensed" : null;
    const [template, strisce, sf, sm, logo] = await Promise.all([
      loadImage("/api/post/assets/template.png"),
      loadImage("/api/post/assets/strisce.png"),
      loadImage("/api/post/assets/sfondo-femminile.png"),
      loadImage("/api/post/assets/sfondo-maschile.png"),
      loadImage(VBSM_LOGO),
    ]);
    Object.assign(assets, { template, strisce, sfondi: { femminile: sf, maschile: sm } });
    vbsmLogo = logo;
    renderTeams();
    fillSponsorSelect();
    fillVbsmForm();
    renderSets();
    refreshOpponentLogo();
    $("#canvasHint").textContent = window.matchMedia("(hover: hover)").matches
      ? "Clicca su una parte del post per modificarla · trascina la foto per inquadrarla"
      : "Tocca una parte del post per modificarla";
    goStep(0);
    loadStorico().then(() => {
      renderMatches();
      renderWeek();
    });
    refreshPush();
    loadMatches(false).then(openFromUrl);
  })();

  return () => {
    for (const [target, event, handler, options] of listeners) target.removeEventListener(event, handler, options);
    cancelAnimationFrame(raf);
  };
}
