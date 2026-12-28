const TOKEN_KEY = "twiggy_token";

const state = {
  token: localStorage.getItem(TOKEN_KEY),
  user: null,
  mode: "login",
  email: "",
  password: "",
  name: "",
  authError: "",
  messages: [],
  input: "",
  busy: false,
  cart: null,
  orders: [],
  chips: [],
  nearby: [],
  favorites: {},
  weather: "",
  tts: false,
  listening: false,
  liveStatus: "",
  pane: "chat",
};

async function api(path, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set("Content-Type", "application/json");
  if (state.token) headers.set("Authorization", `Bearer ${state.token}`);
  const res = await fetch(path, { ...init, headers, credentials: "include" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error?.message || data.error || "Request failed");
  return data;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

async function refreshSide() {
  const data = await api("/api/bootstrap");
  state.user = data.user;
  state.cart = data.cart;
  state.orders = data.orders || [];
  state.chips = data.chips || [];
  state.nearby = data.nearby || [];
  state.favorites = data.favorites || {};
  state.weather = data.weather?.summary || "";
}

function renderAuth() {
  return `
    <div class="auth-layout">
      <section class="auth-hero">
        <div class="brand">
          <div class="brand-mark">TG</div>
          <div>
            <h1 style="font-size:1.2rem">Twiggy Genie</h1>
            <p>Order with guardrails, not guesswork.</p>
          </div>
        </div>
        <h1>Dinner, decided with care.</h1>
        <p>Ask in English or Hinglish. Genie searches live kitchens, respects your diet and allergens, previews the cart, and waits for your yes before anything is placed.</p>
        <div class="hero-pills">
          <span>Allergen lock</span><span>Diet lock</span><span>Confirm before pay</span><span>Live tracking</span>
        </div>
      </section>
      <form class="auth-card stack" id="auth-form">
        <h2>${state.mode === "login" ? "Welcome back" : "Create your kitchen pass"}</h2>
        ${state.authError ? `<div class="error-banner">${escapeHtml(state.authError)}</div>` : ""}
        ${state.mode === "signup" ? `<label>Name<input name="name" value="${escapeHtml(state.name)}" /></label>` : ""}
        <label>Email<input name="email" value="${escapeHtml(state.email)}" autocomplete="email" /></label>
        <label>Password<input name="password" type="password" autocomplete="${state.mode === "login" ? "current-password" : "new-password"}" /></label>
        <button class="btn" type="submit">${state.mode === "login" ? "Log in" : "Sign up"}</button>
        <button class="btn ghost" type="button" id="toggle-mode">${state.mode === "login" ? "Need an account?" : "Have an account?"}</button>
      </form>
    </div>
  `;
}

function renderApp() {
  const user = state.user;
  const cart = state.cart || { items: [] };
  const hide = (pane) => (state.pane !== pane ? "hide-mobile" : "");
  return `
    <div class="app-shell">
      <header class="topbar">
        <div class="brand">
          <div class="brand-mark">TG</div>
          <div>
            <h1>Twiggy Genie</h1>
            <p>${escapeHtml(user.city)} · <span class="diet-pill">${escapeHtml(user.diet)}</span> · ${escapeHtml((user.allergens || []).join(", ") || "no allergens")}${state.weather ? ` · ${escapeHtml(state.weather)}` : ""}</p>
          </div>
        </div>
        <div class="row">
          ${state.liveStatus ? `<span class="status-pill">${escapeHtml(state.liveStatus)}</span>` : ""}
          <button class="btn secondary" id="group-btn">Group order</button>
          <button class="btn ghost" id="logout-btn">Log out</button>
        </div>
      </header>
      <div class="workspace">
        <aside class="panel panel-body profile-panel ${hide("profile")}">
          <h2>Your table</h2>
          <label>Diet
            <select id="diet">${["veg", "jain", "eggetarian", "nonveg"].map((diet) => `<option value="${diet}" ${user.diet === diet ? "selected" : ""}>${diet}</option>`).join("")}</select>
          </label>
          <label>City
            <select id="city">${["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"].map((city) => `<option ${user.city === city ? "selected" : ""}>${city}</option>`).join("")}</select>
          </label>
          <label>Allergens<input id="allergens" value="${escapeHtml((user.allergens || []).join(", "))}" placeholder="peanut, dairy" /></label>
          <label>Budget<input id="budget" type="number" value="${user.budget ?? ""}" placeholder="1000" /></label>
          <label>Address<input id="address" value="${escapeHtml(user.address || "")}" /></label>
          ${state.favorites.usual_prompt ? `<p class="ok">${escapeHtml(state.favorites.usual_prompt)}</p>` : ""}
          <label class="check-row"><input id="tts" type="checkbox" ${state.tts ? "checked" : ""} /> Read replies aloud</label>
        </aside>
        <section class="panel chat ${hide("chat")}">
          <div class="nearby">
            ${state.nearby.map((kitchen) => `<button class="kitchen" data-menu="${escapeHtml(kitchen.name)}"><strong>${escapeHtml(kitchen.name)}</strong><span class="muted">${escapeHtml(kitchen.cuisine)} · ${Number(kitchen.rating).toFixed(1)} · ${kitchen.delivery_eta_minutes ?? "—"} min</span></button>`).join("")}
          </div>
          <div class="chips">
            ${state.chips.map((chip) => `<button class="chip" data-chip="${escapeHtml(chip)}">${escapeHtml(chip)}</button>`).join("")}
          </div>
          <div class="messages" id="messages">
            ${state.messages.length === 0 ? `<div class="bubble assistant">Namaste ${escapeHtml(user.name)}. Tell me a craving, a budget, or “something nice” and I will ask before I assume.</div>` : ""}
            ${state.messages.map((message) => `
              <div class="bubble ${message.role}">
                ${escapeHtml(message.text || (state.busy && message.role === "assistant" ? "…" : ""))}
                ${message.tools?.length ? `<div class="trace">${message.tools.map((tool) => `<details><summary>${escapeHtml(tool.name)}</summary><pre>${escapeHtml(JSON.stringify({ input: tool.input, output: tool.output }, null, 2))}</pre></details>`).join("")}</div>` : ""}
              </div>`).join("")}
          </div>
          <form class="composer" id="composer">
            <button class="btn secondary" type="button" id="mic">${state.listening ? "Listening" : "Mic"}</button>
            <input id="chat-input" value="${escapeHtml(state.input)}" placeholder="bhai kuch spicy veg mangwa de 300 ke andar" />
            <button class="btn" type="submit" ${state.busy ? "disabled" : ""}>Send</button>
            <button class="btn ghost" type="button" id="yes-btn">Yes</button>
          </form>
        </section>
        <aside class="panel panel-body cart-panel ${hide("cart")}">
          <h2>Live cart</h2>
          ${!cart.items?.length ? `<p class="muted">Cart is empty. Ask Genie or pick a kitchen.</p>` : ""}
          ${cart.restaurant ? `<p>${escapeHtml(cart.restaurant.name)} · ${cart.restaurant.is_open ? "open" : "closed"}</p>` : ""}
          ${(cart.items || []).map((item) => `
            <div class="cart-item">
              <div>
                <div>${escapeHtml(item.name)} <span class="veg-tag">${escapeHtml(item.veg_type || "")}</span></div>
                <div class="qty">
                  <button type="button" data-qty="${item.dish_id}" data-next="${item.quantity - 1}">−</button>
                  <span>${item.quantity}</span>
                  <button type="button" data-qty="${item.dish_id}" data-next="${item.quantity + 1}">+</button>
                </div>
              </div>
              <span>₹${item.line_total}</span>
            </div>`).join("")}
          ${cart.items?.length ? `
            <div class="totals">
              <div>Subtotal ₹${cart.subtotal}</div>
              <div>Delivery ₹${cart.delivery_fee}</div>
              <div>Taxes ₹${cart.taxes}</div>
              <strong>Total ₹${cart.grand_total}</strong>
              ${cart.eta_minutes != null ? `<div class="muted">ETA ${cart.eta_minutes} min</div>` : ""}
              ${cart.over_budget ? `<div class="bad">Over your budget</div>` : ""}
              ${cart.high_value ? `<div class="bad">High-value order over ₹2,000</div>` : ""}
              <button class="btn" id="review-btn">Review and confirm</button>
            </div>` : ""}
          <h3 style="margin-top:18px">Orders</h3>
          ${state.orders.length === 0 ? `<p class="muted">No orders yet.</p>` : ""}
          ${state.orders.map((order) => `<div class="order-item"><span>${escapeHtml(order.order_id.slice(0, 12))}</span><span class="status-pill">${escapeHtml(order.status.replaceAll("_", " "))}</span></div>`).join("")}
        </aside>
      </div>
      <nav class="mobile-tabs">
        <button class="btn ghost" data-pane="profile">Profile</button>
        <button class="btn ghost" data-pane="chat">Genie</button>
        <button class="btn ghost" data-pane="cart">Cart</button>
      </nav>
    </div>
  `;
}

function render() {
  document.getElementById("app").innerHTML = state.user ? renderApp() : renderAuth();
  bind();
  const box = document.getElementById("messages");
  if (box) box.scrollTop = box.scrollHeight;
}

async function send(text) {
  if (!text.trim() || state.busy) return;
  const userMessage = { id: crypto.randomUUID(), role: "user", text, tools: [] };
  const assistant = { id: crypto.randomUUID(), role: "assistant", text: "", tools: [] };
  const history = [...state.messages, userMessage];
  state.messages = [...history, assistant];
  state.input = "";
  state.busy = true;
  render();
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${state.token}` },
      body: JSON.stringify({
        messages: history.map((message) => ({ id: message.id, role: message.role, parts: [{ type: "text", text: message.text }] })),
      }),
    });
    if (!res.ok || !res.body) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error?.message || data.error || "Chat failed");
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const pending = new Map();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        const event = JSON.parse(payload);
        if (event.type === "text-delta") assistant.text += event.delta || "";
        if (event.type === "tool-input-available") pending.set(event.toolCallId, { name: event.toolName, input: event.input });
        if (event.type === "tool-output-available") {
          const start = pending.get(event.toolCallId);
          assistant.tools.push({ name: start?.name || "tool", input: start?.input, output: event.output });
        }
        state.messages = state.messages.map((message) => (message.id === assistant.id ? { ...assistant, tools: [...assistant.tools] } : message));
        render();
      }
    }
    if (state.tts && window.speechSynthesis && assistant.text) {
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(assistant.text));
    }
    await refreshSide();
    watchOrders();
  } catch (error) {
    assistant.text = error.message;
  } finally {
    state.busy = false;
    render();
  }
}

function startVoice() {
  const SpeechRecognition = window.webkitSpeechRecognition || window.SpeechRecognition;
  if (!SpeechRecognition) {
    alert("Voice input is not supported in this browser.");
    return;
  }
  const recognition = new SpeechRecognition();
  recognition.lang = "en-IN";
  recognition.onresult = (event) => {
    const transcript = event.results[0][0].transcript;
    state.input = transcript;
    send(transcript);
  };
  recognition.onend = () => {
    state.listening = false;
    render();
  };
  state.listening = true;
  render();
  recognition.start();
}

let watchingOrderId = null;

async function watchOrders() {
  const active = state.orders.find((order) => !["DELIVERED", "CANCELLED"].includes(order.status));
  if (!active || !state.token || watchingOrderId === active.order_id) return;
  watchingOrderId = active.order_id;
  try {
    const res = await fetch(`/api/orders/${active.order_id}/stream`, {
      headers: { Authorization: `Bearer ${state.token}` },
      credentials: "include",
    });
    if (!res.ok || !res.body) return;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split("\n\n");
      buffer = chunks.pop() || "";
      for (const chunk of chunks) {
        const line = chunk.split("\n").find((item) => item.startsWith("data:"));
        if (!line) continue;
        const payload = JSON.parse(line.slice(5).trim());
        if (!payload.ok) continue;
        const status = payload.data.status;
        state.liveStatus = status.replaceAll("_", " ");
        state.orders = state.orders.map((order) => (order.order_id === payload.data.order_id ? { ...order, status } : order));
        render();
      }
    }
  } finally {
    watchingOrderId = null;
  }
}

function bind() {
  const authForm = document.getElementById("auth-form");
  if (authForm) {
    authForm.onsubmit = async (event) => {
      event.preventDefault();
      const form = new FormData(authForm);
      state.email = String(form.get("email") || "");
      state.password = String(form.get("password") || "");
      state.name = String(form.get("name") || "");
      try {
        const path = state.mode === "login" ? "/api/auth/login" : "/api/auth/signup";
        const data = await api(path, { method: "POST", body: JSON.stringify({ email: state.email, password: state.password, name: state.name, diet: "veg", city: "Bengaluru" }) });
        localStorage.setItem(TOKEN_KEY, data.token);
        state.token = data.token;
        state.user = data.user;
        await refreshSide();
        render();
        watchOrders();
      } catch (error) {
        state.authError = error.message;
        render();
      }
    };
    document.getElementById("toggle-mode").onclick = () => {
      state.mode = state.mode === "login" ? "signup" : "login";
      render();
    };
    return;
  }

  document.getElementById("logout-btn").onclick = async () => {
    await api("/api/auth/logout", { method: "POST", body: "{}" }).catch(() => undefined);
    localStorage.removeItem(TOKEN_KEY);
    state.token = null;
    state.user = null;
    state.messages = [];
    render();
  };
  document.getElementById("group-btn").onclick = async () => {
    const data = await api("/api/group", { method: "POST", body: "{}" });
    window.location.href = data.group.share_path;
  };
  document.getElementById("composer").onsubmit = (event) => {
    event.preventDefault();
    send(document.getElementById("chat-input").value);
  };
  document.getElementById("chat-input").oninput = (event) => {
    state.input = event.target.value;
  };
  document.getElementById("yes-btn").onclick = () => send("yes");
  document.getElementById("mic").onclick = startVoice;
  document.getElementById("review-btn")?.addEventListener("click", () => send("yes"));
  document.getElementById("diet").onchange = async (event) => {
    const diet = event.target.value;
    try {
      const data = await api("/api/profile", { method: "PATCH", body: JSON.stringify({ diet }) });
      state.user = data.user;
      await refreshSide();
    } catch (error) {
      state.messages = [...state.messages, { id: crypto.randomUUID(), role: "assistant", text: error.message, tools: [] }];
    }
    render();
  };
  document.getElementById("city").onchange = async (event) => {
    try {
      const data = await api("/api/profile", { method: "PATCH", body: JSON.stringify({ city: event.target.value }) });
      state.user = data.user;
      await refreshSide();
    } catch (error) {
      state.messages = [...state.messages, { id: crypto.randomUUID(), role: "assistant", text: error.message, tools: [] }];
    }
    render();
  };
  document.getElementById("allergens").onblur = async (event) => {
    await api("/api/profile", { method: "PATCH", body: JSON.stringify({ allergens: event.target.value.split(",").map((item) => item.trim()).filter(Boolean) }) });
    await refreshSide();
    render();
  };
  document.getElementById("budget").onblur = async (event) => {
    await api("/api/profile", { method: "PATCH", body: JSON.stringify({ budget: event.target.value ? Number(event.target.value) : null }) });
    await refreshSide();
    render();
  };
  document.getElementById("address").onblur = async (event) => {
    await api("/api/profile", { method: "PATCH", body: JSON.stringify({ address: event.target.value }) });
    await refreshSide();
    render();
  };
  document.getElementById("tts").onchange = (event) => {
    state.tts = event.target.checked;
  };
  document.querySelectorAll("[data-chip]").forEach((button) => {
    button.onclick = () => send(button.dataset.chip);
  });
  document.querySelectorAll("[data-menu]").forEach((button) => {
    button.onclick = () => send(`show me the menu at ${button.dataset.menu}`);
  });
  document.querySelectorAll("[data-qty]").forEach((button) => {
    button.onclick = async () => {
      await api("/api/cart", { method: "POST", body: JSON.stringify({ dish_id: button.dataset.qty, quantity: Number(button.dataset.next) }) });
      await refreshSide();
      render();
    };
  });
  document.querySelectorAll("[data-pane]").forEach((button) => {
    button.onclick = () => {
      state.pane = button.dataset.pane;
      render();
    };
  });
}

(async function boot() {
  if (state.token) {
    try {
      await refreshSide();
      watchOrders();
    } catch {
      localStorage.removeItem(TOKEN_KEY);
      state.token = null;
      state.user = null;
    }
  }
  render();
})();
