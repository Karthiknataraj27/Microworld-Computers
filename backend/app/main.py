
import os
import re
import json
import httpx

from fastapi import FastAPI, Depends, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

from sqlalchemy import inspect, text
from sqlalchemy.orm import Session, joinedload

from .database import Base, engine, get_db
from . import models, schemas
from .invoices import create_invoice
from .pdf import make_invoice_pdf


# --------------------------------------------------
# DATABASE INITIALIZATION
# --------------------------------------------------

Base.metadata.create_all(bind=engine)


# Additive migration: preserve existing invoice records.
with engine.begin() as conn:
    cols = {
        c["name"]
        for c in inspect(engine).get_columns("invoices")
    }

    if "seller_profile_id" not in cols:
        conn.execute(
            text(
                "ALTER TABLE invoices "
                "ADD COLUMN seller_profile_id VARCHAR(20) "
                "NOT NULL DEFAULT 'business_1'"
            )
        )

    if "seller_snapshot" not in cols:
        conn.execute(
            text(
                "ALTER TABLE invoices "
                "ADD COLUMN seller_snapshot TEXT "
                "NOT NULL DEFAULT '{}'"
            )
        )


# --------------------------------------------------
# FASTAPI APPLICATION
# IMPORTANT: Create app BEFORE registering routes.
# --------------------------------------------------

app = FastAPI(
    title="Microworld Computers Billing API",
    version="1.0.0"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# --------------------------------------------------
# BUSINESS PROFILES
# --------------------------------------------------

def business_profiles():
    result = []

    for idx in (1, 2):
        prefix = f"BUSINESS_{idx}_"
        legacy = idx == 1

        defaults = {
            "NAME": os.getenv("BUSINESS_NAME", "Microworld Computers") if legacy else "",
            "GSTIN": os.getenv("BUSINESS_GSTIN", "") if legacy else "",
            "ADDRESS": os.getenv("BUSINESS_ADDRESS", "") if legacy else "",
            "STATE": os.getenv("BUSINESS_STATE", "Karnataka") if legacy else "Karnataka",
            "STATE_CODE": os.getenv("BUSINESS_STATE_CODE", "29") if legacy else "29",
            "PHONE": os.getenv("BUSINESS_PHONE", "") if legacy else "",
            "EMAIL": os.getenv("BUSINESS_EMAIL", "") if legacy else "",
            "PAN": os.getenv("BUSINESS_PAN", "") if legacy else "",
            "BANK_ACCOUNT_NAME": os.getenv("BUSINESS_BANK_ACCOUNT_NAME", "") if legacy else "",
            "BANK_NAME": os.getenv("BUSINESS_BANK_NAME", "") if legacy else "",
            "BANK_ACCOUNT_NUMBER": os.getenv("BUSINESS_BANK_ACCOUNT_NUMBER", "") if legacy else "",
            "BANK_BRANCH": os.getenv("BUSINESS_BANK_BRANCH", "") if legacy else "",
            "BANK_IFSC": os.getenv("BUSINESS_BANK_IFSC", "") if legacy else "",
        }

        profile = {
            "id": f"business_{idx}"
        }

        for key, default in defaults.items():
            profile[key.lower()] = os.getenv(
                prefix + key,
                default
            ).strip()

        profile["label"] = (
            profile["name"]
            or f"Business registration {idx} (configure in .env)"
        )

        result.append(profile)

    return result


# --------------------------------------------------
# HEALTH CHECK
# --------------------------------------------------

@app.get("/health")
def health():
    return {"status": "ok"}


# --------------------------------------------------
# BUSINESS REGISTRATIONS
# --------------------------------------------------

@app.get("/api/businesses")
def list_businesses():
    return business_profiles()


# --------------------------------------------------
# INVOICE RESPONSE HELPER
# --------------------------------------------------

def invoice_out(i):
    return {
        "id": i.id,
        "invoice_number": i.invoice_number,
        "customer_name": i.customer_name,
        "customer_phone": i.customer_phone,
        "total": str(i.total),
        "created_at": i.created_at.isoformat()
    }


# --------------------------------------------------
# DASHBOARD
# --------------------------------------------------

@app.get("/api/dashboard")
def dashboard(db: Session = Depends(get_db)):

    products = db.query(models.Product).filter_by(
        active=True
    ).all()

    invoices = db.query(models.Invoice).all()

    return {
        "product_count": len(products),
        "low_stock_count": sum(
            1 for p in products
            if p.stock_qty <= p.low_stock_threshold
        ),
        "invoice_count": len(invoices),
        "sales_total": str(
            sum((i.total for i in invoices), start=0)
        ),
        "recent_invoices": [
            invoice_out(i)
            for i in sorted(
                invoices,
                key=lambda x: x.created_at,
                reverse=True
            )[:8]
        ]
    }


# --------------------------------------------------
# PRODUCTS
# --------------------------------------------------

@app.post(
    "/api/products",
    response_model=schemas.ProductOut
)
def add_product(
    payload: schemas.ProductCreate,
    db: Session = Depends(get_db)
):

    if db.query(models.Product).filter_by(
        sku=payload.sku
    ).first():
        raise HTTPException(
            409,
            "SKU already exists"
        )

    product = models.Product(
        **payload.model_dump()
    )

    db.add(product)
    db.commit()
    db.refresh(product)

    return product


@app.get(
    "/api/products",
    response_model=list[schemas.ProductOut]
)
def list_products(db: Session = Depends(get_db)):

    return (
        db.query(models.Product)
        .filter_by(active=True)
        .order_by(models.Product.name)
        .all()
    )


# --------------------------------------------------
# CREATE INVOICE
# --------------------------------------------------

@app.post(
    "/api/invoices",
    response_model=schemas.InvoiceOut
)
def add_invoice(
    payload: schemas.InvoiceCreate,
    db: Session = Depends(get_db)
):

    profile = next(
        (
            p for p in business_profiles()
            if p["id"] == payload.seller_profile_id
        ),
        None
    )

    if (
        not profile
        or not profile["name"]
        or not profile["gstin"]
        or not profile["address"]
    ):
        raise HTTPException(
            400,
            "Configure the selected business name, GSTIN and address in .env before generating this invoice."
        )

    invoice = create_invoice(
        db,
        payload,
        profile
    )

    # Generate PDF after successful database commit.
    make_invoice_pdf(invoice)

    return invoice


# --------------------------------------------------
# INVOICE HISTORY
# --------------------------------------------------

@app.get("/api/invoices")
def list_invoices(db: Session = Depends(get_db)):

    rows = (
        db.query(models.Invoice)
        .order_by(models.Invoice.created_at.desc())
        .all()
    )

    return [
        invoice_out(i)
        for i in rows
    ]


# --------------------------------------------------
# DOWNLOAD INVOICE PDF
# --------------------------------------------------

@app.get("/api/invoices/{invoice_id}/pdf")
def invoice_pdf(
    invoice_id: int,
    db: Session = Depends(get_db)
):

    invoice = (
        db.query(models.Invoice)
        .options(joinedload(models.Invoice.items))
        .filter_by(id=invoice_id)
        .first()
    )

    if not invoice:
        raise HTTPException(
            404,
            "Invoice not found"
        )

    path = make_invoice_pdf(invoice)

    return FileResponse(
        path,
        media_type="application/pdf",
        filename=f"{invoice.invoice_number}.pdf"
    )


# --------------------------------------------------
# WHATSAPP INVOICE DELIVERY
# --------------------------------------------------

@app.post("/api/invoices/{invoice_id}/whatsapp-send")
async def whatsapp_send(
    invoice_id: int,
    db: Session = Depends(get_db)
):

    invoice = (
        db.query(models.Invoice)
        .options(joinedload(models.Invoice.items))
        .filter_by(id=invoice_id)
        .first()
    )

    if not invoice:
        raise HTTPException(
            404,
            "Invoice not found"
        )

    phone = re.sub(
        r"\D",
        "",
        invoice.customer_phone or ""
    )

    if not phone:
        raise HTTPException(
            400,
            "Customer WhatsApp number is missing. Invoice is saved; add a number to send it."
        )

    token = os.getenv(
        "WHATSAPP_ACCESS_TOKEN",
        ""
    ).strip()

    phone_id = os.getenv(
        "WHATSAPP_PHONE_NUMBER_ID",
        ""
    ).strip()

    if not token or not phone_id:
        raise HTTPException(
            503,
            "Invoice saved locally, but WhatsApp Cloud API is not configured. Add WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID to .env."
        )

    pdf_path = make_invoice_pdf(invoice)

    version = os.getenv(
        "WHATSAPP_API_VERSION",
        "v23.0"
    )

    base = (
        f"https://graph.facebook.com/"
        f"{version}/{phone_id}"
    )

    headers = {
        "Authorization": f"Bearer {token}"
    }

    try:

        async with httpx.AsyncClient(
            timeout=45
        ) as client:

            # Upload invoice PDF to WhatsApp.
            with open(pdf_path, "rb") as pdf:

                upload = await client.post(
                    f"{base}/media",
                    headers=headers,
                    data={
                        "messaging_product": "whatsapp",
                        "type": "application/pdf"
                    },
                    files={
                        "file": (
                            f"{invoice.invoice_number}.pdf",
                            pdf,
                            "application/pdf"
                        )
                    }
                )

            if upload.is_error:
                raise HTTPException(
                    502,
                    f"WhatsApp media upload failed: {upload.text[:500]}"
                )

            media_id = upload.json().get("id")

            if not media_id:
                raise HTTPException(
                    502,
                    "WhatsApp did not return a media ID"
                )

            # Send PDF document to customer.
            sent = await client.post(
                f"{base}/messages",
                headers={
                    **headers,
                    "Content-Type": "application/json"
                },
                json={
                    "messaging_product": "whatsapp",
                    "recipient_type": "individual",
                    "to": phone,
                    "type": "document",
                    "document": {
                        "id": media_id,
                        "filename": f"{invoice.invoice_number}.pdf",
                        "caption": (
                            f"Hello {invoice.customer_name}, "
                            f"please find your invoice "
                            f"{invoice.invoice_number}. "
                            f"Total: INR {invoice.total}. "
                            f"Thank you - "
                            f"{os.getenv('BUSINESS_NAME', 'Microworld Computers')}"
                        )
                    }
                }
            )

            if sent.is_error:
                raise HTTPException(
                    502,
                    f"WhatsApp send failed: {sent.text[:500]}"
                )

            return {
                "status": "sent_to_whatsapp_api",
                "invoice_number": invoice.invoice_number,
                "whatsapp_response": sent.json()
            }

    except httpx.HTTPError as exc:

        raise HTTPException(
            502,
            f"WhatsApp connection failed: {str(exc)}"
        )
