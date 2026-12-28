const code = location.pathname.split("/").pop();
const token = localStorage.getItem("twiggy_token");
const root = document.getElementById("app");
let group = null;
let error = "";
let dishId = "D0001";

async function load() {
  const res = await fetch(`/api/group/${code}`);
  const data = await res.json();
  if (!res.ok) error = data.error || "Could not load group";
  else group = data.group;
  render();
}

async function act(body) {
  if (!token) {
    error = "Log in on the home page first, then reopen this link.";
    render();
    return;
  }
  const res = await fetch(`/api/group/${code}`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) error = data.error?.message || data.error || "Action failed";
  else {
    error = "";
    group = data.group || data.data?.group;
    if (body.action === "checkout") window.location.href = "/";
  }
  render();
}

function render() {
  root.innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <div class="brand">
          <div class="brand-mark">TG</div>
          <div>
            <h1>Group order ${code}</h1>
            <p>Friends add dishes. The host checks out.</p>
          </div>
        </div>
        <a href="/">Back to Genie</a>
      </header>
      <div class="auth-card stack" style="margin-top:32px">
        ${error ? `<div class="error-banner">${error}</div>` : ""}
        ${group?.restaurant ? `<p class="muted">${group.restaurant.name}</p>` : ""}
        <button class="btn secondary" id="join">Join this group</button>
        <form class="row" id="add">
          <input id="dish" value="${dishId}" placeholder="Dish id e.g. D0001" />
          <button class="btn" type="submit">Add dish</button>
        </form>
        ${(group?.items || []).map((item) => `<div class="cart-item"><span>${item.display_name}: ${item.quantity} × ${item.name}</span><span>₹${item.price * item.quantity}</span></div>`).join("")}
        <p>Subtotal ₹${group?.subtotal ?? 0}</p>
        <button class="btn" id="checkout">Host checkout</button>
      </div>
    </div>
  `;
  document.getElementById("join").onclick = () => act({ action: "join" });
  document.getElementById("checkout").onclick = () => act({ action: "checkout" });
  document.getElementById("add").onsubmit = (event) => {
    event.preventDefault();
    dishId = document.getElementById("dish").value.trim().toUpperCase();
    act({ action: "add", dish_id: dishId, quantity: 1 });
  };
}

load();
