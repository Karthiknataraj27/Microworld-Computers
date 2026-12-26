
import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

const API = import.meta.env.VITE_API_URL || 'http://localhost:8000';

const emptyForm = {
  sku: '',
  name: '',
  category: '',
  unit: 'pcs',
  purchase_price: '',
  selling_price: '',
  gst_rate: '',
  stock_qty: '',
  low_stock_threshold: '5'
};

const money = n =>
  `₹${Number(n || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;

function App() {
  const [tab, setTab] = useState('dashboard');
  const [products, setProducts] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [dash, setDash] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  // Two GST business registration states
  const [businesses, setBusinesses] = useState([]);
  const [sellerProfile, setSellerProfile] = useState('business_1');

  const [form, setForm] = useState(emptyForm);
  const [cart, setCart] = useState([]);
  const [customer, setCustomer] = useState({
    name: '',
    phone: '',
    state: 'Karnataka'
  });
  const [interstate, setInterstate] = useState(false);
  const [discount, setDiscount] = useState('0');
  const [search, setSearch] = useState('');

  async function request(path, opts = {}) {
    const r = await fetch(`${API}${path}`, opts);
    const d = await r.json().catch(() => ({
      detail: 'Unexpected server response'
    }));

    if (!r.ok) {
      throw new Error(d.detail || `Request failed (${r.status})`);
    }

    return d;
  }

  async function refresh() {
    try {
      const [p, i, d, b] = await Promise.all([
        request('/api/products'),
        request('/api/invoices'),
        request('/api/dashboard'),
        request('/api/businesses')
      ]);

      setProducts(p);
      setInvoices(i);
      setDash(d);
      setBusinesses(b);

      // Select the first available seller profile if the current
      // selection is not present in the API response.
      if (b.length && !b.some(x => x.id === sellerProfile)) {
        setSellerProfile(b[0].id);
      }
    } catch (e) {
      notify(e.message, true);
    }
  }

  function notify(t, bad = false) {
    setMessage(t);
    setError(bad);
  }

  useEffect(() => {
    refresh();

    // Register the PWA shell worker. API requests are deliberately never cached.
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {
        // The app remains usable as a normal web app if registration is unavailable.
      });
    }
  }, []);

  async function addProduct(e) {
    e.preventDefault();
    setBusy(true);

    try {
      await request('/api/products', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          ...form,
          purchase_price: Number(form.purchase_price),
          selling_price: Number(form.selling_price),
          gst_rate: Number(form.gst_rate),
          stock_qty: Number(form.stock_qty),
          low_stock_threshold: Number(form.low_stock_threshold)
        })
      });

      setForm(emptyForm);
      notify('Product saved to the inventory database.');
      await refresh();
    } catch (e) {
      notify(e.message, true);
    } finally {
      setBusy(false);
    }
  }

  function addToCart(p) {
    setCart(old => {
      const found = old.find(x => x.product_id === p.id);

      if (found) {
        if (found.quantity >= Number(p.stock_qty)) {
          notify('No more stock is available for this product.', true);
          return old;
        }

        return old.map(x =>
          x.product_id === p.id
            ? { ...x, quantity: x.quantity + 1 }
            : x
        );
      }

      return [
        ...old,
        {
          product_id: p.id,
          name: p.name,
          sku: p.sku,
          price: Number(p.selling_price),
          gst: Number(p.gst_rate),
          quantity: 1,
          available: Number(p.stock_qty)
        }
      ];
    });
  }

  const subtotal = useMemo(
    () => cart.reduce((s, x) => s + x.price * x.quantity, 0),
    [cart]
  );

  const estimatedTax = useMemo(
    () =>
      cart.reduce(
        (s, x) => s + x.price * x.quantity * x.gst / 100,
        0
      ),
    [cart]
  );

  const estimatedTotal = Math.max(
    0,
    subtotal - Number(discount || 0) + estimatedTax
  );

  async function createBill() {
    if (!cart.length) {
      return notify('Add at least one product to the bill.', true);
    }

    if (!customer.name.trim()) {
      return notify('Enter the customer name before generating the bill.', true);
    }

    if (!sellerProfile) {
      return notify('Select a business GST registration.', true);
    }

    if (
      customer.phone.trim() &&
      !/^\+?[0-9 ()-]{8,18}$/.test(customer.phone)
    ) {
      return notify(
        'Enter a valid phone number with country code, e.g. 919876543210.',
        true
      );
    }

    setBusy(true);

    try {
      const invoice = await request('/api/invoices', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          customer_name: customer.name.trim(),
          customer_phone: customer.phone.trim() || null,
          place_of_supply: customer.state.trim() || 'Karnataka',
          seller_profile_id: sellerProfile,
          is_interstate: interstate,
          discount: Number(discount),
          items: cart.map(x => ({
            product_id: x.product_id,
            quantity: x.quantity
          }))
        })
      });

      // The API creates the invoice, reduces stock and stores its PDF
      // in the persistent invoice_files volume.
      notify(
        `Invoice ${invoice.invoice_number} saved. PDF is stored in the local Docker volume.`
      );

      setCart([]);
      setDiscount('0');

      await refresh();
      await downloadInvoice(invoice.id);

      if (customer.phone.trim()) {
        try {
          await request(`/api/invoices/${invoice.id}/whatsapp-send`, {
            method: 'POST'
          });

          notify(
            `Invoice ${invoice.invoice_number} saved and submitted to WhatsApp. WhatsApp response received.`
          );
        } catch (e) {
          notify(
            `Invoice ${invoice.invoice_number} is saved and PDF stored. WhatsApp was NOT sent: ${e.message}`,
            true
          );
        }
      } else {
        notify(
          `Invoice ${invoice.invoice_number} saved and PDF stored. No WhatsApp number was entered, so it was not sent.`
        );
      }
    } catch (e) {
      notify(e.message, true);
    } finally {
      setBusy(false);
    }
  }

  async function downloadInvoice(id) {
    try {
      const r = await fetch(`${API}/api/invoices/${id}/pdf`);

      if (!r.ok) {
        throw new Error('Could not generate invoice PDF');
      }

      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');

      a.href = url;
      a.download = `invoice-${id}.pdf`;
      a.click();

      URL.revokeObjectURL(url);
    } catch (e) {
      notify(e.message, true);
    }
  }

  const filtered = products.filter(p =>
    `${p.name} ${p.sku} ${p.category || ''}`
      .toLowerCase()
      .includes(search.toLowerCase())
  );

  const nav = [
    ['dashboard', 'Dashboard'],
    ['billing', 'Billing / POS'],
    ['inventory', 'Inventory'],
    ['invoices', 'Invoices'],
    ['reports', 'Reports'],
    ['settings', 'Settings']
  ];

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">M</div>
          <div>
            <b>MICROWORLD</b>
            <small>COMPUTERS</small>
          </div>
        </div>

        <div className="side-label">WORKSPACE</div>

        {nav.map(([id, label]) => (
          <button
            key={id}
            className={`nav-item ${tab === id ? 'selected' : ''}`}
            onClick={() => setTab(id)}
          >
            <span className="nav-dot" />
            {label}
          </button>
        ))}

        <div className="side-bottom">
          <span className="status-dot" />
          Local database connected
          <div className="side-small">Docker POC · Local network</div>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div>
            <div className="crumb">
              MICROWORLD COMPUTERS / {tab.toUpperCase()}
            </div>
            <h1>{nav.find(x => x[0] === tab)?.[1]}</h1>
          </div>

          <div className="top-right">
            <span className="local-pill">● LOCAL POC</span>
            <button className="refresh" onClick={refresh}>
              ↻ Refresh
            </button>
          </div>
        </header>

        {message && (
          <div className={`notice ${error ? 'bad' : ''}`}>
            <span>{error ? '!' : '✓'}</span>
            {message}
            <button onClick={() => setMessage('')}>×</button>
          </div>
        )}

        {tab === 'dashboard' && (
          <>
            <div className="welcome">
              <div>
                <span className="eyebrow">BUSINESS OVERVIEW</span>
                <h2>Welcome to Microworld Computers</h2>
                <p>
                  Your live billing and inventory overview. Only your saved
                  records are shown.
                </p>
              </div>

              <button
                className="primary"
                onClick={() => setTab('billing')}
              >
                ＋ Create new bill
              </button>
            </div>

            <div className="stats">
              <Stat
                label="Total products"
                value={dash?.product_count ?? '—'}
                hint="Active inventory"
              />
              <Stat
                label="Low stock items"
                value={dash?.low_stock_count ?? '—'}
                hint="At or below reorder level"
              />
              <Stat
                label="Invoices created"
                value={dash?.invoice_count ?? '—'}
                hint="Saved invoices"
              />
              <Stat
                label="Total sales"
                value={money(dash?.sales_total)}
                hint="All recorded invoices"
              />
            </div>

            <section className="panel">
              <div className="panel-head">
                <div>
                  <h3>Recent invoices</h3>
                  <p>Latest bills created in this system</p>
                </div>

                <button
                  className="text-btn"
                  onClick={() => setTab('invoices')}
                >
                  View all →
                </button>
              </div>

              <InvoiceTable
                invoices={dash?.recent_invoices || []}
                onDownload={downloadInvoice}
              />
            </section>
          </>
        )}

        {tab === 'inventory' && (
          <>
            <div className="page-intro">
              <div>
                <h2>Inventory management</h2>
                <p>
                  Add products and maintain actual stock quantities and prices.
                </p>
              </div>
            </div>

            <div className="two-col">
              <section className="panel">
                <h3>Add a product</h3>

                <form className="form-grid" onSubmit={addProduct}>
                  {[
                    ['sku', 'SKU / Barcode', 'text'],
                    ['name', 'Product name', 'text'],
                    ['category', 'Category', 'text'],
                    ['unit', 'Unit (pcs, box...)', 'text'],
                    ['purchase_price', 'Purchase price (₹)', 'number'],
                    ['selling_price', 'Selling price (₹)', 'number'],
                    ['gst_rate', 'GST rate (%)', 'number'],
                    ['stock_qty', 'Opening stock', 'number'],
                    ['low_stock_threshold', 'Low stock alert quantity', 'number']
                  ].map(([k, l, t]) => (
                    <label key={k}>
                      {l}
                      <input
                        required={!['category', 'low_stock_threshold'].includes(k)}
                        type={t}
                        min="0"
                        step={t === 'number' ? '0.01' : undefined}
                        value={form[k]}
                        onChange={e =>
                          setForm({ ...form, [k]: e.target.value })
                        }
                      />
                    </label>
                  ))}

                  <button className="primary full" disabled={busy}>
                    Save product
                  </button>
                </form>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <div>
                    <h3>Product list</h3>
                    <p>{products.length} saved products</p>
                  </div>

                  <input
                    className="search"
                    placeholder="Search products..."
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                  />
                </div>

                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Product</th>
                        <th>SKU</th>
                        <th>Sell price</th>
                        <th>GST</th>
                        <th>Stock</th>
                      </tr>
                    </thead>

                    <tbody>
                      {filtered.map(p => (
                        <tr key={p.id}>
                          <td>
                            <b>{p.name}</b>
                            <small>{p.category || '—'}</small>
                          </td>
                          <td>{p.sku}</td>
                          <td>{money(p.selling_price)}</td>
                          <td>{p.gst_rate}%</td>
                          <td>
                            <span
                              className={
                                Number(p.stock_qty) <= Number(p.low_stock_threshold)
                                  ? 'stock-low'
                                  : 'stock-ok'
                              }
                            >
                              {p.stock_qty} {p.unit}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  {!filtered.length && (
                    <Empty text="No products found. Add your actual products to begin." />
                  )}
                </div>
              </section>
            </div>
          </>
        )}

        {tab === 'billing' && (
          <>
            <div className="page-intro">
              <div>
                <h2>Create a customer bill</h2>
                <p>
                  Select products, confirm customer details and generate the
                  invoice.
                </p>
              </div>
            </div>

            <div className="pos-grid">
              <section className="panel">
                <div className="panel-head">
                  <div>
                    <h3>Choose products</h3>
                    <p>Available stock only</p>
                  </div>

                  <input
                    className="search"
                    placeholder="Search name or SKU..."
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                  />
                </div>

                <div className="product-grid">
                  {filtered.map(p => (
                    <button
                      key={p.id}
                      className="product-card"
                      disabled={Number(p.stock_qty) <= 0}
                      onClick={() => addToCart(p)}
                    >
                      <b>{p.name}</b>
                      <span>{p.sku}</span>
                      <strong>{money(p.selling_price)}</strong>
                      <small>
                        GST {p.gst_rate}% · Stock {p.stock_qty}
                      </small>
                      <em>＋ Add</em>
                    </button>
                  ))}
                </div>

                {!filtered.length && (
                  <Empty text="No products in inventory. Add products before billing." />
                )}
              </section>

              <section className="panel bill-panel">
                <h3>Bill details</h3>

                <label>
                  Business GST registration
                  <select
                    value={sellerProfile}
                    onChange={e => setSellerProfile(e.target.value)}
                  >
                    {businesses.map(b => (
                      <option key={b.id} value={b.id}>
                        {b.label}
                      </option>
                    ))}
                  </select>
                </label>

                {businesses
                  .filter(b => b.id === sellerProfile)
                  .map(b => (
                    <div className="seller-preview" key={b.id}>
                      <b>{b.name || 'Business details not configured'}</b>
                      <small>GSTIN: {b.gstin || 'Not configured'}</small>
                      <small>
                        {b.address || 'Add registered address in .env'}
                      </small>
                      <small>
                        {b.state} · State code {b.state_code}
                      </small>
                    </div>
                  ))}

                <label>
                  Customer name
                  <input
                    value={customer.name}
                    onChange={e =>
                      setCustomer({ ...customer, name: e.target.value })
                    }
                    placeholder="Customer name"
                  />
                </label>

                <label>
                  WhatsApp number
                  <input
                    value={customer.phone}
                    onChange={e =>
                      setCustomer({ ...customer, phone: e.target.value })
                    }
                    placeholder="91XXXXXXXXXX (country code + number)"
                  />
                </label>

                <label>
                  Place of supply / State
                  <input
                    value={customer.state}
                    onChange={e =>
                      setCustomer({ ...customer, state: e.target.value })
                    }
                  />
                </label>

                <label className="check-line">
                  <input
                    type="checkbox"
                    checked={interstate}
                    onChange={e => setInterstate(e.target.checked)}
                  />
                  Interstate supply (IGST)
                </label>

                <div className="cart-list">
                  {cart.map(x => (
                    <div className="cart-line" key={x.product_id}>
                      <div>
                        <b>{x.name}</b>
                        <small>
                          {money(x.price)} each · GST {x.gst}%
                        </small>
                      </div>

                      <div className="stepper">
                        <button
                          onClick={() =>
                            setCart(c =>
                              c.map(y =>
                                y.product_id === x.product_id
                                  ? {
                                      ...y,
                                      quantity: Math.max(1, y.quantity - 1)
                                    }
                                  : y
                              )
                            )
                          }
                        >
                          −
                        </button>

                        <b>{x.quantity}</b>

                        <button
                          onClick={() =>
                            setCart(c =>
                              c.map(y =>
                                y.product_id === x.product_id
                                  ? {
                                      ...y,
                                      quantity: Math.min(
                                        y.available,
                                        y.quantity + 1
                                      )
                                    }
                                  : y
                              )
                            )
                          }
                        >
                          ＋
                        </button>

                        <button
                          className="remove"
                          onClick={() =>
                            setCart(c =>
                              c.filter(y => y.product_id !== x.product_id)
                            )
                          }
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  ))}

                  {!cart.length && (
                    <Empty text="Your bill is empty. Select products to add them." />
                  )}
                </div>

                <label>
                  Discount (₹)
                  <input
                    type="number"
                    min="0"
                    max={subtotal}
                    step="0.01"
                    value={discount}
                    onChange={e => setDiscount(e.target.value)}
                  />
                </label>

                <div className="bill-totals">
                  <div>
                    <span>Subtotal</span>
                    <b>{money(subtotal)}</b>
                  </div>

                  <div>
                    <span>Estimated GST</span>
                    <b>{money(estimatedTax)}</b>
                  </div>

                  <div>
                    <span>Discount</span>
                    <b>− {money(discount)}</b>
                  </div>

                  <div className="grand">
                    <span>Estimated total</span>
                    <b>{money(estimatedTotal)}</b>
                  </div>
                </div>

                <button
                  className="primary full"
                  disabled={busy || !cart.length}
                  onClick={createBill}
                >
                  {busy
                    ? 'Processing…'
                    : 'Generate bill & send on WhatsApp'}
                </button>

                <p className="fineprint">
                  On success: invoice is saved in PostgreSQL, stock is reduced
                  and a PDF is stored in the persistent Docker volume. If
                  WhatsApp API is configured and the recipient is eligible
                  under WhatsApp messaging rules, the PDF is sent automatically.
                  Otherwise the app reports the exact send failure.
                </p>
              </section>
            </div>
          </>
        )}

        {tab === 'invoices' && (
          <section className="panel">
            <div className="panel-head">
              <div>
                <h3>Invoice history</h3>
                <p>Invoices stored in your database</p>
              </div>

              <span className="count">{invoices.length} invoices</span>
            </div>

            <InvoiceTable
              invoices={invoices}
              onDownload={downloadInvoice}
            />
          </section>
        )}

        {tab === 'reports' && (
          <>
            <div className="stats">
              <Stat
                label="Recorded sales"
                value={money(dash?.sales_total)}
                hint="Sum of saved invoices"
              />
              <Stat
                label="Invoices"
                value={dash?.invoice_count ?? 0}
                hint="All time"
              />
              <Stat
                label="Products"
                value={dash?.product_count ?? 0}
                hint="Active items"
              />
              <Stat
                label="Low stock"
                value={dash?.low_stock_count ?? 0}
                hint="Review replenishment"
              />
            </div>

            <section className="panel">
              <h3>Inventory valuation</h3>
              <p className="muted">
                Based on current stock and saved purchase prices.
              </p>

              <h2>
                {money(
                  products.reduce(
                    (s, p) =>
                      s +
                      Number(p.stock_qty) * Number(p.purchase_price),
                    0
                  )
                )}
              </h2>

              <p className="muted">
                This is an estimated purchase-cost value, not an accounting
                valuation report.
              </p>
            </section>
          </>
        )}

        {tab === 'settings' && (
          <section className="panel settings">
            <h3>Business & integration settings</h3>

            <p>
              Set these values in the project's <code>.env</code> file and
              restart the containers.
            </p>

            <div className="setting-row">
              <b>Two business GST registrations</b>
              <span>
                BUSINESS_1_* and BUSINESS_2_* values in .env; each invoice
                stores a snapshot of the selected seller details.
              </span>
            </div>

            <div className="setting-row">
              <b>WhatsApp Cloud API</b>
              <span>
                WHATSAPP_ACCESS_TOKEN · WHATSAPP_PHONE_NUMBER_ID ·
                WHATSAPP_API_VERSION
              </span>
            </div>

            <div className="setting-row">
              <b>Invoice PDF storage</b>
              <span>
                Persistent Docker volume: invoice_files (mounted at
                /app/generated)
              </span>
            </div>

            <div className="setting-row">
              <b>Database</b>
              <span>
                PostgreSQL 16 · Persistent Docker volume: postgres_data
              </span>
            </div>

            <a
              href={`${API}/docs`}
              target="_blank"
              rel="noreferrer"
            >
              Open backend API documentation ↗
            </a>

            <p className="warning-note">
              This is a local proof of concept. It does not yet include user
              login/roles, edit/void/return workflows, database migrations,
              backups, or accountant-verified GST invoice rules. Do not
              treat it as production statutory billing until those are
              implemented and validated.
            </p>
          </section>
        )}

        <footer>
          MICROWORLD COMPUTERS · Billing & Inventory · Local POC
        </footer>
      </main>
    </div>
  );
}

function Stat({ label, value, hint }) {
  return (
    <div className="stat">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{hint}</small>
    </div>
  );
}

function Empty({ text }) {
  return <div className="empty">{text}</div>;
}

function InvoiceTable({ invoices, onDownload }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Invoice no.</th>
            <th>Date</th>
            <th>Customer</th>
            <th>Phone</th>
            <th>Total</th>
            <th>PDF</th>
          </tr>
        </thead>

        <tbody>
          {invoices.map(i => (
            <tr key={i.id}>
              <td>
                <b>{i.invoice_number}</b>
              </td>
              <td>{new Date(i.created_at).toLocaleString('en-IN')}</td>
              <td>{i.customer_name}</td>
              <td>{i.customer_phone || '—'}</td>
              <td>
                <b>{money(i.total)}</b>
              </td>
              <td>
                <button
                  className="download"
                  onClick={() => onDownload(i.id)}
                >
                  Download PDF
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {!invoices.length && (
        <Empty text="No invoices have been generated yet. Your real invoices will appear here." />
      )}
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
