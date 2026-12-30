import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { getOfflineDatabase } from './offline/database.js';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import './style.css';

const money = n => '₹' + Number(n || 0).toFixed(2);
const uid = () => globalThis.crypto?.randomUUID?.() || ('mw-' + Date.now() + '-' + Math.random().toString(16).slice(2));
const pdfMoney = value => Number(value || 0).toLocaleString('en-IN', {minimumFractionDigits:2, maximumFractionDigits:2});
function amountWords(value) {
  const n = Math.round(Number(value || 0) * 100) / 100;
  const ones = ['', 'One','Two','Three','Four','Five','Six','Seven','Eight','Nine','Ten','Eleven','Twelve','Thirteen','Fourteen','Fifteen','Sixteen','Seventeen','Eighteen','Nineteen'];
  const tens = ['', '', 'Twenty','Thirty','Forty','Fifty','Sixty','Seventy','Eighty','Ninety'];
  const under = x => {
    const out=[]; if(x>=100){out.push(ones[Math.floor(x/100)],'Hundred');x%=100;}
    if(x>=20){out.push(tens[Math.floor(x/10)]);if(x%10)out.push(ones[x%10]);}
    else if(x)out.push(ones[x]); return out.join(' ');
  };
  const words = x => {
    if(!x)return 'Zero';
    const parts=[]; for(const [d,l] of [[10000000,'Crore'],[100000,'Lakh'],[1000,'Thousand']]){const q=Math.floor(x/d);x%=d;if(q)parts.push(words(q)+' '+l);}
    if(x)parts.push(under(x)); return parts.join(' ');
  };
  const rupees=Math.floor(n), paise=Math.round((n-rupees)*100);
  return 'Indian Rupees '+words(rupees)+(paise?' and '+words(paise)+' Paise':'')+' Only';
}


function App() {
  const [db, setDb] = useState(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('billing');
  const [products, setProducts] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [cart, setCart] = useState([]);
  const [customer, setCustomer] = useState('Walk-in Customer');
  const [phone, setPhone] = useState('');
  const [place, setPlace] = useState('Karnataka');
  const [seller, setSeller] = useState('business_1');
  const [discount, setDiscount] = useState('0');
  const [productForm, setProductForm] = useState({sku:'',name:'',selling_price:'',gst_rate:'18',stock_qty:'0',unit:'pcs'});
  const [stockForm, setStockForm] = useState({product_id:'',movement_type:'add',quantity:'1',reason:''});
  const [profiles, setProfiles] = useState([
    {id:'business_1',name:'',gstin:'',address:'',state:'Karnataka',state_code:'29'},
    {id:'business_2',name:'',gstin:'',address:'',state:'Karnataka',state_code:'29'}
  ]);

  async function refresh(database) {
    const p = await database.query('SELECT * FROM products WHERE active=1 ORDER BY name');
    const i = await database.query('SELECT * FROM invoices ORDER BY created_at DESC');
    setProducts(p.values || []);
    setInvoices(i.values || []);
  }

  useEffect(() => {
    (async () => {
      try {
        const database = await getOfflineDatabase();
        setDb(database);
        // Restore the two seller GST registrations saved on this device.
        // Keep defaults only when no saved profile record exists.
        const savedProfiles = await database.query(
          "SELECT value FROM app_meta WHERE key='seller_profiles' LIMIT 1"
        );
        const rawProfiles = savedProfiles.values?.[0]?.value;
        if (rawProfiles) {
          try {
            const parsed = JSON.parse(rawProfiles);
            if (Array.isArray(parsed) && parsed.length === 2 &&
                parsed.every(p => p && typeof p === 'object' && p.id &&
                  ['business_1','business_2'].includes(p.id))) {
              setProfiles(parsed.map(p => ({
                id: p.id, name: String(p.name || ''), gstin: String(p.gstin || ''),
                address: String(p.address || ''), state: String(p.state || 'Karnataka'),
                state_code: String(p.state_code || '29')
              })));
            } else {
              setError('Saved GST registration data is invalid. Please review GST setup.');
            }
          } catch {
            setError('Saved GST registration data could not be read. Please review GST setup.');
          }
        }
        await refresh(database);
        setReady(true);
      } catch (e) {
        setError(e?.message || 'Unable to open the local database.');
      }
    })();
  }, []);

  const selectedProfile = profiles.find(p => p.id === seller) || profiles[0];
  const totals = useMemo(() => {
    const subtotal = cart.reduce((s, x) => s + x.qty * x.price, 0);
    const disc = Math.min(Math.max(0, Number(discount) || 0), subtotal);
    const taxable = subtotal - disc;
    const tax = cart.reduce((s, x) => s + (x.qty * x.price) * x.gst / 100, 0);
    const allocatedTax = subtotal ? tax * taxable / subtotal : 0;
    const interstate = place.trim().toLowerCase() !== (selectedProfile.state || 'Karnataka').trim().toLowerCase();
    return {subtotal,disc,tax:allocatedTax,cgst:interstate?0:allocatedTax/2,sgst:interstate?0:allocatedTax/2,igst:interstate?allocatedTax:0,total:taxable+allocatedTax,interstate};
  }, [cart, discount, place, selectedProfile]);

  async function saveProduct(e) {
    e.preventDefault();
    if (!productForm.sku.trim() || !productForm.name.trim()) return setError('Enter product SKU and name.');
    try {
      await db.run('INSERT INTO products(id,sku,name,unit,selling_price,gst_rate,stock_qty,updated_at) VALUES(?,?,?,?,?,?,?,?)',
        [uid(),productForm.sku.trim(),productForm.name.trim(),productForm.unit,productForm.selling_price,productForm.gst_rate,productForm.stock_qty,new Date().toISOString()]);
      setProductForm({sku:'',name:'',selling_price:'',gst_rate:'18',stock_qty:'0',unit:'pcs'});
      await refresh(db); setError('');
    } catch (e) { setError(e?.message || 'Could not save product. SKU may already exist.'); }
  }

  async function adjustStock(e) {
    e.preventDefault();
    const product = products.find(p => p.id === stockForm.product_id);
    const quantity = Number(stockForm.quantity);
    if (!product) return setError('Select a product for the stock adjustment.');
    if (!Number.isFinite(quantity) || quantity <= 0) return setError('Enter a stock quantity greater than zero.');
    if (!stockForm.reason.trim()) return setError('Enter a reason for the stock adjustment.');
    const previous = Number(product.stock_qty);
    const next = stockForm.movement_type === 'set' ? quantity
      : stockForm.movement_type === 'remove' ? previous - quantity : previous + quantity;
    if (next < 0) return setError('Stock cannot be reduced below zero.');
    const id = uid();
    const now = new Date().toISOString();
    try {
      await db.beginTransaction();
      await db.run('UPDATE products SET stock_qty=?,updated_at=? WHERE id=? AND active=1',
        [String(next), now, product.id], false);
      await db.run('INSERT INTO stock_movements(id,product_id,product_name,movement_type,quantity,previous_stock,new_stock,reason,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
        [id,product.id,product.name,stockForm.movement_type,String(quantity),String(previous),String(next),stockForm.reason.trim(),now], false);
      await db.run('INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at) VALUES(?,?,?,?,?,?)',
        [uid(),'stock_movement',id,'create',JSON.stringify({id,product_id:product.id,product_name:product.name,movement_type:stockForm.movement_type,quantity:String(quantity),previous_stock:String(previous),new_stock:String(next),reason:stockForm.reason.trim(),created_at:now}),now], false);
      await db.commitTransaction();
      setStockForm({product_id:'',movement_type:'add',quantity:'1',reason:''});
      await refresh(db);
      setError('Stock updated and adjustment recorded on this phone.');
    } catch (err) {
      try { await db.rollbackTransaction(); } catch {}
      setError(err?.message || 'Stock adjustment failed.');
    }
  }

  function addToCart(product) {
    setCart(old => {
      const found = old.find(x => x.product_id === product.id);
      if (found) return old.map(x => x.product_id === product.id ? {...x,qty:x.qty+1} : x);
      return [...old,{product_id:product.id,name:product.name,sku:product.sku,qty:1,price:Number(product.selling_price),gst:Number(product.gst_rate)}];
    });
  }

  async function saveInvoice() {
    if (!cart.length) return setError('Add at least one product.');
    if (!selectedProfile.name.trim() || !selectedProfile.gstin.trim() || !selectedProfile.address.trim()) {
      setTab('settings'); return setError('Complete the selected seller GST profile before saving an invoice.');
    }
    if (cart.some(x => x.qty <= 0 || !Number.isFinite(x.price))) return setError('Check item quantities and prices.');
    const id = uid();
    const now = new Date().toISOString();
    const invoiceNo = 'LOCAL-' + id.replace(/[^a-zA-Z0-9]/g,'').slice(-12).toUpperCase();
    const snapshot = JSON.stringify(selectedProfile);
    try {
      // Use the SQLite plugin transaction API; raw BEGIN/COMMIT SQL is not
      // tracked by the plugin's transaction state and can fail on Android.
      await db.beginTransaction();

      // Validate inventory inside the same transaction before writing anything.
      for (const item of cart) {
        const stockResult = await db.query(
          'SELECT stock_qty FROM products WHERE id=? AND active=1',
          [item.product_id]
        );
        const available = Number(stockResult.values?.[0]?.stock_qty);
        if (!Number.isFinite(available) || available < item.qty) {
          throw new Error(`Insufficient stock for ${item.name}. Available: ${Number.isFinite(available) ? available : 0}, requested: ${item.qty}.`);
        }
      }

      await db.run('INSERT INTO invoices(id,invoice_number,customer_name,customer_phone,place_of_supply,seller_profile_id,seller_snapshot,is_interstate,subtotal,discount,cgst,sgst,igst,total,created_at,sync_status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [id,invoiceNo,customer.trim()||'Walk-in Customer',phone.trim(),place.trim(),seller,snapshot,totals.interstate?1:0,totals.subtotal.toFixed(2),totals.disc.toFixed(2),totals.cgst.toFixed(2),totals.sgst.toFixed(2),totals.igst.toFixed(2),totals.total.toFixed(2),now,'pending'], false);
      for (const item of cart) {
        const taxable = item.qty * item.price;
        const tax = taxable * item.gst / 100;
        await db.run('INSERT INTO invoice_items(id,invoice_id,product_id,product_name,sku,quantity,unit_price,gst_rate,taxable_value,tax_amount,line_total) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
          [uid(),id,item.product_id,item.name,item.sku,String(item.qty),item.price.toFixed(2),String(item.gst),taxable.toFixed(2),tax.toFixed(2),(taxable+tax).toFixed(2)], false);
        const stockUpdate = await db.run(
          'UPDATE products SET stock_qty=CAST(stock_qty AS REAL)-? WHERE id=? AND active=1 AND CAST(stock_qty AS REAL)>=?',
          [String(item.qty), item.product_id, String(item.qty)]
        , false);
        if (stockUpdate.changes?.changes === 0) {
          throw new Error(`Stock changed or is insufficient for ${item.name}. Invoice was not saved.`);
        }
      }
      await db.run('INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at) VALUES(?,?,?,?,?,?)',
        [uid(),'invoice',id,'create',JSON.stringify({id,invoice_number:invoiceNo,customer_name:customer,customer_phone:phone,place_of_supply:place,seller_profile_id:seller,seller_snapshot:selectedProfile,is_interstate:totals.interstate,subtotal:totals.subtotal.toFixed(2),discount:totals.disc.toFixed(2),cgst:totals.cgst.toFixed(2),sgst:totals.sgst.toFixed(2),igst:totals.igst.toFixed(2),total:totals.total.toFixed(2),items:cart}),now], false);
      await db.commitTransaction();
      setCart([]); setDiscount('0'); setCustomer('Walk-in Customer'); setPhone('');
      await refresh(db); setTab('history'); setError('');
    } catch (e) {
      try { await db.rollbackTransaction(); } catch {}
      setError(e?.message || 'Invoice could not be saved.');
    }
  }


  async function saveInvoicePdf(invoice) {
    try {
      const itemResult = await db.query('SELECT * FROM invoice_items WHERE invoice_id=? ORDER BY rowid', [invoice.id]);
      const items = itemResult.values || [];
      if (!items.length) throw new Error('No invoice items found for this invoice.');
      let sellerInfo = {};
      try { sellerInfo = JSON.parse(invoice.seller_snapshot || '{}'); } catch {}
      const doc = new jsPDF({orientation:'portrait',unit:'mm',format:'a4'});
      const pageWidth = doc.internal.pageSize.getWidth();
      const left = 13;
      doc.setFont('helvetica','bold'); doc.setFontSize(13);
      doc.text('TAX INVOICE', pageWidth/2, 12, {align:'center'});
      doc.setFont('helvetica','normal'); doc.setFontSize(7);
      doc.text('(ORIGINAL FOR RECIPIENT)', pageWidth/2, 16, {align:'center'});
      doc.setDrawColor(120); doc.setLineWidth(.25);
      doc.rect(left,20,88,47); doc.rect(101,20,96,47);
      doc.setFont('helvetica','bold'); doc.setFontSize(9);
      doc.text(String(sellerInfo.name || 'Microworld Computers').toUpperCase(),left+3,25);
      doc.setFont('helvetica','normal'); doc.setFontSize(7);
      const sellerLines=[sellerInfo.address||'', 'GSTIN/UIN : '+(sellerInfo.gstin||''), 'State Name : '+(sellerInfo.state||'')+'  Code : '+(sellerInfo.state_code||''), 'Contact : '+(sellerInfo.phone||''), 'E-Mail : '+(sellerInfo.email||'')].filter(Boolean);
      let sy=30; sellerLines.forEach(line=>{doc.text(String(line),left+3,sy);sy+=4;});
      doc.setFont('helvetica','bold'); doc.text('Consignee / Buyer (Bill to)',left+3,51);
      doc.setFont('helvetica','normal'); doc.text(String(invoice.customer_name||''),left+3,56);
      doc.text('Place of Supply: '+String(invoice.place_of_supply||''),left+3,61);
      const dateText=new Date(invoice.created_at).toLocaleDateString('en-IN');
      doc.setFont('helvetica','bold'); doc.text('Invoice No.',104,26); doc.text('Dated',151,26);
      doc.setFont('helvetica','normal'); doc.text(String(invoice.invoice_number),104,32); doc.text(dateText,151,32);
      doc.setFont('helvetica','bold'); doc.text('Customer phone',104,41); doc.setFont('helvetica','normal'); doc.text(String(invoice.customer_phone||''),104,47);
      doc.setFont('helvetica','bold'); doc.text('Seller GSTIN',151,41); doc.setFont('helvetica','normal'); doc.text(String(sellerInfo.gstin||''),151,47);
      const body=items.map((it,index)=>[String(index+1),String(it.product_name||''),String(it.sku||''),String(it.quantity||''),pdfMoney(it.unit_price),'NOS',pdfMoney(it.taxable_value)]);
      body.push(['','OUTPUT CGST','','','', '',pdfMoney(invoice.cgst)]);
      body.push(['','OUTPUT SGST','','','', '',pdfMoney(invoice.sgst)]);
      if(Number(invoice.igst)>0) body.push(['','OUTPUT IGST','','','', '',pdfMoney(invoice.igst)]);
      if(Number(invoice.discount)>0) body.push(['','Discount','','','','','-'+pdfMoney(invoice.discount)]);
      body.push(['','TOTAL','','','','','Rs. '+pdfMoney(invoice.total)]);
      autoTable(doc,{startY:72,head:[['Sl No.','Description of Goods','SKU','Qty','Rate','Per','Amount']],body,theme:'grid',styles:{font:'helvetica',fontSize:7,cellPadding:2,textColor:35,lineColor:130,lineWidth:.15},headStyles:{fillColor:[244,244,244],textColor:35,fontStyle:'bold'},columnStyles:{0:{cellWidth:10},1:{cellWidth:55},2:{cellWidth:20},3:{cellWidth:15},4:{cellWidth:22},5:{cellWidth:12},6:{cellWidth:30,halign:'right'}},margin:{left,right:13}});
      let y=doc.lastAutoTable.finalY+6;
      doc.setFont('helvetica','bold'); doc.setFontSize(7); doc.text('Amount Chargeable (in words):',left,y);
      doc.setFont('helvetica','normal'); doc.text(amountWords(invoice.total),left+39,y);
      y+=8;
      const taxable=Math.max(0,Number(invoice.subtotal||0)-Number(invoice.discount||0));
      const taxTotal=Number(invoice.cgst||0)+Number(invoice.sgst||0)+Number(invoice.igst||0);
      const rate=taxable?taxTotal*100/taxable:0;
      autoTable(doc,{startY:y,head:[['Taxable Value','CGST','SGST','IGST','Total Tax']],body:[[pdfMoney(taxable),pdfMoney(invoice.cgst)+' ('+(Number(invoice.cgst)?(rate/2).toFixed(2):'0')+'%)',pdfMoney(invoice.sgst)+' ('+(Number(invoice.sgst)?(rate/2).toFixed(2):'0')+'%)',pdfMoney(invoice.igst),pdfMoney(taxTotal)]],theme:'grid',styles:{font:'helvetica',fontSize:7,cellPadding:2},headStyles:{fillColor:[244,244,244],textColor:35},margin:{left,right:13}});
      y=doc.lastAutoTable.finalY+7;
      doc.setFont('helvetica','bold');doc.text('Tax Amount (in words):',left,y);
      doc.setFont('helvetica','normal');doc.text(amountWords(taxTotal),left+34,y);
      y+=12;
      if(y>245){doc.addPage();y=18;}
      doc.setDrawColor(120);doc.rect(left,y,88,35);doc.rect(101,y,96,35);
      doc.setFont('helvetica','bold');doc.text('Declaration',left+3,y+5);
      doc.setFont('helvetica','normal');doc.setFontSize(7);
      doc.text(doc.splitTextToSize('We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.',82),left+3,y+11);
      doc.setFont('helvetica','bold');doc.text('For '+String(sellerInfo.name||'Microworld Computers').toUpperCase(),194,y+6,{align:'right'});
      doc.setFont('helvetica','normal');doc.text('Authorised Signatory',194,y+29,{align:'right'});
      doc.setFontSize(7);doc.text('This is a Computer Generated Invoice',pageWidth/2,285,{align:'center'});
      const base64=doc.output('datauristring').split(',')[1];
      const fileName=String(invoice.invoice_number).replace(/[^a-zA-Z0-9_-]/g,'_')+'.pdf';
      const saved=await Filesystem.writeFile({path:'Microworld Computers/'+fileName,data:base64,directory:Directory.Documents,recursive:true});
      setError('PDF saved to Documents/Microworld Computers: '+fileName);
      try { await Share.share({title:'Tax invoice '+invoice.invoice_number,text:'Microworld Computers tax invoice',url:saved.uri,dialogTitle:'Share or open invoice PDF'}); } catch {}
    } catch(e) {
      setError(e?.message || 'Could not generate or save invoice PDF.');
    }
  }

  async function saveProfiles() {
    try {
      await db.run('INSERT OR REPLACE INTO app_meta(key,value) VALUES(?,?)',['seller_profiles',JSON.stringify(profiles)]);
      setError('Seller profiles saved on this device.'); 
    } catch(e) { setError(e?.message || 'Could not save seller profiles.'); }
  }

  if (!ready) return <main className="shell"><header><div className="brand-mark">MW</div><div><h1>Microworld Computers</h1><p>Offline billing · Android</p></div></header><section className="panel"><h2>{error ? 'Database unavailable' : 'Opening secure local storage…'}</h2><p>{error || 'Preparing this device for offline billing.'}</p></section></main>;

  return <main className="shell">
    <header><div className="brand-mark">MW</div><div><h1>Microworld Computers</h1><p>Offline billing · Android</p></div><span className="offline-pill">● Offline ready</span></header>
    <nav className="tabs"><button className={tab==='billing'?'active':''} onClick={()=>setTab('billing')}>New bill</button><button className={tab==='products'?'active':''} onClick={()=>setTab('products')}>Products</button><button className={tab==='history'?'active':''} onClick={()=>setTab('history')}>Invoices</button><button className={tab==='settings'?'active':''} onClick={()=>setTab('settings')}>GST setup</button></nav>
    {error && <div className="alert" role="status">{error}<button onClick={()=>setError('')}>Dismiss</button></div>}
    {tab==='billing' && <><section className="panel"><div className="section-head"><h2>Create invoice</h2><span className="muted">Saved on this phone</span></div>
      <label>Seller registration<select value={seller} onChange={e=>setSeller(e.target.value)}>{profiles.map(p=><option key={p.id} value={p.id}>{p.name || (p.id==='business_1'?'GST Registration 1':'GST Registration 2')}</option>)}</select></label>
      <div className="two"><label>Customer name<input value={customer} onChange={e=>setCustomer(e.target.value)}/></label><label>Phone<input value={phone} onChange={e=>setPhone(e.target.value)} inputMode="tel"/></label></div>
      <label>Place of supply (state)<input value={place} onChange={e=>setPlace(e.target.value)}/></label></section>
      <section className="panel"><div className="section-head"><h2>Add items</h2><button className="link" onClick={()=>setTab('products')}>Manage products</button></div>
      {products.length===0?<p className="muted">No products saved yet. Add products in the Products tab.</p>:<div className="product-grid">{products.map(p=><button className="product-tile" key={p.id} onClick={()=>addToCart(p)}><strong>{p.name}</strong><span>{p.sku}</span><b>{money(p.selling_price)}</b><small>GST {p.gst_rate}% · Stock {p.stock_qty}</small></button>)}</div>}
      {cart.length>0 && <><h3>Bill items</h3>{cart.map(item=><div className="cart-row" key={item.product_id}><div><strong>{item.name}</strong><small>{money(item.price)} · GST {item.gst}%</small></div><div className="qty"><button onClick={()=>setCart(c=>c.map(x=>x.product_id===item.product_id?{...x,qty:Math.max(0,x.qty-1)}:x).filter(x=>x.qty>0))}>−</button><b>{item.qty}</b><button onClick={()=>setCart(c=>c.map(x=>x.product_id===item.product_id?{...x,qty:x.qty+1}:x))}>+</button></div></div>)}
      <label>Discount (₹)<input type="number" min="0" value={discount} onChange={e=>setDiscount(e.target.value)}/></label>
      <div className="totals"><div><span>Subtotal</span><b>{money(totals.subtotal)}</b></div><div><span>Discount</span><b>− {money(totals.disc)}</b></div><div><span>{totals.interstate?'IGST':'CGST + SGST'}</span><b>{money(totals.tax)}</b></div><div className="grand"><span>Total</span><b>{money(totals.total)}</b></div></div>
      <button className="primary full" onClick={saveInvoice}>Save invoice offline</button></>}</section></>}
    {tab==='products' && <section className="panel"><h2>Product inventory</h2><form onSubmit={saveProduct} className="form-stack"><div className="two"><label>SKU<input required value={productForm.sku} onChange={e=>setProductForm({...productForm,sku:e.target.value})}/></label><label>Product name<input required value={productForm.name} onChange={e=>setProductForm({...productForm,name:e.target.value})}/></label></div><div className="three"><label>Price (₹)<input required type="number" min="0" step="0.01" value={productForm.selling_price} onChange={e=>setProductForm({...productForm,selling_price:e.target.value})}/></label><label>GST %<input required type="number" min="0" max="100" step="0.01" value={productForm.gst_rate} onChange={e=>setProductForm({...productForm,gst_rate:e.target.value})}/></label><label>Opening stock<input required type="number" min="0" step="0.001" value={productForm.stock_qty} onChange={e=>setProductForm({...productForm,stock_qty:e.target.value})}/></label></div><button className="primary">Save product</button></form><div className="list">{products.map(p=><div className="list-row" key={p.id}><div><strong>{p.name}</strong><small>{p.sku} · GST {p.gst_rate}%</small></div><div className="right"><b>{money(p.selling_price)}</b><small>Stock {p.stock_qty}</small></div></div>)}</div><hr/><h2>Modify stock</h2><p className="muted">Record stock received, damaged/removed stock, or set a corrected physical count. Each change is saved in local movement history and queued for future sync.</p><form onSubmit={adjustStock} className="form-stack"><label>Product<select required value={stockForm.product_id} onChange={e=>setStockForm({...stockForm,product_id:e.target.value})}><option value="">Select product</option>{products.map(p=><option key={p.id} value={p.id}>{p.name} · Current stock {p.stock_qty}</option>)}</select></label><div className="two"><label>Adjustment type<select value={stockForm.movement_type} onChange={e=>setStockForm({...stockForm,movement_type:e.target.value})}><option value="add">Add stock</option><option value="remove">Remove stock</option><option value="set">Set actual stock</option></select></label><label>{stockForm.movement_type==='set'?'Actual stock quantity':'Quantity'}<input required type="number" min="0.001" step="0.001" value={stockForm.quantity} onChange={e=>setStockForm({...stockForm,quantity:e.target.value})}/></label></div><label>Reason<input required value={stockForm.reason} onChange={e=>setStockForm({...stockForm,reason:e.target.value})} placeholder="Purchase, damaged, correction…"/></label><button className="primary">Save stock adjustment</button></form></section>}
    {tab==='history' && <section className="panel"><h2>Saved invoices</h2>{invoices.length===0?<p className="muted">No invoices saved on this device.</p>:<div className="list">{invoices.map(i=><div className="list-row" key={i.id}><div><strong>{i.invoice_number}</strong><small>{i.customer_name} · {new Date(i.created_at).toLocaleString()}</small><small className="pending">● Pending sync</small><button className="link" onClick={()=>saveInvoicePdf(i)}>Save / Share PDF</button></div><b>{money(i.total)}</b></div>)}</div>}</section>}
    {tab==='settings' && <section className="panel"><h2>GST registrations</h2><p className="muted">Enter your actual business details. These are stored locally on this phone.</p>{profiles.map((p,index)=><div className="profile" key={p.id}><h3>Registration {index+1}</h3>{['name','gstin','address','state','state_code'].map(field=><label key={field}>{({name:'Business name',gstin:'GSTIN',address:'Address',state:'State',state_code:'State code'})[field]}<input value={p[field]||''} onChange={e=>setProfiles(old=>old.map(x=>x.id===p.id?{...x,[field]:e.target.value}:x))}/></label>)}</div>)}<button className="primary full" onClick={saveProfiles}>Save GST registrations</button></section>}
    <footer>Device-local data · Offline PDF saving enabled · Sync is a future build stage</footer>
  </main>;
}

createRoot(document.getElementById('root')).render(<App />);
