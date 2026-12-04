(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const store = {
    get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
    del(k) { try { localStorage.removeItem(k); } catch {} },
  };
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
  const inr = (n) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(n);
  const tail = (id) => "••••" + String(id).slice(-6);

  let user = store.get("user", null);
  let accounts = [];

  /* ---------- helpers ---------- */
  function toast(msg, err) {
    const t = el("div", { class: "toast" + (err ? " err" : "") }, msg);
    $("#toasts").appendChild(t);
    setTimeout(() => t.remove(), 5000);
  }
  function el(tag, props = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") e.className = v;
      else if (k === "onclick") e.addEventListener("click", v);
      else e.setAttribute(k, v);
    }
    kids.flat().forEach((c) => e.append(c));
    return e;
  }

  /* ---------- API ---------- */
  async function api(method, path, body) {
    const started = performance.now();
    let res, data;
    try {
      res = await fetch(path, {
        method,
        credentials: "same-origin",
        headers: body ? { "Content-Type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      try { data = JSON.parse(text); } catch { data = { message: text }; }
    } catch (e) {
      log(method, path, 0, body, { message: e.message }, started);
      throw new Error("Can't reach the server. Is it running?");
    }
    log(method, path, res.status, body, data, started);
    if (res.status === 401 && !path.startsWith("/api/auth/")) {
      setUser(null);
      throw new Error(data.message || "Your session expired. Please log in again.");
    }
    if (!res.ok) throw new Error(data.message || `Something went wrong (${res.status})`);
    return data;
  }
  function log(method, path, status, req, res, started) {
    const ms = Math.round(performance.now() - started);
    const safeReq = req ? { ...req, ...(req.password ? { password: "••••••" } : {}) } : null;
    const safeRes = res && res.token ? { ...res, token: "…" } : res;
    $("#log").prepend(el("div", { class: "e" },
      el("span", { class: "s" + String(status)[0] }, `${status || "ERR"} `),
      `${method} ${path} · ${ms}ms`,
      el("pre", {}, (safeReq ? "→ " + JSON.stringify(safeReq) + "\n" : "") + "← " + JSON.stringify(safeRes))));
  }

  /* ---------- session / views ---------- */
  function setUser(u) {
    user = u;
    u ? store.set("user", u) : store.del("user");
    render();
  }
  function render() {
    const authed = !!user;
    $("#authView").classList.toggle("hidden", authed);
    $("#appView").classList.toggle("hidden", !authed);
    if (authed) {
      const first = user.name.split(" ")[0];
      const h = new Date().getHours();
      $("#greeting").textContent = `${h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"}, ${first}`;
      $("#avatar").textContent = user.name.trim()[0].toUpperCase();
      $("#userName").textContent = user.name;
      $("#userEmail").textContent = user.email;
      loadAll();
    } else {
      accounts = [];
    }
  }

  /* ---------- data ---------- */
  async function loadAll() {
    $("#accounts").replaceChildren(el("div", { class: "skeleton" }));
    try {
      await loadAccounts();
      await loadActivity();
    } catch (e) { toast(e.message, true); }
  }

  async function loadAccounts() {
    const { accounts: list } = await api("GET", "/api/accounts");
    accounts = list;
    const balances = await Promise.all(list.map((a) =>
      api("GET", "/api/accounts/balance/" + a._id).then((r) => r.balance).catch(() => null)));
    accounts.forEach((a, i) => (a.balance = balances[i]));
    renderAccounts();
  }

  function renderAccounts() {
    const box = $("#accounts");
    box.replaceChildren();
    const total = accounts.reduce((s, a) => s + (a.balance || 0), 0);
    $("#totalBalance").textContent = inr(total);

    if (!accounts.length) {
      box.append(el("div", { class: "empty activity", style: "grid-column:1/-1" },
        el("b", {}, "No accounts yet"), "Open your first account to start sending and receiving money."));
    }
    accounts.forEach((a) => {
      box.append(el("div", { class: "acct" + (a.status !== "ACTIVE" ? " off" : "") },
        el("div", { class: "acct-top" }, el("span", {}, `${a.currency || "INR"} account`), el("span", { class: "status " + a.status }, a.status.charAt(0) + a.status.slice(1).toLowerCase())),
        el("div", { class: "bal" }, a.balance == null ? "—" : inr(a.balance)),
        el("div", { class: "acct-id" }, el("code", {}, tail(a._id)),
          el("button", { class: "copy", onclick: () => copy(a._id) }, "Copy ID"))));
    });

    $("#fromAccount").replaceChildren(...accounts.map((a) =>
      el("option", { value: a._id }, `${tail(a._id)}  ·  ${a.balance == null ? "?" : inr(a.balance)}${a.status !== "ACTIVE" ? "  (" + a.status.toLowerCase() + ")" : ""}`)));
    $("#fundsAccountSelect").replaceChildren(
      el("option", { value: "" }, "Other account…"),
      ...accounts.map((a) => el("option", { value: a._id }, `My account ${tail(a._id)}`)));
  }

  async function loadActivity() {
    const { transactions } = await api("GET", "/api/transactions");
    const mine = new Set(accounts.map((a) => a._id));
    const box = $("#activity");
    box.replaceChildren();
    if (!transactions.length) {
      return box.append(el("div", { class: "empty" }, el("b", {}, "No activity yet"), "Transfers you send or receive will show up here."));
    }
    transactions.forEach((t) => {
      const out = mine.has(t.fromAccount);
      const both = out && mine.has(t.toAccount);
      const title = both ? "Moved between your accounts" : out ? "Sent money" : "Received money";
      const sub = both ? `${tail(t.fromAccount)} to ${tail(t.toAccount)}`
        : out ? `To ${tail(t.toAccount)}` : `From ${tail(t.fromAccount)}`;
      const when = new Date(t.createdAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
      box.append(el("div", { class: "tx " + (out ? "out" : "in") },
        el("div", { class: "tx-ico" }, out ? "↑" : "↓"),
        el("div", { class: "tx-main" }, el("div", { class: "tx-title" }, title), el("div", { class: "tx-sub" }, `${sub} · ${when}`)),
        el("div", { class: "tx-amt" }, `${out ? "−" : "+"}${inr(t.amount)}`,
          t.status !== "COMPLETED" ? el("small", { class: t.status }, t.status.charAt(0) + t.status.slice(1).toLowerCase()) : "")));
    });
  }

  function copy(text) {
    (navigator.clipboard?.writeText(text) ?? Promise.reject()).then(
      () => toast("Account ID copied"), () => toast("Couldn't copy. Select and copy it manually.", true));
  }

  /* ---------- forms ---------- */
  const fd = (form) => Object.fromEntries(new FormData(form));
  async function busy(btn, label, fn) {
    const old = btn.textContent;
    btn.disabled = true; btn.textContent = label;
    try { await fn(); } catch (e) { toast(e.message, true); }
    finally { btn.disabled = false; btn.textContent = old; }
  }

  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === t));
    $("#loginForm").classList.toggle("hidden", t.dataset.tab !== "login");
    $("#registerForm").classList.toggle("hidden", t.dataset.tab !== "register");
  }));
  document.querySelectorAll(".seg-btn").forEach((b) => b.addEventListener("click", () => {
    document.querySelectorAll(".seg-btn").forEach((x) => x.classList.toggle("active", x === b));
    document.querySelectorAll(".pane").forEach((p) => p.classList.toggle("hidden", p.dataset.pane !== b.dataset.pane));
  }));

  $("#loginForm").addEventListener("submit", (e) => {
    e.preventDefault();
    busy($("button[type=submit]", e.target), "Logging in…", async () => {
      const r = await api("POST", "/api/auth/login", fd(e.target));
      e.target.reset(); setUser(r.user);
    });
  });
  $("#registerForm").addEventListener("submit", (e) => {
    e.preventDefault();
    busy($("button[type=submit]", e.target), "Creating…", async () => {
      const r = await api("POST", "/api/auth/register", fd(e.target));
      e.target.reset(); setUser(r.user); toast("Welcome, " + r.user.name.split(" ")[0]);
    });
  });
  $("#logoutBtn").addEventListener("click", async () => {
    try { await api("POST", "/api/auth/logout"); } catch {}
    setUser(null);
  });

  $("#createAccountBtn").addEventListener("click", (e) => busy(e.target, "Opening…", async () => {
    await api("POST", "/api/accounts"); toast("Account opened"); await loadAccounts();
  }));
  $("#refreshBtn").addEventListener("click", (e) => busy(e.target, "Refreshing…", async () => {
    await loadAccounts(); await loadActivity();
  }));

  document.querySelectorAll("[data-regen]").forEach((b) =>
    b.addEventListener("click", () => ($("#" + b.dataset.regen).value = uuid())));

  $("#transferForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const body = fd(e.target); body.amount = Number(body.amount);
    busy($("#transferBtn"), "Sending…", async () => {
      const r = await api("POST", "/api/transactions", body);
      if (r.transaction && /completed successfully/i.test(r.message)) {
        toast("Sent " + inr(body.amount));
        e.target.elements.toAccount.value = ""; e.target.elements.amount.value = "";
        if ($("#autoKey").checked) $("#transferKey").value = uuid();
      } else {
        toast(r.message); // e.g. "Transaction already processed" (same key reused)
      }
      await loadAccounts(); await loadActivity();
    });
  });

  $("#fundsAccountSelect").addEventListener("change", (e) => { if (e.target.value) $("#fundsTo").value = e.target.value; });
  $("#fundsForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const body = fd(e.target); body.amount = Number(body.amount);
    busy($("#fundsBtn"), "Adding…", async () => {
      const r = await api("POST", "/api/transactions/system/initial-funds", body);
      toast(/already/i.test(r.message) ? r.message : "Added " + inr(body.amount));
      $("#fundsKey").value = uuid();
      await loadAccounts(); await loadActivity();
    });
  });

  $("#clearLog").addEventListener("click", () => $("#log").replaceChildren());

  $("#transferKey").value = uuid();
  $("#fundsKey").value = uuid();
  render();
})();
