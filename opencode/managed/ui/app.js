const el = (s) => document.querySelector(s);
async function api(path, data) {
  const r = await fetch(
    "/managed/" + path,
    data
      ? {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(path.startsWith("development/")
              ? { "x-managed": "development" }
              : { "x-fixture": "scripted" }),
          },
          body: JSON.stringify(data),
        }
      : {},
  );
  if (!r.ok)
    throw Error(
      "Request refused. Check the fixture, connection and admission state.",
    );
  return r.json();
}
const add = (parent, tag, text) => {
  const element = document.createElement(tag);
  element.textContent = text;
  parent.append(element);
  return element;
};
async function action(path, data = {}) {
  try {
    const result = await api(path, data);
    el("#notice").textContent = result.id ? "Submitted " + result.id : "";
    await refresh();
  } catch (e) {
    el("#notice").textContent = e.message;
  }
}
el("#fixture form").onsubmit = (e) => {
  e.preventDefault();
  el("#send").disabled = true;
  action("submit", {
    request: el("#fixture textarea").value,
    effort: el("#effort").value,
    mode: el("#mode").value,
  });
};
async function refresh() {
  try {
    const s = await api("status");
    el("#pool").textContent = [
      s.ready
        ? s.enabled
          ? "Accepting fixtures"
          : "Paused"
        : "Reconciliation blocked",
      s.allocatedGB + "G / 20G reserved",
      s.simulatedFen + " simulated fen",
    ].join(" · ");
    el("#send").disabled = !s.enabled || !s.ready;
    const toggle = el("#switch");
    toggle.disabled = !s.enabled && !s.ready;
    toggle.textContent = s.enabled ? "Pause admissions" : "Enable fixture";
    toggle.onclick = () =>
      s.enabled
        ? action("pause")
        : confirm(
            "Have you verified the image, quota, access controls and network isolation on this cluster?",
          ) && action("enable", { checked: true });
    const list = el("#fixture article");
    const expanded = new Set(
      [...list.querySelectorAll("details[open]")].map((x) => x.id),
    );
    const fragment = document.createDocumentFragment();
    for (const j of s.jobs) {
      const box = add(fragment, "section", "");
      const row = add(box, "div", "");
      add(row, "strong", j.error || j.state || "queued");
      add(row, "code", j.id);
      if (!j.finished)
        add(row, "button", "Cancel").onclick = () =>
          action("cancel", { id: j.id });
      for (const w of j.workers)
        add(
          box,
          "p",
          [
            w.role,
            w.gb + "G",
            w.phase,
            w.uid || w.name,
            w.receipts + " receipts",
          ].join(" · "),
        );
      if (j.digest) add(box, "code", "SHA-256 " + j.digest);
      if (j.artifacts) for (const text of j.artifacts) add(box, "pre", text);
      const details = add(box, "details", "");
      details.id = j.id;
      details.open = expanded.has(j.id);
      add(details, "summary", "Worker trace and checks");
      add(
        details,
        "pre",
        JSON.stringify({ ...j, artifacts: undefined }, null, 2),
      );
    }
    if (!s.jobs.length) add(fragment, "p", "No fixtures submitted yet.");
    {
      const next = document.createElement("article");
      next.append(fragment);
      if (next.innerHTML !== list.innerHTML) list.replaceWith(next);
    }
  } catch {
    el("#pool").textContent = "Disconnected · retrying";
    el("#send").disabled = true;
  }
}
refresh();
setInterval(refresh, 2000);

let profiles = [],
  busy = false,
  connected = false;
const disclosure = el("#recipients").textContent;
const money = (n) => (n == null ? "unknown" : "¥" + (n / 100).toFixed(2));
let poolReady = false,
  receivedAt = 0,
  serverTime = 0;
function selectTab(live) {
  el("#fixture").hidden = live;
  el("#development").hidden = !live;
  el("#liveTab").setAttribute("aria-pressed", String(live));
  el("#fixtureTab").setAttribute("aria-pressed", String(!live));
  if (live) refreshLive();
}
el("#liveTab").onclick = () => selectTab(true);
el("#fixtureTab").onclick = () => selectTab(false);
function selected() {
  const profile = profiles[el("#profile").selectedIndex];
  const readOnly = profile?.mode === "inspect";
  el("#example").hidden = profile?.repo !== "port-loader";
  const objective = el("#objective"),
    criteria = el("#criteria");
  if (readOnly) {
    if (!objective.readOnly) {
      objective.dataset.draft = objective.value;
      criteria.dataset.draft = criteria.value;
    }
    objective.value = profile.objective;
    criteria.value = "";
  } else if (objective.readOnly) {
    objective.value = objective.dataset.draft || "";
    criteria.value = criteria.dataset.draft || "";
  }
  objective.readOnly = criteria.readOnly = readOnly;
  el("#recipients").textContent = readOnly
    ? "Read-only synthetic check. OpenAI receives the objective and evidence for Astra and Sol. DeepSeek receives one synthetic file per explorer. No developer or test execution."
    : disclosure;
  el("#scope").textContent = profile
    ? "Files · " +
      profile.paths.join(", ") +
      (readOnly ? "" : " · node --test " + profile.test)
    : "No repository is approved. No data will be sent.";
  el("#requestTitle").textContent = readOnly
    ? "Inspect two synthetic files"
    : "Request a change";
  const effort = el("#reasoning").value;
  const grants = (profile?.windows || []).filter(
    (g) => g.expires > serverTime + performance.now() - receivedAt,
  );
  const match = grants.find(
    (g) =>
      g.effort === effort &&
      (readOnly ||
        (g.objective === objective.value && g.criteria === criteria.value)),
  );
  el("#saveRequest").hidden = !profile || readOnly;
  el("#saveRequest").disabled =
    busy || !effort || !objective.value.trim() || !!match;
  const permission = [];
  if (profile) {
    if (readOnly && !grants.length)
      permission.push("No unused approval for this inspection.");
    if (!readOnly && !match)
      permission.push(
        "Live submission requires approval for these exact words, revision and effort.",
      );
    for (const g of readOnly ? grants : match ? [match] : []) {
      const expires = new Date(g.expires).toLocaleString("en-SG", {
        timeZone: "Asia/Singapore",
      });
      permission.push(
        "Approved effort " +
          g.effort +
          " until " +
          expires +
          " SGT · up to " +
          g.calls +
          " calls · " +
          (g.fen === null
            ? "no run spending cap"
            : "run limit " + money(g.fen)),
      );
    }
    if (readOnly && grants.length && !match)
      permission.push("Choose an approved effort.");
  }
  if (!poolReady) permission.push("Shared worker pool paused or unavailable.");
  el("#startPool").hidden = poolReady || !match || busy;
  el("#permission").textContent = permission.join(" ");
  el("#submitLive").disabled =
    !connected || busy || !profile || !effort || !match;
  return profile;
}
el("#profile").onchange = selected;
el("#startPool").onclick = async () => {
  if (
    !confirm(
      "Have you verified the image, quota, access controls and network isolation? This enables the shared pool including the scripted fixture.",
    )
  )
    return;
  try {
    await api("enable", { checked: true });
  } catch {
    el("#message").textContent =
      "Pool unavailable. Check the controller and isolation state.";
  }
  await refreshLive();
};
el("#reasoning").onchange = selected;
el("#example").onclick = () => {
  el("#objective").value =
    "Fix port validation. Accept integers from 1 to 65535 and decimal strings. Reject invalid values with a useful port error.";
  el("#criteria").value =
    "Prefer environment over configuration, then the default. Keep the service label and default port unchanged.";
  selected();
  el("#objective").focus();
};
el("#objective").oninput = el("#criteria").oninput = selected;
async function development(path, data) {
  if (path === "submit" || path === "save") busy = true;
  selected();
  try {
    const result = await api("development/" + path, data);
    el("#message").textContent = result.id
      ? "Request saved · " + result.id
      : result.draft
        ? "Saved on this server for approval. No model was called."
        : "Control updated";
    if (result.id) el("#request").reset();
  } catch {
    el("#message").textContent =
      "Request unconfirmed. Check recent tasks, scope and run approval before retrying.";
  } finally {
    busy = false;
    await refreshLive();
  }
}
function sendRequest(save) {
  const p = selected();
  if (
    !p ||
    (save
      ? el("#saveRequest").hidden || el("#saveRequest").disabled
      : el("#submitLive").disabled)
  )
    return;
  development(save ? "save" : "submit", {
    id: crypto.randomUUID(),
    repo: p.repo,
    base: p.base,
    effort: el("#reasoning").value,
    objective: el("#objective").value,
    criteria: el("#criteria").value,
  });
}
el("#saveRequest").onclick = () => sendRequest(true);
el("#request").onsubmit = (e) => {
  e.preventDefault();
  sendRequest(false);
};
function showDrafts(drafts) {
  const box = el("#proposals");
  box.hidden = !drafts.length;
  const item = document.createDocumentFragment();
  if (drafts.length) add(item, "h2", "Saved requests");
  for (const { request: r, scope, approval } of drafts) {
    const d = add(item, "article", "");
    add(
      d,
      "strong",
      r.repo +
        " · " +
        r.effort +
        " · " +
        (approval ? "Approved" : "Awaiting approval"),
    );
    add(d, "p", r.objective);
    if (r.criteria) add(d, "p", r.criteria);
    add(d, "code", "Scope " + scope);
    const bar = add(d, "div", "");
    add(bar, "button", "Load request").onclick = () => {
      el("#profile").selectedIndex = profiles.findIndex(
        (p) => p.repo === r.repo && p.base === r.base,
      );
      selected();
      el("#reasoning").value = r.effort;
      el("#objective").value = r.objective;
      el("#criteria").value = r.criteria;
      selected();
      el("#objective").focus();
    };
    if (!approval)
      add(bar, "button", "Discard").onclick = () =>
        development("discard", { scope });
  }
  box.replaceChildren(item);
}
el("#pauseLive").onclick = () => development("pause", {});
el("#kill").onclick = () => {
  if (confirm("Disable all managed sends until operator recovery?"))
    development("disable", {});
};
function showUsage(row, usage) {
  if (!usage.bound) {
    add(row, "p", "No verified provider binding. Live usage unknown.");
    return;
  }
  add(row, "strong", "Provider evidence");
  for (const u of [...usage.subscription, usage.flash]) {
    const info = [
      u.model,
      u.releases + " releases",
      u.observed + " responses with usage",
    ];
    if (u.releases > u.observed) info.push("incomplete usage");
    if (u.observed) {
      info.push(u.input + " input tokens", u.output + " output tokens");
      if (u.reasoning != null)
        info.push(
          u.reasoning + " reasoning",
          u.cacheRead + " cache read",
          u.cacheWrite + " cache write",
        );
    }
    add(row, "p", info.join(" · "));
  }
  add(
    row,
    "p",
    "Token counts cover observed responses only. ChatGPT quota consumption is unknown.",
  );
}
let refreshSequence = 0;
async function refreshLive() {
  if (el("#development").hidden) return;
  const sequence = ++refreshSequence;
  const sentAt = performance.now();
  try {
    const s = await api("development");
    if (sequence !== refreshSequence) return;
    connected = s.enabled;
    poolReady = s.poolReady;
    receivedAt = sentAt;
    serverTime = s.now;
    const b = s.budget;
    el("#budget").textContent = [
      b.period + " SGT",
      "Managed and benchmark charges " + money(b.actual),
      "Holds " + money(b.held),
      b.flashMonthlyLimitFen === null
        ? "DeepSeek Flash · No monthly spending cap"
        : "Flash monthly limit " + money(b.flashMonthlyLimitFen ?? null),
      b.reason,
    ]
      .filter(Boolean)
      .join(" · ");
    el("#availability").textContent = connected
      ? "Live · approved runs only"
      : s.jobs.some((j) => ["queued", "running"].includes(j.state))
        ? "Run in progress · new admissions closed"
        : "Live admissions paused";
    if (
      JSON.stringify(profiles) !== JSON.stringify(s.profiles) ||
      !el("#profile").length
    ) {
      const menu = el("#profile");
      const previous = profiles[menu.selectedIndex];
      profiles = s.profiles;
      menu.replaceChildren();
      if (!profiles.length)
        add(menu, "option", "No approved revisions").value = "";
      for (const p of profiles) add(menu, "option", p.repo + " @ " + p.base);
      if (profiles.length > 1) {
        const prior = profiles.findIndex(
          (p) => p.repo === previous?.repo && p.base === previous.base,
        );
        menu.selectedIndex =
          prior >= 0
            ? prior
            : profiles.findIndex((p) => p.repo === "port-loader");
      }
    }
    showDrafts(s.drafts || []);
    const rows = document.createDocumentFragment();
    for (const j of s.jobs) {
      const row = add(rows, "section", "");
      add(
        row,
        "strong",
        (j.usage.bound ? "Live" : "Unverified") +
          " · " +
          j.state +
          " · " +
          j.request.repo +
          " · " +
          j.request.effort,
      );
      add(row, "p", j.request.objective);
      add(row, "code", "Base " + j.request.base);
      if (j.request.criteria) add(row, "p", j.request.criteria);
      if (j.result?.brief)
        add(row, "pre", JSON.stringify(j.result.brief, null, 2));
      add(
        row,
        "code",
        j.id +
          " · CNY " +
          (j.money.actual / 100).toFixed(2) +
          " settled · " +
          (j.money.held / 100).toFixed(2) +
          " reserved · " +
          j.peakGB +
          "G peak reserved" +
          (j.elapsedMs == null
            ? ""
            : " · " + (j.elapsedMs / 1000).toFixed(2) + " s elapsed"),
      );
      showUsage(row, j.usage);
      if (["queued", "running"].includes(j.state))
        add(row, "button", "Cancel").onclick = () =>
          development("cancel", { id: j.id });
      for (const w of j.workers)
        add(
          row,
          "p",
          [
            w.role,
            w.uid || w.id,
            w.phase,
            w.gb ? w.gb + "G" : "",
            w.queueMs == null ? "" : w.queueMs + " ms queued",
            w.phase === "queued" ? "#" + w.position : "",
          ]
            .filter(Boolean)
            .join(" · "),
        );
      add(
        row,
        "pre",
        JSON.stringify(
          {
            attempts: j.attempts,
            checks: j.checks,
            review: j.reviews,
            freshReplay: j.result?.verification,
          },
          null,
          2,
        ),
      );
      if (j.result?.clarification)
        add(row, "p", "Astra needs clarification · " + j.result.clarification);
      for (const [name, content] of [
        ["candidate.diff", j.result?.patch],
        ["PR.md", j.result?.draft],
      ]) {
        if (!content) continue;
        const link = add(row, "a", "Download " + name);
        link.download = name;
        link.href =
          "data:text/plain;charset=utf-8," + encodeURIComponent(content);
        add(row, "pre", content);
      }
    }
    if (!s.jobs.length) add(rows, "p", "No live requests yet.");
    el("#requests").replaceChildren(rows);
  } catch {
    if (sequence !== refreshSequence) return;
    connected = false;
    poolReady = false;
    el("#permission").textContent = "";
    profiles = [];
    el("#profile").replaceChildren();
    el("#budget").textContent = "Ledger unavailable";
    el("#availability").textContent = "Disconnected · retrying";
  }
  selected();
}
refreshLive();
setInterval(refreshLive, 3000);
