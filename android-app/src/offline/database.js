import { Capacitor } from '@capacitor/core';
import { CapacitorSQLite, SQLiteConnection } from '@capacitor-community/sqlite';

const sqlite = new SQLiteConnection(CapacitorSQLite);
const DB_NAME = 'microworld_offline';
let connectionPromise;

const statements = [
  `CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY, server_id INTEGER, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    category TEXT, unit TEXT NOT NULL DEFAULT 'pcs', purchase_price TEXT NOT NULL DEFAULT '0',
    selling_price TEXT NOT NULL DEFAULT '0', gst_rate TEXT NOT NULL DEFAULT '0',
    stock_qty TEXT NOT NULL DEFAULT '0', low_stock_threshold TEXT NOT NULL DEFAULT '5',
    active INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS invoices (
    id TEXT PRIMARY KEY, server_id INTEGER, invoice_number TEXT NOT NULL UNIQUE,
    customer_name TEXT NOT NULL, customer_phone TEXT, place_of_supply TEXT NOT NULL,
    seller_profile_id TEXT NOT NULL, seller_snapshot TEXT NOT NULL,
    is_interstate INTEGER NOT NULL, subtotal TEXT NOT NULL, discount TEXT NOT NULL,
    cgst TEXT NOT NULL, sgst TEXT NOT NULL, igst TEXT NOT NULL, total TEXT NOT NULL,
    created_at TEXT NOT NULL, sync_status TEXT NOT NULL DEFAULT 'pending', sync_error TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS invoice_items (
    id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL REFERENCES invoices(id),
    product_id TEXT NOT NULL, product_name TEXT NOT NULL, sku TEXT NOT NULL,
    quantity TEXT NOT NULL, unit_price TEXT NOT NULL, gst_rate TEXT NOT NULL,
    taxable_value TEXT NOT NULL, tax_amount TEXT NOT NULL, line_total TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS stock_movements (
    id TEXT PRIMARY KEY, product_id TEXT NOT NULL, product_name TEXT NOT NULL,
    movement_type TEXT NOT NULL, quantity TEXT NOT NULL, previous_stock TEXT NOT NULL,
    new_stock TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_stock_movements_product ON stock_movements(product_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS sync_outbox (
    id TEXT PRIMARY KEY, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
    operation TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_invoices_created_at ON invoices(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice_id ON invoice_items(invoice_id)`,
  `CREATE INDEX IF NOT EXISTS idx_outbox_created_at ON sync_outbox(created_at)`
];

async function openDatabase() {
  if (!Capacitor.isNativePlatform()) throw new Error('Open the Android build to use local SQLite storage.');
  const consistency = await sqlite.checkConnectionsConsistency();
  const connected = (await sqlite.isConnection(DB_NAME, false)).result;
  const db = consistency.result && connected
    ? await sqlite.retrieveConnection(DB_NAME, false)
    : await sqlite.createConnection(DB_NAME, false, 'no-encryption', 1, false);
  await db.open();
  for (const sql of statements) await db.execute(sql);
  await db.run("INSERT OR IGNORE INTO app_meta(key,value) VALUES('schema_version','1')");
  return db;
}

export function getOfflineDatabase() {
  if (!connectionPromise) connectionPromise = openDatabase();
  return connectionPromise;
}
