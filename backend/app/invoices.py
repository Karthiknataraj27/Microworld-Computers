from decimal import Decimal, ROUND_HALF_UP
from datetime import datetime
from fastapi import HTTPException
from sqlalchemy.orm import Session
from . import models, schemas

PAISE = Decimal('0.01')
def money(v: Decimal) -> Decimal:
    return Decimal(v).quantize(PAISE, rounding=ROUND_HALF_UP)

def create_invoice(db: Session, payload: schemas.InvoiceCreate, seller_snapshot: dict):
    product_ids = sorted({line.product_id for line in payload.items})
    products = {p.id: p for p in db.query(models.Product).filter(models.Product.id.in_(product_ids)).with_for_update().all()}
    if len(products) != len(product_ids):
        raise HTTPException(404, 'One or more products were not found')

    prepared = []
    subtotal = Decimal('0.00')
    for line in payload.items:
        product = products[line.product_id]
        if not product.active:
            raise HTTPException(400, f'{product.name} is inactive')
        if product.stock_qty < line.quantity:
            raise HTTPException(400, f'Insufficient stock for {product.name}. Available: {product.stock_qty}')
        price = line.unit_price if line.unit_price is not None else product.selling_price
        gross_taxable = money(price * line.quantity)
        subtotal += gross_taxable
        prepared.append((product, line.quantity, price, gross_taxable))

    subtotal = money(subtotal)
    discount = money(payload.discount)
    if discount > subtotal:
        raise HTTPException(400, 'Discount cannot exceed subtotal')

    # Allocate the invoice discount proportionally across taxable line values before GST.
    # The final line receives the rounding remainder so allocated discount equals invoice discount exactly.
    remaining_discount = discount
    cgst = sgst = igst = Decimal('0.00')
    invoice = models.Invoice(
        invoice_number=f"INV-{datetime.now().strftime('%Y%m%d')}-{datetime.now().strftime('%H%M%S%f')[-6:]}",
        customer_name=payload.customer_name.strip(), customer_phone=payload.customer_phone,
        place_of_supply=payload.place_of_supply, is_interstate=payload.is_interstate,
        seller_profile_id=payload.seller_profile_id, seller_snapshot=__import__("json").dumps(seller_snapshot),
        subtotal=subtotal, discount=discount, cgst=0, sgst=0, igst=0, total=0
    )
    for index, (product, qty, price, gross_taxable) in enumerate(prepared):
        if index == len(prepared) - 1:
            line_discount = remaining_discount
        elif subtotal:
            line_discount = money(discount * gross_taxable / subtotal)
            line_discount = min(line_discount, remaining_discount)
        else:
            line_discount = Decimal('0.00')
        remaining_discount -= line_discount
        taxable = money(gross_taxable - line_discount)
        tax = money(taxable * product.gst_rate / Decimal('100'))
        if payload.is_interstate:
            igst += tax
        else:
            line_cgst = money(tax / Decimal('2'))
            cgst += line_cgst
            sgst += tax - line_cgst
        product.stock_qty -= qty
        invoice.items.append(models.InvoiceItem(
            product_id=product.id, product_name=product.name, sku=product.sku,
            quantity=qty, unit_price=price, gst_rate=product.gst_rate,
            taxable_value=taxable, tax_amount=tax, line_total=money(taxable + tax)
        ))
    invoice.cgst, invoice.sgst, invoice.igst = money(cgst), money(sgst), money(igst)
    invoice.total = money(subtotal - discount + invoice.cgst + invoice.sgst + invoice.igst)
    db.add(invoice)
    db.commit()
    db.refresh(invoice)
    return invoice
