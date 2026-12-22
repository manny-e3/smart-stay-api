import * as bookingService from '../services/booking.service.js';
import * as paymentService from '../services/payment.service.js';
import * as guestAccountService from '../services/guestAccount.service.js';
import { badRequest } from '../utils/errors.js';

/** Base URL this request came in on (honours the optional /api prefix). */
export const baseUrlOf = (req) => `${req.protocol}://${req.get('host')}${req.originalUrl.startsWith('/api/') ? '/api' : ''}`;

const metaOf = (req) => ({ ip: req.ip, userAgent: req.headers['user-agent'], baseUrl: baseUrlOf(req) });

/** GET /guest/rooms/catalog */
export async function catalog(req, res) {
  const hotelId = req.query.hotelId ? Number(req.query.hotelId) : null;
  const arrival = req.query.arrival ? String(req.query.arrival) : null;
  const departure = req.query.departure ? String(req.query.departure) : null;
  res.json({
    success: true,
    data: await bookingService.getCatalog(Number.isFinite(hotelId) ? hotelId : null, {
      arrival,
      departure,
      baseUrl: `${req.protocol}://${req.get('host')}`,
    }),
  });
}

/**
 * POST /guest/bookings
 *   paymentMethod paystack | flutterwave → 200 { paymentRequired: true, authorizationUrl, reference } (no booking yet)
 *   paymentMethod pay_at_hotel           → 201 reservation confirmation
 */
export async function create(req, res) {
  // Only onboarded guests (signed in, with an ID on file) can book. Name and email come from the account.
  const account = await guestAccountService.assertIdOnFile(req.guest.guestId);
  const input = req.valid.body;
  const body = {
    ...input,
    guest: {
      id: account.id,
      firstName: account.first_name,
      lastName: account.last_name || '',
      email: account.email,
      phone: input.guest?.phone || account.phone || undefined,
      notes: input.guest?.notes,
    },
  };
  if (!body.guest.email) throw badRequest('Add an email address to your account before booking.');

  if (body.paymentMethod !== 'pay_at_hotel') {
    const { data, message } = await paymentService.startBookingPayment(body, metaOf(req));
    return res.json({ success: true, data, message });
  }
  const { data, message } = await bookingService.createPayAtHotelBooking(body, metaOf(req));
  res.status(201).json({ success: true, data, message });
}

/** POST /guest/payments/verify { reference } → { status: paid|pending|failed|refunded, booking? } */
export async function verifyPayment(req, res) {
  const data = await paymentService.confirmPayment(req.valid.body.reference, { issueSession: true, meta: metaOf(req) });
  res.json({ success: true, data, message: data.message });
}

/** GET /guest/payments/:provider/callback — the browser lands here after the provider's checkout page. */
export async function paymentCallback(req, res) {
  const html = await paymentService.callbackPage(req.params.provider, req.query);
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
  res.type('html').send(html);
}

/** POST /guest/payments/:provider/webhook — server-to-server event from the provider. */
export async function paymentWebhook(req, res) {
  await paymentService.handleWebhook(req.params.provider, req.rawBody, req.headers, { ip: req.ip });
  res.sendStatus(200);
}

/** GET /guest/bookings/my */
export async function myBookings(req, res) {
  res.json({ success: true, data: await bookingService.getMyBookings(req.guest.guestId) });
}
