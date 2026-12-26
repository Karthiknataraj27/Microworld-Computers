from decimal import Decimal
from pydantic import BaseModel, Field, ConfigDict

class ProductCreate(BaseModel):
    sku: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=180)
    category: str | None = None
    unit: str = "pcs"
    purchase_price: Decimal = Field(ge=0)
    selling_price: Decimal = Field(ge=0)
    gst_rate: Decimal = Field(ge=0, le=100)
    stock_qty: Decimal = Field(ge=0)
    low_stock_threshold: Decimal = Field(default=5, ge=0)

class ProductOut(ProductCreate):
    id: int
    model_config = ConfigDict(from_attributes=True)

class InvoiceLineIn(BaseModel):
    product_id: int
    quantity: Decimal = Field(gt=0)
    unit_price: Decimal | None = Field(default=None, ge=0)

class InvoiceCreate(BaseModel):
    customer_name: str = "Walk-in Customer"
    customer_phone: str | None = None
    place_of_supply: str = "Karnataka"
    seller_profile_id: str = Field(default="business_1", pattern="^business_[12]$")
    is_interstate: bool = False
    discount: Decimal = Field(default=0, ge=0)
    items: list[InvoiceLineIn] = Field(min_length=1)

class InvoiceOut(BaseModel):
    id: int
    invoice_number: str
    subtotal: Decimal
    discount: Decimal
    cgst: Decimal
    sgst: Decimal
    igst: Decimal
    total: Decimal
    model_config = ConfigDict(from_attributes=True)
