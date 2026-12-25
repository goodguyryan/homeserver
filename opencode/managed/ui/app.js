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
    const list = el("article");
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
  el("#submitLive").disabled = !connected || busy || !profile;
  return profile;
}
el("#profile").onchange = selected;
async function development(path, data) {
  if (path === "submit") busy = true;
  selected();
  try {
    const result = await api("development/" + path, data);
    el("#message").textContent = result.id
      ? "Request saved · " + result.id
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
el("#request").onsubmit = (e) => {
  e.preventDefault();
  const p = selected();
  if (!p || busy || !connected) return;
  development("submit", {
    id: crypto.randomUUID(),
    repo: p.repo,
    base: p.base,
    effort: el("#reasoning").value,
    objective: el("#objective").value,
    criteria: el("#criteria").value,
  });
};
el("#pauseLive").onclick = () => development("pause", {});
el("#kill").onclick = () => {
  if (confirm("Disable all managed sends until operator recovery?"))
    development("disable", {});
};
async function refreshLive() {
  if (el("#development").hidden) return;
  try {
    const s = await api("development");
    connected = s.enabled;
    const money = (n) => (n === null ? "unknown" : "¥" + (n / 100).toFixed(2));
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
      : "Live admissions paused";
    if (
      JSON.stringify(profiles) !== JSON.stringify(s.profiles) ||
      !el("#profile").length
    ) {
      profiles = s.profiles;
      const menu = el("#profile");
      menu.replaceChildren();
      if (!profiles.length)
        add(menu, "option", "No approved revisions").value = "";
      for (const p of profiles) add(menu, "option", p.repo + " @ " + p.base);
      if (profiles.length > 1) menu.selectedIndex = -1;
    }
    const rows = document.createDocumentFragment();
    for (const j of s.jobs) {
      const row = add(rows, "section", "");
      add(
        row,
        "strong",
        j.state + " · " + j.request.repo + " · " + j.request.effort,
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
          j.money.calls +
          " calls",
      );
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
            w.phase === "queued" ? "#" + w.position : "",
          ]
            .filter(Boolean)
            .join(" · "),
        );
      add(
        row,
        "pre",
        JSON.stringify(
          { attempts: j.attempts, checks: j.checks, review: j.reviews },
          null,
          2,
        ),
      );
      for (const v of [
        j.result?.clarification,
        j.result?.patch,
        j.result?.draft,
      ])
        if (v) add(row, "pre", v);
    }
    if (!s.jobs.length) add(rows, "p", "No live requests yet.");
    el("#requests").replaceChildren(rows);
  } catch {
    connected = false;
    el("#budget").textContent = "Ledger unavailable";
    el("#availability").textContent = "Disconnected · retrying";
  }
  selected();
}
setInterval(refreshLive, 3000);
