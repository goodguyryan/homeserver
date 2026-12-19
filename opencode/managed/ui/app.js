const el = (s) => document.querySelector(s);
async function api(path, data) {
  const r = await fetch(
    "/managed/" + path,
    data
      ? {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-fixture": "scripted",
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
el("form").onsubmit = (e) => {
  e.preventDefault();
  el("#send").disabled = true;
  action("submit", {
    request: el("textarea").value,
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
