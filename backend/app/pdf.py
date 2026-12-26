"""A4 GST tax invoice styled to closely match the customer-provided paper format.

Business identity/bank fields are read from environment variables. Fields not
captured by the current data model (customer GSTIN/address, HSN/SAC, PO etc.)
are intentionally left blank rather than fabricated.
"""
import os
import json
from decimal import Decimal
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import (
    SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, KeepTogether
)
from . import models

INK = colors.HexColor("#222222")
GRID = colors.HexColor("#888888")
LIGHT = colors.HexColor("#f4f4f4")


def _env(name: str, default: str = "") -> str:
    return os.getenv(name, default).strip()


def _p(value, style):
    value = "" if value is None else str(value)
    return Paragraph(escape(value).replace("\n", "<br/>"), style)

def _markup(value, style):
    return Paragraph(str(value), style)


def _money(value) -> str:
    return f"{Decimal(value or 0):,.2f}"


def _number_words(n: int) -> str:
    ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
            "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen",
            "Seventeen", "Eighteen", "Nineteen"]
    tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"]
    def under_thousand(x):
        out = []
        if x >= 100:
            out += [ones[x // 100], "Hundred"]
            x %= 100
        if x >= 20:
            out.append(tens[x // 10])
            if x % 10:
                out.append(ones[x % 10])
        elif x:
            out.append(ones[x])
        return " ".join(v for v in out if v)
    if n == 0:
        return "Zero"
    parts = []
    for divisor, label in [(10000000, "Crore"), (100000, "Lakh"), (1000, "Thousand")]:
        q, n = divmod(n, divisor)
        if q:
            parts.append(f"{_number_words(q)} {label}")
    if n:
        parts.append(under_thousand(n))
    return " ".join(parts)


def amount_in_words(value) -> str:
    amount = Decimal(value or 0).quantize(Decimal("0.01"))
    rupees = int(amount)
    paise = int((amount - rupees) * 100)
    result = f"Indian Rupees {_number_words(rupees)}"
    if paise:
        result += f" and {_number_words(paise)} Paise"
    return result + " Only"


def make_invoice_pdf(invoice: models.Invoice) -> str:
    output_dir = _env("INVOICE_STORAGE_DIR", "generated")
    os.makedirs(output_dir, exist_ok=True)
    safe_number = "".join(c for c in invoice.invoice_number if c.isalnum() or c in "-_")
    path = os.path.join(output_dir, f"{safe_number}.pdf")

    doc = SimpleDocTemplate(
        path, pagesize=A4, rightMargin=13*mm, leftMargin=13*mm,
        topMargin=10*mm, bottomMargin=10*mm,
        title=f"Tax Invoice {invoice.invoice_number}",
        author=_env("BUSINESS_NAME", "Microworld Computers"),
    )
    base = getSampleStyleSheet()
    tiny = ParagraphStyle("tiny", parent=base["Normal"], fontName="Helvetica", fontSize=6.5, leading=8, textColor=INK)
    small = ParagraphStyle("small", parent=tiny, fontSize=7.2, leading=9)
    bold = ParagraphStyle("bold", parent=small, fontName="Helvetica-Bold")
    center = ParagraphStyle("center", parent=bold, alignment=TA_CENTER, fontSize=9)
    right = ParagraphStyle("right", parent=small, alignment=TA_RIGHT)
    section = ParagraphStyle("section", parent=bold, fontSize=7.5, leading=9)

    try:
        seller_data = json.loads(invoice.seller_snapshot or "{}")
    except (TypeError, ValueError):
        seller_data = {}
    business = seller_data.get("name") or _env("BUSINESS_NAME", "Microworld Computers")
    seller_lines = [business.upper(), seller_data.get("address", _env("BUSINESS_ADDRESS")),
                    f"GSTIN/UIN : {seller_data.get('gstin', _env('BUSINESS_GSTIN'))}",
                    f"State Name : {seller_data.get('state', _env('BUSINESS_STATE', 'Karnataka'))}  Code : {seller_data.get('state_code', _env('BUSINESS_STATE_CODE', '29'))}",
                    f"Contact : {seller_data.get('phone', _env('BUSINESS_PHONE'))}", f"E-Mail : {seller_data.get('email', _env('BUSINESS_EMAIL'))}"]
    seller_lines = [line for line in seller_lines if line.strip()]
    seller = _p("\n".join(seller_lines), small)

    buyer_name = invoice.customer_name or ""
    buyer_lines = [buyer_name.upper(), _env("CUSTOMER_BILLING_ADDRESS"),
                   f"GSTIN/UIN : {_env('CUSTOMER_GSTIN')}",
                   f"State Name : {invoice.place_of_supply or ''}"]
    buyer = _p("\n".join([x for x in buyer_lines if x.strip()]), small)

    date_text = invoice.created_at.strftime("%d-%b-%y") if invoice.created_at else ""
    header_left = Table([
        [seller],
        [_markup("<b>Consignee (Ship to)</b>", section)],
        [buyer],
        [_markup("<b>Buyer (Bill to)</b>", section)],
        [buyer],
    ], colWidths=[88*mm])
    header_left.setStyle(TableStyle([
        ("BOX", (0,0), (-1,-1), .45, GRID), ("INNERGRID", (0,0), (-1,-1), .35, GRID),
        ("VALIGN", (0,0), (-1,-1), "TOP"), ("LEFTPADDING", (0,0), (-1,-1), 4),
        ("RIGHTPADDING", (0,0), (-1,-1), 4), ("TOPPADDING", (0,0), (-1,-1), 3),
        ("BOTTOMPADDING", (0,0), (-1,-1), 3),
    ]))
    right_rows = [
        [_p("Invoice No.", tiny), _p("Dated", tiny)],
        [_markup(f"<b>{escape(invoice.invoice_number)}</b>", small), _markup(f"<b>{date_text}</b>", small)],
        [_p("Delivery Note", tiny), _p("Mode/Terms of Payment", tiny)],
        ["", ""],
        [_p("Reference No. & Date", tiny), _p("Other References", tiny)],
        [_p(escape(invoice.invoice_number) + "  " + date_text, small), ""],
        [_p("Buyer's Order No.", tiny), _p("Dated", tiny)],
        ["", ""],
        [_p("Dispatch Doc No.", tiny), _p("Delivery Note Date", tiny)],
        ["", ""],
        [_p("Dispatched through", tiny), _p("Destination", tiny)],
        ["", ""],
        [_p("Terms of Delivery", tiny), ""], ["", ""],
    ]
    header_right = Table(right_rows, colWidths=[44*mm, 44*mm], rowHeights=[6*mm,8*mm,6*mm,6*mm,6*mm,7*mm,6*mm,6*mm,6*mm,6*mm,6*mm,6*mm,6*mm,9*mm])
    header_right.setStyle(TableStyle([
        ("BOX", (0,0), (-1,-1), .45, GRID), ("INNERGRID", (0,0), (-1,-1), .35, GRID),
        ("VALIGN", (0,0), (-1,-1), "TOP"), ("LEFTPADDING", (0,0), (-1,-1), 4),
        ("RIGHTPADDING", (0,0), (-1,-1), 3), ("TOPPADDING", (0,0), (-1,-1), 2),
        ("BOTTOMPADDING", (0,0), (-1,-1), 1),
    ]))

    story = [
        _markup("<b>TAX INVOICE</b> <font size='6'>(ORIGINAL FOR RECIPIENT)</font>", center),
        Spacer(1, 2*mm),
        Table([[header_left, header_right]], colWidths=[88*mm, 88*mm], style=TableStyle([
            ("VALIGN", (0,0), (-1,-1), "TOP"), ("LEFTPADDING", (0,0), (-1,-1), 0),
            ("RIGHTPADDING", (0,0), (-1,-1), 0), ("TOPPADDING", (0,0), (-1,-1), 0),
            ("BOTTOMPADDING", (0,0), (-1,-1), 0),
        ])),
        Spacer(1, 2*mm),
    ]

    data = [[_markup("Sl<br/>No.", tiny), _p("Description of Goods", tiny), _p("HSN/SAC", tiny),
             _p("Quantity", tiny), _p("Rate", tiny), _p("per", tiny), _p("Amount", tiny)]]
    for idx, item in enumerate(invoice.items, 1):
        desc = escape(item.product_name)
        if item.sku:
            desc += f"<br/><font size='6'>SKU: {escape(item.sku)}</font>"
        data.append([_p(str(idx), small), Paragraph(desc, small), "",
                     _p(f"{item.quantity} NOS", right), _p(_money(item.unit_price), right),
                     _p("NOS", tiny), _p(_money(item.taxable_value), right)])
    taxable_total = Decimal(invoice.subtotal or 0) - Decimal(invoice.discount or 0)
    cgst_rate = (Decimal(invoice.cgst or 0) * 100 / taxable_total).quantize(Decimal("0.01")) if invoice.cgst and taxable_total else Decimal("0")
    sgst_rate = (Decimal(invoice.sgst or 0) * 100 / taxable_total).quantize(Decimal("0.01")) if invoice.sgst and taxable_total else Decimal("0")
    data.append(["", _markup("<b>OUTPUT CGST</b>", right), "", "", _p(f"{cgst_rate:g}" if invoice.cgst else "", right), _p("%", tiny), _p(_money(invoice.cgst), right)])
    data.append(["", _markup("<b>OUTPUT SGST</b>", right), "", "", _p(f"{sgst_rate:g}" if invoice.sgst else "", right), _p("%", tiny), _p(_money(invoice.sgst), right)])
    if invoice.igst:
        data.append(["", _markup("<b>OUTPUT IGST</b>", right), "", "", "", _p("%", tiny), _p(_money(invoice.igst), right)])
    if invoice.discount:
        data.append(["", _p("Discount", right), "", "", "", "", _p("-" + _money(invoice.discount), right)])
    qty_total = sum((Decimal(x.quantity) for x in invoice.items), Decimal("0"))
    data.append(["", _markup("<b>Total</b>", right), "", _markup(f"<b>{qty_total} NOS</b>", right), "", "", _markup(f"<b>Rs. {_money(invoice.total)}</b>", right)])
    items_table = Table(data, colWidths=[8*mm, 69*mm, 17*mm, 22*mm, 20*mm, 10*mm, 30*mm], repeatRows=1)
    items_table.setStyle(TableStyle([
        ("BOX", (0,0), (-1,-1), .45, GRID), ("INNERGRID", (0,0), (-1,-1), .3, GRID),
        ("VALIGN", (0,0), (-1,-1), "TOP"), ("ALIGN", (0,0), (0,-1), "CENTER"),
        ("ALIGN", (2,1), (-1,-1), "RIGHT"), ("BACKGROUND", (0,0), (-1,0), LIGHT),
        ("LINEABOVE", (0,-1), (-1,-1), .6, GRID),
        ("LEFTPADDING", (0,0), (-1,-1), 3), ("RIGHTPADDING", (0,0), (-1,-1), 3),
        ("TOPPADDING", (0,0), (-1,-1), 3), ("BOTTOMPADDING", (0,0), (-1,-1), 3),
    ]))
    story += [items_table, Spacer(1, 1.5*mm)]
    story.append(_markup(f"<b>Amount Chargeable (in words):</b> {escape(amount_in_words(invoice.total))}", small))

    tax_rows = [[_p("HSN/SAC", tiny), _p("Taxable Value", tiny), _p("CGST Rate", tiny),
                 _p("CGST Amount", tiny), _p("SGST/UTGST Rate", tiny), _p("SGST Amount", tiny), _p("Total Tax Amount", tiny)]]
    tax_rows.append(["", _p(_money(invoice.subtotal - invoice.discount), right),
                     _p("-" if invoice.igst else f"{cgst_rate:g}%", right), _p(_money(invoice.cgst), right),
                     _p("-" if invoice.igst else f"{sgst_rate:g}%", right), _p(_money(invoice.sgst), right),
                     _p(_money(invoice.cgst + invoice.sgst + invoice.igst), right)])
    if invoice.igst:
        tax_rows[0][2] = _p("IGST Rate", tiny)
        tax_rows[0][3] = _p("IGST Amount", tiny)
        tax_rows[0][4] = ""
        tax_rows[0][5] = ""
        tax_rows[1][2] = _p(f"{(Decimal(invoice.igst or 0) * 100 / taxable_total).quantize(Decimal('0.01')):g}%" if taxable_total else "", right)
        tax_rows[1][3] = _p(_money(invoice.igst), right)
        tax_rows[1][4] = tax_rows[1][5] = ""
    tax_rows.append([_markup("<b>Total</b>", tiny), _markup(f"<b>{_money(invoice.subtotal - invoice.discount)}</b>", right), "", "", "", "", _markup(f"<b>{_money(invoice.cgst + invoice.sgst + invoice.igst)}</b>", right)])
    tax_table = Table(tax_rows, colWidths=[24*mm, 25*mm, 21*mm, 25*mm, 29*mm, 24*mm, 28*mm])
    tax_table.setStyle(TableStyle([
        ("BOX", (0,0), (-1,-1), .4, GRID), ("INNERGRID", (0,0), (-1,-1), .3, GRID),
        ("VALIGN", (0,0), (-1,-1), "MIDDLE"), ("ALIGN", (1,1), (-1,-1), "RIGHT"),
        ("LEFTPADDING", (0,0), (-1,-1), 2), ("RIGHTPADDING", (0,0), (-1,-1), 2),
        ("TOPPADDING", (0,0), (-1,-1), 3), ("BOTTOMPADDING", (0,0), (-1,-1), 3),
    ]))
    story += [tax_table, Spacer(1, 1.5*mm),
              _markup(f"<b>Tax Amount (in words):</b> {escape(amount_in_words(invoice.cgst + invoice.sgst + invoice.igst))}", small),
              Spacer(1, 8*mm)]

    pan = seller_data.get("pan", _env("BUSINESS_PAN"))
    bank_lines = [f"A/c Holder's Name : {seller_data.get('bank_account_name', _env('BUSINESS_BANK_ACCOUNT_NAME'))}",
                  f"Bank Name : {seller_data.get('bank_name', _env('BUSINESS_BANK_NAME'))}",
                  f"A/c No. : {seller_data.get('bank_account_number', _env('BUSINESS_BANK_ACCOUNT_NUMBER'))}",
                  f"Branch & IFSC Code : {seller_data.get('bank_branch', _env('BUSINESS_BANK_BRANCH'))}  {seller_data.get('bank_ifsc', _env('BUSINESS_BANK_IFSC'))}"]
    declaration = "We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct."
    footer = Table([
        [_markup(f"<b>Company's PAN :</b> {escape(pan)}", small), _markup("<b>Company's Bank Details</b>", small)],
        [_markup(f"<b>Declaration</b><br/>{escape(declaration)}", small), _p("<br/>".join(escape(x) for x in bank_lines if x.strip()), small)],
        [_p("Customer's Seal and Signature", tiny), _markup(f"<b>for {escape(business.upper())}</b>", right)],
        ["", _p("<br/><br/><br/>Authorised Signatory", right)],
    ], colWidths=[88*mm, 88*mm], rowHeights=[8*mm, 20*mm, 10*mm, 16*mm])
    footer.setStyle(TableStyle([
        ("BOX", (0,0), (-1,-1), .45, GRID), ("INNERGRID", (0,0), (-1,-1), .35, GRID),
        ("VALIGN", (0,0), (-1,-1), "TOP"), ("LEFTPADDING", (0,0), (-1,-1), 4),
        ("RIGHTPADDING", (0,0), (-1,-1), 4), ("TOPPADDING", (0,0), (-1,-1), 3),
        ("BOTTOMPADDING", (0,0), (-1,-1), 3),
    ]))
    story += [footer, Spacer(1, 2*mm), _p("This is a Computer Generated Invoice", center)]
    doc.build(story)
    return path
