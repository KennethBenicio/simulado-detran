(function () {
  "use strict";

  const QUESTIONS = window.DETRAN_QUESTIONS || [];
  const MODULES = window.DETRAN_MODULES || {};
  const SIGNS = window.DETRAN_SIGNS || [];

  const Q_BY_ID = new Map();
  QUESTIONS.forEach((q) => Q_BY_ID.set(q.id, q));

  const SUBAREAS = [
    "Sinalização Vertical (Placas)",
    "Sinalização Horizontal e Semafórica",
    "Normas de Circulação e Vias",
    "Legislação, Infrações e Habilitação",
    "Direção Defensiva e Segurança",
    "Motos, Ciclistas e Vulneráveis",
    "Primeiros Socorros e Sinistros",
    "Mecânica e Manutenção Preventiva",
    "Meio Ambiente e Condução Sustentável"
  ];

  const LETTERS = ["A", "B", "C", "D"];
  const PASS_THRESHOLD = 70; // 70% = 21/30

  const STORAGE_STATE_KEY = "detran_prep_state_v1";
  const STORAGE_ACTIVE_KEY = "detran_prep_active_exam_v1";
  const STORAGE_THEME_KEY = "detran_prep_theme_v1";

  // App State
  let appState = loadAppState();
  let activeExam = loadActiveExam();
  let currentResultRecord = null;
  let currentReviewFilter = "wrong";
  let currentSignCategory = "all";
  let timerInterval = null;
  let timerPaused = false;

  function defaultState() {
    return {
      version: 1,
      history: [], // newest first
      qStats: {}   // { [qid]: { seen: number, right: number, wrong: number, lastWrong: boolean } }
    };
  }

  function loadAppState() {
    try {
      const raw = localStorage.getItem(STORAGE_STATE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return defaultState();
      parsed.history = Array.isArray(parsed.history) ? parsed.history : [];
      parsed.qStats = parsed.qStats && typeof parsed.qStats === "object" ? parsed.qStats : {};
      return parsed;
    } catch (_) {
      return defaultState();
    }
  }

  function saveAppState() {
    try {
      localStorage.setItem(STORAGE_STATE_KEY, JSON.stringify(appState));
    } catch (e) {
      console.error("Erro ao salvar estado:", e);
    }
  }

  function loadActiveExam() {
    try {
      const raw = localStorage.getItem(STORAGE_ACTIVE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function saveActiveExam() {
    try {
      if (activeExam) {
        localStorage.setItem(STORAGE_ACTIVE_KEY, JSON.stringify(activeExam));
      } else {
        localStorage.removeItem(STORAGE_ACTIVE_KEY);
      }
    } catch (_) {}
  }

  // Utilities
  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = a[i];
      a[i] = a[j];
      a[j] = tmp;
    }
    return a;
  }

  function formatTimeMMSS(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return String(m).padStart(2, "0") + ":" + String(r).padStart(2, "0");
  }

  function formatDurationHuman(sec) {
    const s = Math.max(1, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    if (m === 0) return r + "s";
    return m + "m " + String(r).padStart(2, "0") + "s";
  }

  function formatDateBR(iso) {
    try {
      const d = new Date(iso);
      return d.toLocaleDateString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      });
    } catch (_) {
      return iso;
    }
  }

  function normQuestionKey(q) {
    return q.q.toLowerCase().replace(/\s+/g, " ").trim();
  }

  // Smart question picker prioritizing unseen & previously wrong questions while avoiding duplicate statements
  function pickQuestionsFromPool(pool, count) {
    const ranked = shuffle(pool).sort((a, b) => {
      const sa = appState.qStats[a.id];
      const sb = appState.qStats[b.id];
      // Priority: unseen (0) -> lastWrong (1) -> seen fewer times
      const pa = !sa ? 0 : sa.lastWrong ? 1 : 2 + sa.seen;
      const pb = !sb ? 0 : sb.lastWrong ? 1 : 2 + sb.seen;
      return pa - pb;
    });

    const selected = [];
    const usedText = new Set();
    for (const q of ranked) {
      if (selected.length >= count) break;
      const key = normQuestionKey(q);
      if (usedText.has(key)) continue;
      usedText.add(key);
      selected.push(q);
    }
    // If deduping left us short (very rare), fill remaining
    if (selected.length < count) {
      const usedIds = new Set(selected.map((x) => x.id));
      for (const q of ranked) {
        if (selected.length >= count) break;
        if (!usedIds.has(q.id)) {
          usedIds.add(q.id);
          selected.push(q);
        }
      }
    }
    return shuffle(selected);
  }

  // Official 30-question exam generator balanced across the 4 official SENATRAN modules (8 + 6 + 10 + 6 = 30)
  function buildOfficial30Questions() {
    const quotas = [
      { mod: 1, count: 8 },
      { mod: 2, count: 6 },
      { mod: 3, count: 10 },
      { mod: 4, count: 6 }
    ];
    const chosen = [];
    const usedText = new Set();

    quotas.forEach(({ mod, count }) => {
      const modPool = QUESTIONS.filter((q) => q.m === mod);
      const picked = pickQuestionsFromPool(modPool, count + 5);
      let added = 0;
      for (const q of picked) {
        if (added >= count) break;
        const key = normQuestionKey(q);
        if (usedText.has(key)) continue;
        usedText.add(key);
        chosen.push(q);
        added++;
      }
    });

    return shuffle(chosen);
  }

  // Option representation:
  // index 0 = correct answer (q.c)
  // index 1 = q.w[0] (justification q.wj[0])
  // index 2 = q.w[1] (justification q.wj[1])
  // index 3 = q.w[2] (justification q.wj[2])
  function getOptionData(q, rawCode) {
    if (rawCode === 0) {
      return { isCorrect: true, text: q.c, whyWrong: null };
    }
    const wIdx = rawCode - 1;
    return {
      isCorrect: false,
      text: q.w[wIdx] || "",
      whyWrong: (q.wj && q.wj[wIdx]) || q.com
    };
  }

  function detectPlateTintClass(q, imgSrc) {
    const code = (q.placa || "").toUpperCase();
    // DEF-01 is already blue in PNG; SAU-10 has red cross on white square
    if (!/^(SAU|TNA|THC|TAR)-/.test(code)) return "";
    const en = q.q.toLowerCase();
    if (en.includes("placa azul") || en.includes("em azul")) return "tint-blue";
    if (en.includes("placa marrom") || code.startsWith("TNA-") || code.startsWith("THC-") || code.startsWith("TAR-")) return "tint-brown";
    if (en.includes("placa verde")) return "tint-green";
    if (code.startsWith("SAU-")) return "tint-blue";
    return "";
  }

  function renderPlateHTML(q, showOfficialNames) {
    if (!q.imgs || q.imgs.length === 0) return "";
    const figs = q.imgs
      .map((im) => {
        const tint = detectPlateTintClass(q, im.src);
        return `
          <div class="plate-fig ${tint}">
            <img src="${esc(im.src)}" alt="Placa de sinalização da questão" loading="eager" />
            ${im.label ? `<span class="plate-sublabel">${esc(im.label)}</span>` : ""}
          </div>
        `;
      })
      .join("");

    const auxHtml = q.paux
      ? `<div class="plate-aux-plaque">${esc(q.paux)}</div>`
      : "";

    const namesHtml =
      showOfficialNames && q.pnomes && q.pnomes.length
        ? `<div class="plate-sublabel">${esc(q.pnomes.join("  •  "))}</div>`
        : "";

    return `
      <div class="q-plate-imgs">${figs}</div>
      ${auxHtml}
      ${namesHtml}
    `;
  }

  // Theme handling
  function initTheme() {
    const saved = localStorage.getItem(STORAGE_THEME_KEY) || "dark";
    setTheme(saved);
    document.getElementById("themeToggle").addEventListener("click", () => {
      const curr = document.documentElement.getAttribute("data-theme") || "dark";
      setTheme(curr === "dark" ? "light" : "dark");
    });
  }

  function setTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(STORAGE_THEME_KEY, theme);
    const btn = document.getElementById("themeToggle");
    if (btn) btn.textContent = theme === "dark" ? "☀️" : "🌙";
  }

  // View Switching
  function showView(viewName) {
    stopTimer();
    document.querySelectorAll(".view").forEach((el) => el.classList.remove("active"));
    const target = document.getElementById("view-" + viewName);
    if (target) target.classList.add("active");

    const header = document.getElementById("mainHeader");
    if (viewName === "exam") {
      header.classList.add("hidden");
    } else {
      header.classList.remove("hidden");
    }

    document.querySelectorAll(".nav-tab").forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.view === viewName);
    });

    if (viewName === "home") renderHomeView();
    if (viewName === "stats") renderStatsView();
    if (viewName === "history") renderHistoryView();
    if (viewName === "signs") renderSignsCatalog();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // Modal Dialog
  function showModal(title, message, actions) {
    const overlay = document.getElementById("modalOverlay");
    document.getElementById("modalTitle").textContent = title;
    document.getElementById("modalMessage").textContent = message;
    const actBox = document.getElementById("modalActions");
    actBox.innerHTML = "";
    actions.forEach((act) => {
      const b = document.createElement("button");
      b.className = "btn " + (act.cls || "btn-secondary");
      b.textContent = act.label;
      b.addEventListener("click", () => {
        overlay.classList.add("hidden");
        if (act.onClick) act.onClick();
      });
      actBox.appendChild(b);
    });
    overlay.classList.remove("hidden");
  }

  // Aggregate Analytics calculations
  function computeAnalytics() {
    const subStats = {};
    SUBAREAS.forEach((s) => {
      subStats[s] = { name: s, right: 0, wrong: 0, total: 0, totalBank: 0 };
    });
    const modStats = {};
    Object.keys(MODULES).forEach((m) => {
      modStats[m] = { id: Number(m), name: MODULES[m], right: 0, wrong: 0, total: 0, totalBank: 0 };
    });

    let seenUnique = 0;
    const pendingErrorIds = [];

    QUESTIONS.forEach((q) => {
      if (subStats[q.s]) subStats[q.s].totalBank++;
      if (modStats[q.m]) modStats[q.m].totalBank++;

      const st = appState.qStats[q.id];
      if (st && st.seen > 0) {
        seenUnique++;
        if (subStats[q.s]) {
          subStats[q.s].right += st.right || 0;
          subStats[q.s].wrong += st.wrong || 0;
          subStats[q.s].total += (st.right || 0) + (st.wrong || 0);
        }
        if (modStats[q.m]) {
          modStats[q.m].right += st.right || 0;
          modStats[q.m].wrong += st.wrong || 0;
          modStats[q.m].total += (st.right || 0) + (st.wrong || 0);
        }
        if (st.lastWrong) {
          pendingErrorIds.push(q.id);
        }
      }
    });

    const subList = Object.values(subStats).map((x) => ({
      ...x,
      pct: x.total > 0 ? (100 * x.right) / x.total : null
    }));

    const modList = Object.values(modStats).map((x) => ({
      ...x,
      pct: x.total > 0 ? (100 * x.right) / x.total : null
    }));

    const answeredSubs = subList.filter((x) => x.total > 0);
    const weakSubs = answeredSubs
      .filter((x) => x.wrong > 0)
      .sort((a, b) => a.pct - b.pct || b.wrong - a.wrong);

    const strongSubs = answeredSubs
      .filter((x) => x.right > 0 && x.pct >= 70)
      .sort((a, b) => b.pct - a.pct || b.right - a.right);

    const officialExams = appState.history.filter((h) => h.mode === "official");
    const allExams = appState.history;

    const avgPct =
      allExams.length > 0
        ? allExams.reduce((acc, h) => acc + h.pct, 0) / allExams.length
        : null;

    const officialPassCount = officialExams.filter((h) => h.passed).length;

    return {
      seenUnique,
      pendingErrorIds,
      subList,
      modList,
      weakSubs,
      strongSubs,
      officialExams,
      allExams,
      avgPct,
      officialPassCount
    };
  }

  // Populate custom filter dropdown once
  function populateCustomDropdown() {
    const sel = document.getElementById("selCustomFilter");
    const subCounts = {};
    const modCounts = {};
    QUESTIONS.forEach((q) => {
      subCounts[q.s] = (subCounts[q.s] || 0) + 1;
      modCounts[q.m] = (modCounts[q.m] || 0) + 1;
    });

    let html = `<option value="all">Todas as Matérias do Banco (1.500 questões)</option>`;
    html += `<optgroup label="Por Matéria Específica (9 Áreas)">`;
    SUBAREAS.forEach((s) => {
      html += `<option value="sub:${esc(s)}">${esc(s)} (${subCounts[s] || 0})</option>`;
    });
    html += `</optgroup>`;
    html += `<optgroup label="Por Módulo Oficial SENATRAN">`;
    Object.keys(MODULES).forEach((m) => {
      html += `<option value="mod:${m}">${esc(MODULES[m])} (${modCounts[m] || 0})</option>`;
    });
    html += `</optgroup>`;
    sel.innerHTML = html;
  }

  // Render Home View
  function renderHomeView() {
    const an = computeAnalytics();

    // Resume Banner
    const resumeBanner = document.getElementById("resumeBanner");
    if (activeExam && activeExam.items && activeExam.items.length > 0) {
      const ansCount = activeExam.items.filter((i) => i.chosenIdx !== null).length;
      document.getElementById("resumeTitle").textContent = `${activeExam.modeLabel} em andamento`;
      document.getElementById("resumeMeta").textContent = `${ansCount} de ${activeExam.items.length} respondidas • Tempo restante: ${formatTimeMMSS(activeExam.remainingSec)}`;
      resumeBanner.classList.remove("hidden");
    } else {
      resumeBanner.classList.add("hidden");
    }

    // Quick Stats box inside Hero
    const qsBox = document.getElementById("homeQuickStats");
    const lastExam = an.allExams[0];
    const weakest = an.weakSubs[0];
    const strongest = an.strongSubs[0];

    qsBox.innerHTML = `
      <div>
        <h4 style="margin-bottom:10px;font-size:0.95rem;">Seu Resumo Rápido</h4>
        <div class="qs-grid">
          <div class="qs-box">
            <strong>${an.allExams.length}</strong>
            <span>Provas feitas</span>
          </div>
          <div class="qs-box">
            <strong style="color:${an.avgPct === null ? "var(--text)" : an.avgPct >= 70 ? "var(--success)" : "var(--warning)"}">
              ${an.avgPct === null ? "—" : an.avgPct.toFixed(0) + "%"}
            </strong>
            <span>Média de acerto</span>
          </div>
          <div class="qs-box">
            <strong>${an.seenUnique} / ${QUESTIONS.length}</strong>
            <span>Questões vistas</span>
          </div>
          <div class="qs-box">
            <strong style="color:${an.pendingErrorIds.length > 0 ? "var(--danger)" : "var(--success)"}">
              ${an.pendingErrorIds.length}
            </strong>
            <span>Erros pendentes</span>
          </div>
        </div>
      </div>
      <div style="font-size:0.84rem;color:var(--text-muted);border-top:1px solid var(--border);padding-top:10px;">
        ${
          lastExam
            ? `<div>Último resultado: <strong>${lastExam.correct}/${lastExam.total} (${lastExam.pct.toFixed(0)}%)</strong> — <span style="color:${lastExam.passed ? "var(--success)" : "var(--danger)"};font-weight:700;">${lastExam.passed ? "Aprovado" : "Abaixo de 70%"}</span></div>`
            : `<div>Faça seu primeiro simulado para destravar o diagnóstico automático de pontos fortes e fracos.</div>`
        }
        ${weakest ? `<div style="margin-top:4px;">Maior atenção: <strong class="text-danger">${esc(weakest.name)} (${weakest.pct.toFixed(0)}%)</strong></div>` : ""}
        ${strongest ? `<div style="margin-top:2px;">Ponto mais forte: <strong class="text-success">${esc(strongest.name)} (${strongest.pct.toFixed(0)}%)</strong></div>` : ""}
      </div>
    `;

    // Badges on directed modes
    const errBtn = document.getElementById("btnStartErrorReview");
    document.getElementById("badgeErrorCount").textContent = `${an.pendingErrorIds.length} pendente${an.pendingErrorIds.length === 1 ? "" : "s"}`;
    errBtn.disabled = an.pendingErrorIds.length === 0;
    errBtn.textContent = an.pendingErrorIds.length > 0
      ? `Revisar ${Math.min(30, an.pendingErrorIds.length)} Questões Erradas`
      : "Nenhum erro pendente!";

    const weakBadge = document.getElementById("badgeWeakArea");
    const weakBtn = document.getElementById("btnStartWeakAreas");
    if (an.weakSubs.length > 0) {
      weakBadge.textContent = `${an.weakSubs[0].pct.toFixed(0)}% na área mais crítica`;
      weakBtn.disabled = false;
    } else {
      weakBadge.textContent = "Faça 1 simulado primeiro";
      weakBtn.disabled = true;
    }
  }

  // Starting Exams
  function startNewExam({ questionsList, mode, modeLabel, durationMinutes, instantFeedback }) {
    if (!questionsList || questionsList.length === 0) return;

    const doCreate = () => {
      const items = questionsList.map((q) => ({
        qid: q.id,
        optsOrder: shuffle([0, 1, 2, 3]),
        chosenIdx: null, // 0..3 index into optsOrder
        flagged: false,
        locked: false
      }));

      const totalSec = durationMinutes * 60;
      activeExam = {
        id: "ex_" + Date.now(),
        startedAt: new Date().toISOString(),
        mode,
        modeLabel,
        instantFeedback: Boolean(instantFeedback),
        totalDurationSec: totalSec,
        remainingSec: totalSec,
        elapsedSec: 0,
        currentIndex: 0,
        items
      };
      saveActiveExam();
      openActiveExamUI();
    };

    if (activeExam && activeExam.items && activeExam.items.length > 0) {
      showModal(
        "Substituir prova em andamento?",
        `Você tem um "${activeExam.modeLabel}" salvo na questão ${activeExam.currentIndex + 1}. Deseja descartá-lo e iniciar uma nova prova?`,
        [
          { label: "Cancelar", cls: "btn-ghost" },
          { label: "Continuar prova salva", cls: "btn-secondary", onClick: () => openActiveExamUI() },
          { label: "Iniciar nova", cls: "btn-primary", onClick: doCreate }
        ]
      );
    } else {
      doCreate();
    }
  }

  function openActiveExamUI() {
    if (!activeExam) return;
    timerPaused = false;
    showView("exam");
    document.getElementById("examModeLabel").textContent = activeExam.modeLabel;
    renderCurrentExamQuestion();
    startTimer();
  }

  function startTimer() {
    stopTimer();
    updateTimerUI();
    timerInterval = setInterval(() => {
      if (!activeExam || timerPaused) return;
      activeExam.remainingSec = Math.max(0, activeExam.remainingSec - 1);
      activeExam.elapsedSec = (activeExam.elapsedSec || 0) + 1;
      updateTimerUI();
      if (activeExam.elapsedSec % 5 === 0) {
        saveActiveExam();
      }
      if (activeExam.remainingSec <= 0) {
        stopTimer();
        finalizeActiveExam(true);
      }
    }, 1000);
  }

  function stopTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
  }

  function updateTimerUI() {
    if (!activeExam) return;
    const disp = document.getElementById("examTimerDisplay");
    const box = document.getElementById("examTimerBox");
    const pauseBtn = document.getElementById("btnPauseTimer");
    disp.textContent = timerPaused ? "PAUSADO" : formatTimeMMSS(activeExam.remainingSec);
    pauseBtn.textContent = timerPaused ? "▶" : "⏸";

    box.classList.remove("warn", "critical");
    if (activeExam.remainingSec <= 180) {
      box.classList.add("critical");
    } else if (activeExam.remainingSec <= 600) {
      box.classList.add("warn");
    }
  }

  function renderCurrentExamQuestion() {
    if (!activeExam) return;
    const idx = activeExam.currentIndex;
    const total = activeExam.items.length;
    const item = activeExam.items[idx];
    const q = Q_BY_ID.get(item.qid);
    if (!q) return;

    const answeredCount = activeExam.items.filter((it) => it.chosenIdx !== null).length;
    document.getElementById("examProgressText").textContent = `Questão ${idx + 1} de ${total}`;
    document.getElementById("examProgressBarFill").style.width = `${((idx + 1) / total) * 100}%`;
    document.getElementById("navAnsweredCount").textContent = `${answeredCount}/${total} respondidas`;

    document.getElementById("qCurrentNumberBadge").textContent = `Questão ${String(idx + 1).padStart(2, "0")}`;
    document.getElementById("qSubareaBadge").textContent = q.s;
    document.getElementById("qDiffBadge").textContent = q.d;

    const flagBtn = document.getElementById("btnToggleFlag");
    flagBtn.classList.toggle("flagged", Boolean(item.flagged));
    flagBtn.textContent = item.flagged ? "⚑ Marcada com dúvida" : "⚑ Marcar dúvida";

    // Plate image (without revealing official code/name during exam!)
    const plateBox = document.getElementById("qPlateContainer");
    if (q.imgs && q.imgs.length > 0) {
      plateBox.innerHTML = renderPlateHTML(q, false);
      plateBox.classList.remove("hidden");
    } else {
      plateBox.innerHTML = "";
      plateBox.classList.add("hidden");
    }

    document.getElementById("qStatementText").textContent = q.q;

    // Options
    const optList = document.getElementById("qOptionsList");
    optList.innerHTML = "";
    const showInstant = activeExam.instantFeedback && item.chosenIdx !== null;

    item.optsOrder.forEach((rawCode, optIdx) => {
      const optData = getOptionData(q, rawCode);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "option-btn";

      if (showInstant) {
        btn.classList.add("locked");
        if (optData.isCorrect) btn.classList.add("is-correct");
        else if (item.chosenIdx === optIdx) btn.classList.add("is-wrong");
      } else if (item.chosenIdx === optIdx) {
        btn.classList.add("selected");
      }

      btn.innerHTML = `
        <span class="option-letter">${LETTERS[optIdx]}</span>
        <span>${esc(optData.text)}</span>
      `;
      btn.addEventListener("click", () => selectOption(optIdx));
      optList.appendChild(btn);
    });

    // Instant Feedback Box (if study mode)
    const fbBox = document.getElementById("instantFeedbackBox");
    if (showInstant) {
      const chosenRaw = item.optsOrder[item.chosenIdx];
      const chosenData = getOptionData(q, chosenRaw);
      if (chosenData.isCorrect) {
        fbBox.innerHTML = `
          <div style="color:var(--success);font-weight:700;margin-bottom:4px;">✓ Resposta Correta!</div>
          <div>${esc(q.com)}</div>
        `;
      } else {
        fbBox.innerHTML = `
          <div style="color:var(--danger);font-weight:700;margin-bottom:4px;">✗ Por que sua escolha está errada:</div>
          <div style="margin-bottom:8px;">${esc(chosenData.whyWrong)}</div>
          <div style="color:var(--accent);font-weight:700;margin-bottom:2px;">Fundamentação Oficial (CTB):</div>
          <div>${esc(q.com)}</div>
        `;
      }
      fbBox.classList.remove("hidden");
    } else {
      fbBox.innerHTML = "";
      fbBox.classList.add("hidden");
    }

    // Footer buttons
    document.getElementById("btnPrevQ").disabled = idx === 0;
    const nextBtn = document.getElementById("btnNextQ");
    if (idx === total - 1) {
      nextBtn.textContent = "Finalizar Prova ✓";
    } else {
      nextBtn.textContent = "Próxima →";
    }

    // Grid Map
    const grid = document.getElementById("qGridMap");
    grid.innerHTML = "";
    activeExam.items.forEach((it, i) => {
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "map-cell";
      if (it.chosenIdx !== null) cell.classList.add("answered");
      if (it.flagged) cell.classList.add("flagged");
      if (i === idx) cell.classList.add("current");
      cell.textContent = i + 1;
      cell.addEventListener("click", () => {
        activeExam.currentIndex = i;
        saveActiveExam();
        renderCurrentExamQuestion();
      });
      grid.appendChild(cell);
    });
  }

  function selectOption(optIdx) {
    if (!activeExam || timerPaused) return;
    const item = activeExam.items[activeExam.currentIndex];
    if (activeExam.instantFeedback && item.chosenIdx !== null) return;
    item.chosenIdx = optIdx;
    saveActiveExam();
    renderCurrentExamQuestion();
  }

  function requestFinishExam() {
    if (!activeExam) return;
    const blankCount = activeExam.items.filter((i) => i.chosenIdx === null).length;
    const flaggedCount = activeExam.items.filter((i) => i.flagged).length;

    if (blankCount > 0 || flaggedCount > 0) {
      let msg = "";
      if (blankCount > 0) msg += `Você ainda tem ${blankCount} questão(ões) em branco (que contarão como erro). `;
      if (flaggedCount > 0) msg += `Há ${flaggedCount} questão(ões) marcada(s) com dúvida. `;
      msg += "Deseja finalizar e corrigir a prova agora?";

      showModal("Finalizar prova?", msg, [
        { label: "Voltar e revisar", cls: "btn-secondary" },
        { label: "Finalizar agora", cls: "btn-primary", onClick: () => finalizeActiveExam(false) }
      ]);
    } else {
      finalizeActiveExam(false);
    }
  }

  function finalizeActiveExam(autoTimeUp) {
    if (!activeExam) return;
    stopTimer();

    let correct = 0;
    let wrong = 0;
    let blank = 0;

    activeExam.items.forEach((it) => {
      const q = Q_BY_ID.get(it.qid);
      if (!q) return;
      if (!appState.qStats[q.id]) {
        appState.qStats[q.id] = { seen: 0, right: 0, wrong: 0, lastWrong: false };
      }
      const st = appState.qStats[q.id];
      st.seen++;

      if (it.chosenIdx === null) {
        blank++;
        st.wrong++;
        st.lastWrong = true;
      } else {
        const rawCode = it.optsOrder[it.chosenIdx];
        if (rawCode === 0) {
          correct++;
          st.right++;
          st.lastWrong = false; // Mastered! Leaves error notebook
        } else {
          wrong++;
          st.wrong++;
          st.lastWrong = true;
        }
      }
    });

    const total = activeExam.items.length;
    const pct = total > 0 ? (100 * correct) / total : 0;
    const minRequired = Math.ceil((PASS_THRESHOLD / 100) * total);
    const passed = correct >= minRequired;

    const record = {
      id: activeExam.id,
      date: new Date().toISOString(),
      mode: activeExam.mode,
      modeLabel: activeExam.modeLabel,
      autoTimeUp: Boolean(autoTimeUp),
      total,
      correct,
      wrong,
      blank,
      pct,
      minRequired,
      passed,
      durationSec: Math.max(1, activeExam.elapsedSec || (activeExam.totalDurationSec - activeExam.remainingSec)),
      items: activeExam.items.map((it) => ({
        qid: it.qid,
        optsOrder: it.optsOrder,
        chosenIdx: it.chosenIdx
      }))
    };

    appState.history.unshift(record);
    saveAppState();

    activeExam = null;
    saveActiveExam();

    openResultView(record);
  }

  // Render Result & Detailed Error Explanations
  function openResultView(record) {
    currentResultRecord = record;
    const totalErrors = record.wrong + record.blank;
    currentReviewFilter = totalErrors > 0 ? "wrong" : "all";

    showView("result");

    const summaryCard = document.getElementById("resultSummaryCard");
    const statusCls = record.passed ? "pass" : "fail";
    const statusText = record.passed
      ? `✓ APROVADO! (Atingiu ≥ ${PASS_THRESHOLD}%)`
      : `✗ REPROVADO (Meta: ${record.minRequired}/${record.total} — ${PASS_THRESHOLD}%)`;

    const wrongQIdsInThisExam = record.items
      .filter((it) => it.chosenIdx === null || it.optsOrder[it.chosenIdx] !== 0)
      .map((it) => it.qid);

    summaryCard.innerHTML = `
      <div>
        <span class="result-status-tag ${statusCls}">${statusText}</span>
        <h2>${esc(record.modeLabel)} ${record.autoTimeUp ? "(Tempo Esgotado)" : ""}</h2>
        <p class="muted">Realizado em ${esc(formatDateBR(record.date))}</p>
        <div class="result-metrics">
          <div class="rm-box">
            <strong style="color:${record.passed ? "var(--success)" : "var(--danger)"}">${record.correct} / ${record.total}</strong>
            <span>Acertos (mín. ${record.minRequired})</span>
          </div>
          <div class="rm-box">
            <strong style="color:${record.passed ? "var(--success)" : "var(--danger)"}">${record.pct.toFixed(1)}%</strong>
            <span>Aproveitamento</span>
          </div>
          <div class="rm-box">
            <strong class="text-danger">${record.wrong}</strong>
            <span>Respostas erradas</span>
          </div>
          <div class="rm-box">
            <strong>${record.blank}</strong>
            <span>Em branco</span>
          </div>
          <div class="rm-box">
            <strong>${formatDurationHuman(record.durationSec)}</strong>
            <span>Tempo de prova</span>
          </div>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:10px;min-width:230px;">
        <button class="btn btn-primary" id="btnResultNewOfficial">▶ Novo Simulado Oficial</button>
        ${
          wrongQIdsInThisExam.length > 0
            ? `<button class="btn btn-secondary" id="btnRetryThisExamErrors">↻ Refazer as ${wrongQIdsInThisExam.length} que errei agora</button>`
            : ""
        }
        <button class="btn btn-ghost" id="btnResultGoStats">Ver Evolução &amp; Áreas</button>
      </div>
    `;

    document.getElementById("btnResultNewOfficial").addEventListener("click", () => {
      startNewExam({
        questionsList: buildOfficial30Questions(),
        mode: "official",
        modeLabel: "Simulado Oficial DETRAN",
        durationMinutes: 60,
        instantFeedback: false
      });
    });

    const retryBtn = document.getElementById("btnRetryThisExamErrors");
    if (retryBtn) {
      retryBtn.addEventListener("click", () => {
        const qs = wrongQIdsInThisExam.map((id) => Q_BY_ID.get(id)).filter(Boolean);
        startNewExam({
          questionsList: shuffle(qs),
          mode: "review_errors",
          modeLabel: "Revisão dos Erros da Prova",
          durationMinutes: Math.max(15, qs.length * 2),
          instantFeedback: true
        });
      });
    }

    document.getElementById("btnResultGoStats").addEventListener("click", () => showView("stats"));

    // Per-area breakdown in this exam
    const areaMap = {};
    record.items.forEach((it) => {
      const q = Q_BY_ID.get(it.qid);
      if (!q) return;
      if (!areaMap[q.s]) areaMap[q.s] = { name: q.s, right: 0, total: 0 };
      areaMap[q.s].total++;
      if (it.chosenIdx !== null && it.optsOrder[it.chosenIdx] === 0) {
        areaMap[q.s].right++;
      }
    });

    const areaRows = Object.values(areaMap)
      .sort((a, b) => a.right / a.total - b.right / b.total)
      .map((a) => {
        const p = (100 * a.right) / a.total;
        const col = p >= 80 ? "var(--success)" : p >= 70 ? "var(--warning)" : "var(--danger)";
        return `
          <div class="area-row">
            <div class="area-row-top">
              <span class="area-title">${esc(a.name)}</span>
              <span class="area-stats-txt"><strong style="color:${col}">${a.right}/${a.total}</strong> (${p.toFixed(0)}%)</span>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${p}%;background:${col}"></div></div>
          </div>
        `;
      })
      .join("");

    document.getElementById("resultAreasBreakdown").innerHTML = `
      <h3 style="margin-bottom:12px;">Desempenho por Matéria Nesta Prova</h3>
      <div class="two-col-grid">${areaRows}</div>
    `;

    // Filter pills counts
    document.getElementById("pillFilterWrong").textContent = `Erradas / Em branco (${totalErrors})`;
    document.getElementById("pillFilterAll").textContent = `Todas (${record.total})`;
    document.getElementById("pillFilterCorrect").textContent = `Corretas (${record.correct})`;

    updateReviewFilterPills();
    renderReviewQuestionsList();
  }

  function updateReviewFilterPills() {
    document.querySelectorAll("#reviewFilterPills .filter-pill").forEach((b) => {
      b.classList.toggle("active", b.dataset.rfilter === currentReviewFilter);
    });
  }

  function renderReviewQuestionsList() {
    if (!currentResultRecord) return;
    const container = document.getElementById("reviewQuestionsList");
    const cardsHtml = [];

    currentResultRecord.items.forEach((it, idx) => {
      const q = Q_BY_ID.get(it.qid);
      if (!q) return;

      const isBlank = it.chosenIdx === null;
      const chosenRaw = isBlank ? null : it.optsOrder[it.chosenIdx];
      const isCorrect = chosenRaw === 0;

      if (currentReviewFilter === "wrong" && isCorrect) return;
      if (currentReviewFilter === "correct" && !isCorrect) return;

      const statusBadge = isCorrect
        ? `<span class="rev-status ok">✓ Você acertou</span>`
        : isBlank
        ? `<span class="rev-status blank">⚠ Não respondida (conta como erro)</span>`
        : `<span class="rev-status err">✗ Você errou</span>`;

      const plateHtml =
        q.imgs && q.imgs.length > 0
          ? `<div class="q-plate-box">${renderPlateHTML(q, true)}</div>`
          : "";

      const optsHtml = it.optsOrder
        .map((rawCode, optIdx) => {
          const od = getOptionData(q, rawCode);
          let cls = "rev-opt";
          let tag = "";
          if (od.isCorrect) {
            cls += " opt-correct";
            tag = `<span class="rev-opt-tag tag-corr">${isCorrect && it.chosenIdx === optIdx ? "✓ Sua resposta (Correta)" : "✓ Resposta Correta"}</span>`;
          } else if (it.chosenIdx === optIdx) {
            cls += " opt-user-wrong";
            tag = `<span class="rev-opt-tag tag-uerr">✗ Sua resposta</span>`;
          }
          return `
            <div class="${cls}">
              <div><strong>${LETTERS[optIdx]})</strong> ${esc(od.text)}</div>
              ${tag}
            </div>
          `;
        })
        .join("");

      // Specific justification for why the user's wrong choice is wrong!
      let whyWrongBox = "";
      if (!isCorrect) {
        if (isBlank) {
          whyWrongBox = `
            <div class="just-box just-why-wrong">
              <strong>Por que foi contabilizada como erro:</strong>
              Você deixou esta questão em branco. Na prova teórica do DETRAN, questões sem resposta não pontuam — lembre-se de nunca entregar questões em branco!
            </div>
          `;
        } else {
          const chosenData = getOptionData(q, chosenRaw);
          whyWrongBox = `
            <div class="just-box just-why-wrong">
              <strong>Por que a alternativa ${LETTERS[it.chosenIdx]} (que você marcou) está errada:</strong>
              ${esc(chosenData.whyWrong)}
            </div>
          `;
        }
      }

      // Other incorrect options collapsible
      const otherWrongItems = it.optsOrder
        .map((rawCode, optIdx) => ({ rawCode, optIdx, od: getOptionData(q, rawCode) }))
        .filter((x) => !x.od.isCorrect && x.optIdx !== it.chosenIdx)
        .map((x) => `<li><strong>Alternativa ${LETTERS[x.optIdx]} (${esc(x.od.text)}):</strong> ${esc(x.od.whyWrong)}</li>`)
        .join("");

      const otherDetails = otherWrongItems
        ? `
          <details class="other-distractors">
            <summary>Ver motivo pelo qual as demais alternativas incorretas também estão erradas</summary>
            <ul>${otherWrongItems}</ul>
          </details>
        `
        : "";

      cardsHtml.push(`
        <article class="review-card ${isCorrect ? "correct-card" : "wrong-card"}">
          <div class="rev-top">
            <span class="q-num-badge">Questão ${String(idx + 1).padStart(2, "0")}</span>
            ${statusBadge}
            <span class="q-subarea-badge">${esc(q.s)}</span>
            <span class="q-diff-badge">${esc(q.d)}</span>
            <span class="rev-ref">Banco Oficial: Parte ${q.p} • Mód. ${q.m} • #${q.n}</span>
          </div>
          ${plateHtml}
          <h4 class="q-statement">${esc(q.q)}</h4>
          <div class="rev-options">${optsHtml}</div>
          ${whyWrongBox}
          <div class="just-box just-official">
            <strong>Fundamentação Oficial (Banco Nacional SENATRAN / CTB):</strong>
            ${esc(q.com)}
          </div>
          ${otherDetails}
        </article>
      `);
    });

    container.innerHTML =
      cardsHtml.length > 0
        ? cardsHtml.join("")
        : `<div class="card"><p class="muted">Nenhuma questão encontrada para este filtro.</p></div>`;
  }

  // VIEW 2: STATS, EVOLUTION CHART & WEAK/STRONG AREAS
  function renderStatsView() {
    const an = computeAnalytics();

    // KPIs
    const officialTotal = an.officialExams.length;
    const passRate = officialTotal > 0 ? `${Math.round((100 * an.officialPassCount) / officialTotal)}%` : "—";
    const avgTimeOfficial =
      officialTotal > 0
        ? formatDurationHuman(an.officialExams.reduce((acc, x) => acc + x.durationSec, 0) / officialTotal)
        : "—";

    document.getElementById("statsKpis").innerHTML = `
      <div class="kpi-card">
        <strong>${an.allExams.length}</strong>
        <span>Total de Provas/Treinos</span>
      </div>
      <div class="kpi-card">
        <strong style="color:${an.avgPct !== null && an.avgPct >= 70 ? "var(--success)" : "var(--text)"}">
          ${an.avgPct !== null ? an.avgPct.toFixed(1) + "%" : "—"}
        </strong>
        <span>Aproveitamento Médio</span>
      </div>
      <div class="kpi-card">
        <strong style="color:var(--success)">${passRate}</strong>
        <span>Aprovação em Simulados (${an.officialPassCount}/${officialTotal})</span>
      </div>
      <div class="kpi-card">
        <strong>${avgTimeOfficial}</strong>
        <span>Tempo Médio (Simulado 30q)</span>
      </div>
      <div class="kpi-card">
        <strong>${((100 * an.seenUnique) / QUESTIONS.length).toFixed(1)}%</strong>
        <span>Cobertura do Banco (${an.seenUnique}/${QUESTIONS.length})</span>
      </div>
    `;

    renderEvolutionChart(an);

    // Weak Areas
    const weakBox = document.getElementById("weakAreasList");
    if (an.weakSubs.length === 0) {
      weakBox.innerHTML = `<p class="muted">Nenhum erro registrado ainda. Realize um simulado para identificar seus pontos de melhoria.</p>`;
    } else {
      weakBox.innerHTML = an.weakSubs
        .slice(0, 4)
        .map((a) => {
          const col = a.pct < 70 ? "var(--danger)" : "var(--warning)";
          return `
            <div class="area-row">
              <div class="area-row-top">
                <span class="area-title">${esc(a.name)}</span>
                <button class="btn btn-secondary btn-sm" data-practice-sub="${esc(a.name)}">Treinar área →</button>
              </div>
              <div class="area-row-top" style="margin-bottom:6px;">
                <span class="area-stats-txt"><strong style="color:${col}">${a.pct.toFixed(1)}% de acerto</strong> (${a.right} certas • ${a.wrong} erradas)</span>
                <span class="area-stats-txt">${a.pct < 70 ? "Abaixo da meta de 70%" : "Atenção aos erros"}</span>
              </div>
              <div class="bar-track"><div class="bar-fill" style="width:${a.pct}%;background:${col}"></div></div>
            </div>
          `;
        })
        .join("");
    }

    // Strong Areas
    const strongBox = document.getElementById("strongAreasList");
    if (an.strongSubs.length === 0) {
      strongBox.innerHTML = `<p class="muted">À medida que você atingir 70% ou mais nas matérias, suas áreas mais fortes aparecerão aqui.</p>`;
    } else {
      strongBox.innerHTML = an.strongSubs
        .slice(0, 4)
        .map((a) => `
          <div class="area-row">
            <div class="area-row-top">
              <span class="area-title">${esc(a.name)}</span>
              <span class="area-stats-txt"><strong class="text-success">${a.pct.toFixed(1)}%</strong> (${a.right}/${a.total})</span>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${a.pct}%;background:var(--success)"></div></div>
          </div>
        `)
        .join("");
    }

    // Complete 9 subareas table
    document.getElementById("allSubareasTable").innerHTML = an.subList
      .map((a) => {
        const hasData = a.total > 0;
        const p = hasData ? a.pct : 0;
        const col = !hasData ? "var(--border)" : p >= 80 ? "var(--success)" : p >= 70 ? "var(--warning)" : "var(--danger)";
        return `
          <div class="area-row">
            <div class="area-row-top">
              <div>
                <span class="area-title">${esc(a.name)}</span>
                <span class="muted" style="margin-left:8px;">(${a.totalBank} questões no banco)</span>
              </div>
              <div style="display:flex;align-items:center;gap:12px;">
                <span class="area-stats-txt">
                  ${hasData ? `<strong style="color:${col}">${p.toFixed(1)}%</strong> (${a.right} acertos / ${a.wrong} erros)` : "Ainda não praticada"}
                </span>
                <button class="btn btn-secondary btn-sm" data-practice-sub="${esc(a.name)}">Praticar</button>
              </div>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${p}%;background:${col}"></div></div>
          </div>
        `;
      })
      .join("");

    // 4 Official Modules table
    document.getElementById("allModulesTable").innerHTML = an.modList
      .map((m) => {
        const hasData = m.total > 0;
        const p = hasData ? m.pct : 0;
        const col = !hasData ? "var(--border)" : p >= 80 ? "var(--success)" : p >= 70 ? "var(--warning)" : "var(--danger)";
        return `
          <div class="area-row">
            <div class="area-row-top">
              <div>
                <span class="area-title">${esc(m.name)}</span>
                <span class="muted" style="margin-left:8px;">(${m.totalBank} questões)</span>
              </div>
              <div style="display:flex;align-items:center;gap:12px;">
                <span class="area-stats-txt">
                  ${hasData ? `<strong style="color:${col}">${p.toFixed(1)}%</strong> (${m.right} acertos / ${m.wrong} erros)` : "Ainda não praticado"}
                </span>
                <button class="btn btn-secondary btn-sm" data-practice-mod="${m.id}">Praticar</button>
              </div>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${p}%;background:${col}"></div></div>
          </div>
        `;
      })
      .join("");

    // Attach quick practice handlers
    document.querySelectorAll("[data-practice-sub]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sub = btn.getAttribute("data-practice-sub");
        const pool = QUESTIONS.filter((q) => q.s === sub);
        const picked = pickQuestionsFromPool(pool, Math.min(15, pool.length));
        startNewExam({
          questionsList: picked,
          mode: "custom",
          modeLabel: `Treino: ${sub}`,
          durationMinutes: 30,
          instantFeedback: true
        });
      });
    });

    document.querySelectorAll("[data-practice-mod]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const modId = Number(btn.getAttribute("data-practice-mod"));
        const pool = QUESTIONS.filter((q) => q.m === modId);
        const picked = pickQuestionsFromPool(pool, Math.min(20, pool.length));
        startNewExam({
          questionsList: picked,
          mode: "custom",
          modeLabel: MODULES[modId],
          durationMinutes: 40,
          instantFeedback: false
        });
      });
    });
  }

  function renderEvolutionChart(an) {
    const onlyOfficial = document.getElementById("chkOnlyOfficialChart").checked;
    const box = document.getElementById("evolutionChartBox");
    const source = onlyOfficial ? an.officialExams : an.allExams;
    const points = source.slice(0, 25).reverse(); // chronological left-to-right (last 25)

    if (points.length === 0) {
      box.innerHTML = `<p class="muted" style="padding:36px 0;text-align:center;">Conclua pelo menos 1 simulado para visualizar seu gráfico de evolução.</p>`;
      return;
    }

    const W = Math.max(640, points.length * 52 + 90);
    const H = 235;
    const padL = 48;
    const padR = 26;
    const padT = 22;
    const padB = 42;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const yFor = (pct) => padT + plotH - (Math.max(0, Math.min(100, pct)) / 100) * plotH;
    const xFor = (i) =>
      points.length === 1
        ? padL + plotW / 2
        : padL + (i / (points.length - 1)) * plotW;

    const y70 = yFor(70);
    const polyPts = points.map((p, i) => `${xFor(i).toFixed(1)},${yFor(p.pct).toFixed(1)}`).join(" ");

    const gridLines = [0, 25, 50, 70, 100]
      .map((val) => {
        const y = yFor(val).toFixed(1);
        const is70 = val === 70;
        return `
          <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}"
            stroke="${is70 ? "var(--success)" : "var(--border)"}"
            stroke-width="${is70 ? "2" : "1"}"
            stroke-dasharray="${is70 ? "6 4" : "none"}" />
          <text x="${padL - 8}" y="${Number(y) + 4}" text-anchor="end"
            fill="${is70 ? "var(--success)" : "var(--text-muted)"}"
            font-size="11" font-weight="${is70 ? "700" : "400"}">${val}%</text>
        `;
      })
      .join("");

    const circles = points
      .map((p, i) => {
        const cx = xFor(i).toFixed(1);
        const cy = yFor(p.pct).toFixed(1);
        const col = p.passed ? "var(--success)" : "var(--danger)";
        const shortDate = p.date ? new Date(p.date).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) : `#${i + 1}`;
        return `
          <g>
            <circle cx="${cx}" cy="${cy}" r="5.5" fill="${col}" stroke="var(--bg-card)" stroke-width="2">
              <title>${esc(p.modeLabel)} (${shortDate}): ${p.correct}/${p.total} (${p.pct.toFixed(1)}%)</title>
            </circle>
            <text x="${cx}" y="${Number(cy) - 10}" text-anchor="middle" fill="var(--text)" font-size="11" font-weight="700">${p.pct.toFixed(0)}%</text>
            <text x="${cx}" y="${H - 14}" text-anchor="middle" fill="var(--text-muted)" font-size="10">${shortDate}</text>
          </g>
        `;
      })
      .join("");

    box.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="Gráfico de evolução das notas">
        ${gridLines}
        ${points.length > 1 ? `<polyline fill="none" stroke="var(--accent)" stroke-width="2.5" points="${polyPts}" />` : ""}
        ${circles}
      </svg>
    `;
  }

  // VIEW 3: HISTORY & BACKUP
  function renderHistoryView() {
    const box = document.getElementById("historyListContainer");
    if (appState.history.length === 0) {
      box.innerHTML = `<p class="muted">Você ainda não concluiu nenhum simulado. Seus resultados ficarão registrados aqui automaticamente.</p>`;
      return;
    }

    const rows = appState.history
      .map((h, idx) => {
        const badge = h.passed
          ? `<span class="rev-status ok">Aprovado</span>`
          : `<span class="rev-status err">Abaixo de 70%</span>`;
        return `
          <tr>
            <td>${esc(formatDateBR(h.date))}</td>
            <td><strong>${esc(h.modeLabel)}</strong></td>
            <td><strong>${h.correct}/${h.total}</strong> (${h.pct.toFixed(1)}%)</td>
            <td>${badge}</td>
            <td>${formatDurationHuman(h.durationSec)}</td>
            <td><button class="btn btn-secondary btn-sm" data-open-hist="${idx}">Ver Correção</button></td>
          </tr>
        `;
      })
      .join("");

    box.innerHTML = `
      <div style="overflow-x:auto;">
        <table class="history-table">
          <thead>
            <tr>
              <th>Data</th>
              <th>Modo</th>
              <th>Nota</th>
              <th>Status</th>
              <th>Tempo</th>
              <th>Revisão</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;

    box.querySelectorAll("[data-open-hist]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.getAttribute("data-open-hist"));
        const rec = appState.history[idx];
        if (rec) openResultView(rec);
      });
    });
  }

  // VIEW 4: SIGNS CATALOG (146 Official Mosaic Signs)
  function renderSignsCatalog() {
    const query = (document.getElementById("inpSearchSigns").value || "").toLowerCase().trim();
    const flashMode = document.getElementById("chkFlashcardSigns").checked;
    const grid = document.getElementById("signsGrid");

    const filtered = SIGNS.filter((s) => {
      if (currentSignCategory !== "all" && s.cat !== currentSignCategory) return false;
      if (query && !s.code.toLowerCase().includes(query) && !s.name.toLowerCase().includes(query)) return false;
      return true;
    });

    if (filtered.length === 0) {
      grid.innerHTML = `<p class="muted">Nenhuma placa encontrada para "${esc(query)}".</p>`;
      return;
    }

    grid.innerHTML = filtered
      .map(
        (s) => `
        <div class="sign-tile ${flashMode ? "flashcard-hidden" : ""}" title="${flashMode ? "Clique para revelar/ocultar o nome da placa" : esc(s.code + " - " + s.name)}">
          <div class="sign-img-wrap">
            <img src="${esc(s.img)}" alt="Placa de trânsito" loading="lazy" />
          </div>
          <span class="sign-code">${esc(s.code)}</span>
          <span class="sign-name">${esc(s.name)}</span>
        </div>
      `
      )
      .join("");

    if (flashMode) {
      grid.querySelectorAll(".sign-tile").forEach((tile) => {
        tile.addEventListener("click", () => tile.classList.toggle("revealed"));
      });
    }
  }

  // Event Listeners Wiring
  function bindEvents() {
    // Top navigation
    document.querySelectorAll(".nav-tab").forEach((tab) => {
      tab.addEventListener("click", () => showView(tab.dataset.view));
    });
    document.getElementById("brandHome").addEventListener("click", () => {
      if (!activeExam || !document.getElementById("view-exam").classList.contains("active")) {
        showView("home");
      }
    });

    // Resume / Discard banner
    document.getElementById("btnResumeExam").addEventListener("click", () => openActiveExamUI());
    document.getElementById("btnDiscardExam").addEventListener("click", () => {
      showModal("Descartar simulado em andamento?", "Suas respostas parciais deste simulado serão apagadas.", [
        { label: "Cancelar", cls: "btn-ghost" },
        {
          label: "Descartar",
          cls: "btn-danger-outline",
          onClick: () => {
            activeExam = null;
            saveActiveExam();
            renderHomeView();
          }
        }
      ]);
    });

    // Start Official 30q 60min Exam
    document.getElementById("btnStartOfficial").addEventListener("click", () => {
      startNewExam({
        questionsList: buildOfficial30Questions(),
        mode: "official",
        modeLabel: "Simulado Oficial DETRAN",
        durationMinutes: 60,
        instantFeedback: false
      });
    });

    // Error Notebook review
    document.getElementById("btnStartErrorReview").addEventListener("click", () => {
      const an = computeAnalytics();
      if (an.pendingErrorIds.length === 0) return;
      const pool = an.pendingErrorIds.map((id) => Q_BY_ID.get(id)).filter(Boolean);
      const picked = shuffle(pool).slice(0, 30);
      startNewExam({
        questionsList: picked,
        mode: "review_errors",
        modeLabel: "Caderno de Erros",
        durationMinutes: Math.max(20, picked.length * 2),
        instantFeedback: true
      });
    });

    // Weak areas focus
    document.getElementById("btnStartWeakAreas").addEventListener("click", () => {
      const an = computeAnalytics();
      if (an.weakSubs.length === 0) return;
      const targetNames = new Set(an.weakSubs.slice(0, 2).map((x) => x.name));
      const pool = QUESTIONS.filter((q) => targetNames.has(q.s));
      const picked = pickQuestionsFromPool(pool, 15);
      startNewExam({
        questionsList: picked,
        mode: "weak_focus",
        modeLabel: "Foco nos Pontos Fracos",
        durationMinutes: 30,
        instantFeedback: true
      });
    });

    // Plates challenge
    document.getElementById("btnStartPlatesQuiz").addEventListener("click", () => {
      const pool = QUESTIONS.filter((q) => q.imgs && q.imgs.length > 0);
      const picked = pickQuestionsFromPool(pool, 20);
      startNewExam({
        questionsList: picked,
        mode: "plates",
        modeLabel: "Desafio de Placas",
        durationMinutes: 40,
        instantFeedback: false
      });
    });

    // Custom training
    document.getElementById("btnStartCustom").addEventListener("click", () => {
      const filterVal = document.getElementById("selCustomFilter").value;
      const diffVal = document.getElementById("selCustomDifficulty").value;
      const countVal = Number(document.getElementById("selCustomCount").value) || 30;
      const fbVal = document.getElementById("selCustomFeedback").value;

      let pool = QUESTIONS;
      let label = "Treino Geral";

      if (filterVal.startsWith("sub:")) {
        const sub = filterVal.slice(4);
        pool = pool.filter((q) => q.s === sub);
        label = `Treino: ${sub}`;
      } else if (filterVal.startsWith("mod:")) {
        const mod = Number(filterVal.slice(4));
        pool = pool.filter((q) => q.m === mod);
        label = MODULES[mod] || `Módulo ${mod}`;
      }

      if (diffVal !== "all") {
        pool = pool.filter((q) => q.d === diffVal);
        label += ` (${diffVal})`;
      }

      if (pool.length === 0) {
        showModal("Sem questões para esse filtro", "Tente selecionar 'Todas' na dificuldade para esta matéria.", [
          { label: "OK", cls: "btn-primary" }
        ]);
        return;
      }

      const picked = pickQuestionsFromPool(pool, Math.min(countVal, pool.length));
      startNewExam({
        questionsList: picked,
        mode: "custom",
        modeLabel: label,
        durationMinutes: Math.max(20, picked.length * 2),
        instantFeedback: fbVal === "instant"
      });
    });

    // Exam controls
    document.getElementById("btnPauseTimer").addEventListener("click", () => {
      timerPaused = !timerPaused;
      updateTimerUI();
    });

    document.getElementById("btnExitExam").addEventListener("click", () => {
      saveActiveExam();
      showView("home");
    });

    document.getElementById("btnFinishExamTop").addEventListener("click", requestFinishExam);
    document.getElementById("btnFinishExamSide").addEventListener("click", requestFinishExam);

    document.getElementById("btnToggleFlag").addEventListener("click", () => {
      if (!activeExam) return;
      const it = activeExam.items[activeExam.currentIndex];
      it.flagged = !it.flagged;
      saveActiveExam();
      renderCurrentExamQuestion();
    });

    document.getElementById("btnPrevQ").addEventListener("click", () => {
      if (!activeExam || activeExam.currentIndex <= 0) return;
      activeExam.currentIndex--;
      saveActiveExam();
      renderCurrentExamQuestion();
    });

    document.getElementById("btnNextQ").addEventListener("click", () => {
      if (!activeExam) return;
      if (activeExam.currentIndex < activeExam.items.length - 1) {
        activeExam.currentIndex++;
        saveActiveExam();
        renderCurrentExamQuestion();
      } else {
        requestFinishExam();
      }
    });

    // Keyboard shortcuts during exam
    document.addEventListener("keydown", (e) => {
      if (!document.getElementById("view-exam").classList.contains("active")) return;
      if (!document.getElementById("modalOverlay").classList.contains("hidden")) return;
      if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "SELECT" || e.target.tagName === "TEXTAREA")) return;

      const k = e.key.toLowerCase();
      if (k === "a" || k === "1") selectOption(0);
      else if (k === "b" || k === "2") selectOption(1);
      else if (k === "c" || k === "3") selectOption(2);
      else if (k === "d" || k === "4") selectOption(3);
      else if (k === "r") document.getElementById("btnToggleFlag").click();
      else if (e.key === "ArrowLeft") document.getElementById("btnPrevQ").click();
      else if (e.key === "ArrowRight") {
        if (activeExam && activeExam.currentIndex < activeExam.items.length - 1) {
          document.getElementById("btnNextQ").click();
        }
      }
    });

    // Review filter pills
    document.querySelectorAll("#reviewFilterPills .filter-pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        currentReviewFilter = pill.dataset.rfilter;
        updateReviewFilterPills();
        renderReviewQuestionsList();
      });
    });

    // Chart filter checkbox
    document.getElementById("chkOnlyOfficialChart").addEventListener("change", () => {
      renderEvolutionChart(computeAnalytics());
    });

    // Backup Export / Import / Reset
    document.getElementById("btnExportData").addEventListener("click", () => {
      const blob = new Blob([JSON.stringify(appState, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const today = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `simulado_detran_backup_${today}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });

    document.getElementById("inpImportData").addEventListener("change", (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          if (!parsed || !Array.isArray(parsed.history) || typeof parsed.qStats !== "object") {
            throw new Error("Formato inválido");
          }
          appState = parsed;
          saveAppState();
          renderHistoryView();
          showModal("Backup restaurado!", `Foram importados ${appState.history.length} simulados com sucesso.`, [
            { label: "OK", cls: "btn-primary" }
          ]);
        } catch (_) {
          showModal("Erro ao importar", "O arquivo selecionado não é um backup válido do Simulado DETRAN.", [
            { label: "Fechar", cls: "btn-primary" }
          ]);
        }
        ev.target.value = "";
      };
      reader.readAsText(file);
    });

    document.getElementById("btnResetData").addEventListener("click", () => {
      showModal(
        "Limpar todo o histórico?",
        "Isso apagará todos os simulados realizados e estatísticas por área neste navegador. Recomendamos exportar um backup antes.",
        [
          { label: "Cancelar", cls: "btn-ghost" },
          {
            label: "Sim, apagar tudo",
            cls: "btn-danger-outline",
            onClick: () => {
              appState = defaultState();
              activeExam = null;
              saveAppState();
              saveActiveExam();
              renderHistoryView();
            }
          }
        ]
      );
    });

    // Signs Catalog search & filters
    document.getElementById("inpSearchSigns").addEventListener("input", renderSignsCatalog);
    document.getElementById("chkFlashcardSigns").addEventListener("change", renderSignsCatalog);
    document.querySelectorAll("#signCatPills .filter-pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        currentSignCategory = pill.dataset.cat;
        document.querySelectorAll("#signCatPills .filter-pill").forEach((p) => p.classList.remove("active"));
        pill.classList.add("active");
        renderSignsCatalog();
      });
    });
  }

  // Boot
  initTheme();
  populateCustomDropdown();
  bindEvents();
  renderHomeView();
})();
