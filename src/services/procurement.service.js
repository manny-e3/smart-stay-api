import { db, transaction } from '../config/db.js';
import * as Procurement from '../models/procurement.model.js';
import * as Inventory from '../models/inventory.model.js';
import { sendEmail } from './notification.service.js';
import { badRequest, notFound } from '../utils/errors.js';

/** Vendors and purchase orders. Receiving goods adds them to inventory. */

const formatNaira = (amount) =>
  `₦${Number(amount || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const escapeHtml = (str) =>
  String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const listVendors = (hotelId = null) => Procurement.listActiveVendors(hotelId);

export async function createVendor({ companyName, contactName, email, phone, taxId, paymentTerms, address }, hotelId = 1) {
  if (!companyName) throw badRequest('companyName is required');
  const id = await Procurement.createVendor({
    hotel_id: hotelId ?? 1,
    company_name: companyName,
    contact_name: contactName || null,
    email: email || null,
    phone: phone || null,
    tax_id: taxId || null,
    payment_terms: paymentTerms || 'Net 30',
    address: address || null,
  });
  return { id, companyName };
}

export async function deleteVendor(id, hotelId = null) {
  const vendor = await Procurement.findVendor(id);
  if (!vendor || !vendor.is_active) throw notFound('Vendor');
  if (hotelId != null && vendor.hotel_id != null && Number(vendor.hotel_id) !== Number(hotelId)) {
    throw notFound('Vendor');
  }
  await Procurement.deactivateVendor(vendor.id);
  return { id: vendor.id, companyName: vendor.company_name };
}

export const listOrders = (filters) => Procurement.listOrders(filters);

export async function getOrder(id) {
  const po = await Procurement.findOrderWithVendor(id);
  if (!po) throw notFound('Purchase Order');
  return { ...po, items: await Procurement.orderItems(po.id) };
}

async function notifyVendorOfOrder({ poId, poNumber, totalAmount, expectedDeliveryDate, notes, vendorId, hotelId }) {
  try {
    const [vendor, items, hotel] = await Promise.all([
      Procurement.findVendor(vendorId),
      Procurement.orderItems(poId),
      db('hotels').where({ id: hotelId ?? 1 }).first('name', 'contact_email', 'contact_phone').catch(() => null),
    ]);
    const to = vendor?.email?.trim();
    if (!to) return { sent: false, reason: 'Vendor has no email address' };

    const hotelName = hotel?.name || 'SmartStay Hotel';
    const recipientName = vendor.contact_name || vendor.company_name || 'Vendor';
    const deliveryText = expectedDeliveryDate
      ? new Date(expectedDeliveryDate).toLocaleDateString('en-NG', { year: 'numeric', month: 'short', day: 'numeric' })
      : 'To be confirmed';

    const textLines = items.map(
      (it) =>
        `- ${it.item_name || `Item #${it.item_id}`}${it.item_sku ? ` (${it.item_sku})` : ''}: ${it.ordered_quantity} ${it.item_unit || 'unit(s)'} x ${formatNaira(it.unit_price)} = ${formatNaira(it.total_price)}`,
    );

    const text = [
      `Hello ${recipientName},`,
      '',
      `A new Purchase Order (${poNumber}) has been issued by ${hotelName}.`,
      '',
      `Vendor: ${vendor.company_name}`,
      `Payment Terms: ${vendor.payment_terms || 'Net 30'}`,
      `Expected Delivery: ${deliveryText}`,
      notes ? `Notes: ${notes}` : null,
      '',
      'Order Items:',
      ...textLines,
      '',
      `Order Total: ${formatNaira(totalAmount)}`,
      '',
      `Please confirm receipt of this order and advise on delivery schedule.`,
      '',
      `Regards,`,
      `${hotelName} Procurement Team`,
    ]
      .filter((l) => l !== null)
      .join('\n');

    const htmlRows = items
      .map(
        (it) => `
        <tr>
          <td style="padding:8px 10px;border-bottom:1px solid #e5e7eb;font-weight:600;color:#0b1f3a;">${escapeHtml(it.item_name || `Item #${it.item_id}`)}${it.item_sku ? `<div style="font-size:11px;color:#64748b;font-weight:400;">SKU: ${escapeHtml(it.item_sku)}</div>` : ''}</td>
          <td style="padding:8px 10px;border-bottom:1px solid #e5e7eb;text-align:center;">${escapeHtml(it.ordered_quantity)} ${escapeHtml(it.item_unit || '')}</td>
          <td style="padding:8px 10px;border-bottom:1px solid #e5e7eb;text-align:right;">${escapeHtml(formatNaira(it.unit_price))}</td>
          <td style="padding:8px 10px;border-bottom:1px solid #e5e7eb;text-align:right;font-weight:700;">${escapeHtml(formatNaira(it.total_price))}</td>
        </tr>`,
      )
      .join('');

    const html = `
      <div style="font-family:Arial,Helvetica,sans-serif;max-width:620px;margin:0 auto;color:#1e293b;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;">
        <div style="background:#0b1f3a;color:#ffffff;padding:20px 24px;">
          <div style="font-size:11px;letter-spacing:1.5px;text-transform:uppercase;color:#fed255;font-weight:700;">Purchase Order</div>
          <h2 style="margin:6px 0 0;font-size:20px;">${escapeHtml(poNumber)} — ${escapeHtml(hotelName)}</h2>
        </div>
        <div style="padding:20px 24px;font-size:14px;line-height:1.5;">
          <p style="margin-top:0;">Hello <strong>${escapeHtml(recipientName)}</strong>,</p>
          <p>Please find below a new purchase order issued by <strong>${escapeHtml(hotelName)}</strong>:</p>
          <table style="width:100%;border-collapse:collapse;margin:14px 0;font-size:13px;background:#f8fafc;border-radius:8px;">
            <tr><td style="padding:6px 10px;color:#64748b;">Supplier</td><td style="padding:6px 10px;font-weight:700;">${escapeHtml(vendor.company_name)}</td></tr>
            <tr><td style="padding:6px 10px;color:#64748b;">Payment Terms</td><td style="padding:6px 10px;font-weight:700;">${escapeHtml(vendor.payment_terms || 'Net 30')}</td></tr>
            <tr><td style="padding:6px 10px;color:#64748b;">Expected Delivery</td><td style="padding:6px 10px;font-weight:700;">${escapeHtml(deliveryText)}</td></tr>
            ${notes ? `<tr><td style="padding:6px 10px;color:#64748b;">Notes</td><td style="padding:6px 10px;">${escapeHtml(notes)}</td></tr>` : ''}
          </table>
          <table style="width:100%;border-collapse:collapse;font-size:13px;margin-top:16px;">
            <thead>
              <tr style="background:#f1f5f9;color:#475569;font-size:11px;text-transform:uppercase;">
                <th style="padding:8px 10px;text-align:left;">Item</th>
                <th style="padding:8px 10px;text-align:center;">Qty</th>
                <th style="padding:8px 10px;text-align:right;">Unit Price</th>
                <th style="padding:8px 10px;text-align:right;">Total</th>
              </tr>
            </thead>
            <tbody>${htmlRows}</tbody>
            <tfoot>
              <tr>
                <td colspan="3" style="padding:12px 10px;text-align:right;font-weight:700;color:#0b1f3a;">Order Total</td>
                <td style="padding:12px 10px;text-align:right;font-weight:700;font-size:15px;color:#0b1f3a;">${escapeHtml(formatNaira(totalAmount))}</td>
              </tr>
            </tfoot>
          </table>
          <p style="margin-top:20px;color:#475569;font-size:13px;">Please confirm receipt of this purchase order and advise on your delivery schedule.</p>
          <p style="margin-bottom:0;font-size:13px;">Regards,<br/><strong>${escapeHtml(hotelName)} Procurement Team</strong></p>
        </div>
      </div>`;

    const result = await sendEmail({
      to,
      subject: `Purchase Order ${poNumber} from ${hotelName}`,
      text,
      html,
      replyTo: hotel?.contact_email || undefined,
    });
    return result;
  } catch (err) {
    console.error(`[procurement] failed to email vendor for ${poNumber}:`, err.message);
    return { sent: false, reason: err.message };
  }
}

/** items: [{ itemId, orderedQuantity, unitPrice }] */
export async function createOrder({ vendorId, expectedDeliveryDate, notes, items = [] }, staffId, hotelId = 1) {
  if (!vendorId || !items.length) throw badRequest('vendorId and at least one item required');
  const poNumber = `PO-${Date.now().toString().slice(-6)}`;
  let totalAmount = 0;
  const lines = items.map((it) => {
    const lineTotal = Number(it.unitPrice) * Number(it.orderedQuantity);
    totalAmount += lineTotal;
    return { item_id: it.itemId, ordered_quantity: it.orderedQuantity, received_quantity: 0, unit_price: it.unitPrice, total_price: lineTotal };
  });

  const created = await transaction(async (trx) => {
    const poId = await Procurement.createOrder(
      {
        hotel_id: hotelId ?? 1,
        po_number: poNumber,
        vendor_id: vendorId,
        status: 'ordered',
        total_amount: Number(totalAmount.toFixed(2)),
        expected_delivery_date: expectedDeliveryDate || null,
        created_by_staff_id: staffId || null,
        notes: notes || null,
      },
      trx,
    );
    for (const line of lines) await Procurement.addOrderItem({ ...line, po_id: poId }, trx);
    return { id: poId, poNumber, totalAmount: Number(totalAmount.toFixed(2)) };
  });

  const emailResult = await notifyVendorOfOrder({
    poId: created.id,
    poNumber: created.poNumber,
    totalAmount: created.totalAmount,
    expectedDeliveryDate,
    notes,
    vendorId,
    hotelId,
  });

  return { ...created, emailSent: Boolean(emailResult?.sent), emailError: emailResult?.sent ? null : emailResult?.reason || null };
}

/** Books received goods into stock and marks the order received. receivedItems: [{ itemId, qtyReceived }] */
export async function receiveOrder(id, { receivedItems = [] }, staffId) {
  const po = await Procurement.findOrder(id);
  if (!po) throw notFound('Purchase Order');

  await transaction(async (trx) => {
    for (const line of receivedItems) {
      const poItem = await Procurement.findOrderItem(po.id, line.itemId, trx);
      if (!poItem) continue;
      const qty = Number(line.qtyReceived || poItem.ordered_quantity);
      await Procurement.updateOrderItem(poItem.id, { received_quantity: Math.min(poItem.ordered_quantity, poItem.received_quantity + qty) }, trx);
      await Inventory.increaseStock(line.itemId, qty, trx);
      await Inventory.addTransaction(
        {
          item_id: line.itemId,
          type: 'purchase_intake',
          quantity: qty,
          unit_cost: poItem.unit_price,
          total_value: Number((poItem.unit_price * qty).toFixed(2)),
          staff_id: staffId || null,
          notes: `Received from ${po.po_number}`,
          created_at: new Date(),
        },
        trx,
      );
    }
    await Procurement.updateOrder(po.id, { status: 'received', updated_at: new Date() }, trx);
  });
}
