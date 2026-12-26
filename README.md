# Microworld Computers — Billing & Inventory POC

This project is a real-data proof of concept. It does not seed demo products, customers or invoices. The database starts empty; add your own inventory before billing.

## Included in this build
- Navy/white responsive dashboard, billing/POS, inventory, invoice history, reports and settings screens.
- PostgreSQL-backed product and invoice records.
- Stock checks and stock deduction in the same database transaction as invoice creation.
- Invoice PDF generated at bill creation and stored in the persistent Docker volume `invoice_files`.
- Invoice history and PDF download.
- WhatsApp Cloud API document upload + send attempt after bill creation when credentials are configured.
- Discount allocated proportionally across taxable invoice lines before GST is calculated.

## Run on Windows with Docker Desktop
1. Copy `.env.example` to `.env` in this folder.
2. Set a strong database password in `.env` and use the same password in `DATABASE_URL` (the compose file's PostgreSQL password must match; see note below).
3. Set your business name, address and GSTIN. Keep WhatsApp values blank until Meta WhatsApp Cloud API is configured.
4. In PowerShell, from this folder run:

   ```powershell
   docker compose up --build -d
   docker compose ps
   ```

5. Open `http://localhost:5173`. API docs: `http://localhost:8000/docs`.

The Compose file currently uses the local POC database username/password `billing` / `billing_dev_password`. If you change the password, change `POSTGRES_PASSWORD` in `docker-compose.yml` to the same value. Do not publish this POC directly to the internet.

## WhatsApp automatic invoice sending
Automatic sending is implemented through Meta WhatsApp Business Cloud API:
- Set `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` and `WHATSAPP_API_VERSION` in `.env`.
- Use a valid recipient number including country code (India: `91` + 10-digit mobile number).
- The recipient must have provided the required opt-in. WhatsApp's customer-service window and approved-template rules apply. This implementation sends a document message; outside the permitted service window Meta may reject it unless the required approved template flow is used.
- If WhatsApp is not configured or Meta rejects the request, the invoice remains saved and the UI reports that WhatsApp was not sent. The app does not report a successful send unless Meta returns a successful API response.

## Persistent local storage
- PostgreSQL records: Docker volume `postgres_data`.
- Generated invoice PDFs: Docker volume `invoice_files`, mounted inside the API container at `/app/generated`.
- `docker compose down` preserves named volumes. `docker compose down -v` deletes them. Back up both volumes before any reset or migration.

## Important limitations before live/production use
This remains a POC, not a certified production billing system. It does not yet have authentication/roles, audit trail, edit/void/credit-note/returns, purchase receiving, payment reconciliation, database migrations, scheduled backups, GST e-invoice/e-way bill integration, or accountant/legal validation of invoice wording and tax treatment. GST rates, place of supply, registration details and invoice requirements must be verified for the actual business. WhatsApp message templates and delivery status webhooks are not implemented. A successful API response means accepted by WhatsApp, not proof that the recipient read the message.


## GST invoice print layout

The generated PDF now uses an A4 portrait tax-invoice layout based on the paper invoice reference: seller/buyer blocks, invoice metadata grid, goods table, GST breakup, amount-in-words, PAN/bank/declaration and signature footer. Configure the optional `BUSINESS_*` fields in `.env.example`/`.env` to populate your real business details. No sample seller, bank, customer, GSTIN or HSN data is inserted.

The current database schema does not yet capture customer billing address/GSTIN or product HSN/SAC, so those cells remain blank until those fields are added to product/customer records.


## Two seller GST registrations
Billing / POS includes a seller registration selector. Configure actual values in `.env` using `BUSINESS_1_*` and `BUSINESS_2_*` keys. Business 1 supports legacy `BUSINESS_*` values as a fallback. Each invoice stores a snapshot of the selected seller details so later edits do not change older invoices. Name, GSTIN and address are required for the selected profile. No sample GST numbers or addresses are supplied.
