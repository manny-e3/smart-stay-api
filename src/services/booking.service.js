import * as Room from '../models/room.model.js';
import * as Stay from '../models/stay.model.js';
import * as Folio from '../models/folio.model.js';
import { badRequest, conflict } from '../utils/errors.js';
import { startSession } from './guestAuth.service.js';
import { createStay, getStay } from './stays.service.js';
import { getSettings } from './settings.service.js';
import { paymentOptions } from './paymentGateways.service.js';

/** Guest app booking: the room catalog, public bookings and the signed-in guest's bookings. */

export const LUXURY_SUITES_CATALOG = [
  {
    id: 1,
    name: 'Executive Deluxe Suite',
    code: 'deluxe_suite',
    roomType: 'Suite',
    badge: 'Popular Choice',
    tagline: 'Expansive luxury with skyline views & high-floor serenity',
    basePrice: 380,
    sizeM2: 65,
    maxOccupancy: 3,
    bedType: '1 California King Bed',
    view: 'Panoramic City & Bay View',
    imageUrl: 'https://images.unsplash.com/photo-1582719478250-c89cae4dc85b?auto=format&fit=crop&w=1200&q=80',
    images: [
      'https://images.unsplash.com/photo-1582719478250-c89cae4dc85b?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1590490360182-c33d57733427?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1584622650111-993a426fbf0a?auto=format&fit=crop&w=1200&q=80',
    ],
    features: [
      'Digital Mobile Key & Automated Door Unlock',
      'Interactive Smart Lighting & Scene Presets',
      'Whisper-Quiet Multi-Zone Climate Control',
      '65" 4K HDR Smart TV with AirPlay & Casting',
      'Motorized Blackout Curtains & Electrochromic Privacy Glass',
      'Marble En-Suite with Rain Shower & Deep Soaking Tub',
      'Nespresso Vertuo Bar & Stocked Smart Cooler',
    ],
  },
  {
    id: 2,
    name: 'Presidential Penthouse',
    code: 'presidential_penthouse',
    roomType: 'Presidential Penthouse',
    badge: 'Ultimate Luxury',
    tagline: 'Exclusive top-floor sanctuary with private terrace and butler service',
    basePrice: 750,
    sizeM2: 120,
    maxOccupancy: 4,
    bedType: '2 King Master Suites',
    view: 'Private Skyline Ocean Terrace',
    imageUrl: 'https://images.unsplash.com/photo-1631049307264-da0ec9d70304?auto=format&fit=crop&w=1200&q=80',
    images: [
      'https://images.unsplash.com/photo-1631049307264-da0ec9d70304?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1591088398332-8a7791972843?auto=format&fit=crop&w=1200&q=80',
    ],
    features: [
      'Private Terrace with Outdoor Jacuzzi Lounge',
      'Dedicated 24/7 VIP Concierge & Butler Service',
      'Bang & Olufsen Spatial Audio System',
      'Smart Home Voice Control via Google Assistant',
      'Complimentary In-Room Dining Champagne Breakfast',
      'Designer Walk-in Dressing Suite',
      'Priority Access to Rooftop Infinity Club',
    ],
  },
  {
    id: 3,
    name: 'Deluxe Ocean View King',
    code: 'deluxe_king',
    roomType: 'Deluxe',
    badge: 'Guest Favorite',
    tagline: 'Contemporary seaside sanctuary designed for effortless relaxation',
    basePrice: 240,
    sizeM2: 42,
    maxOccupancy: 2,
    bedType: '1 King Bed',
    view: 'Direct Ocean & Sunset View',
    imageUrl: 'https://images.unsplash.com/photo-1590490360182-c33d57733427?auto=format&fit=crop&w=1200&q=80',
    images: ['https://images.unsplash.com/photo-1590490360182-c33d57733427?auto=format&fit=crop&w=1200&q=80'],
    features: [
      'Private Ocean-Facing Balcony',
      'Smart Thermostat with Eco-Comfort Presets',
      'Touchless Digital Key Access',
      '55" Ultra HD Streaming Television',
      'High-Speed Wi-Fi 6 Connection (500 Mbps)',
      'Luxury Rituals Toiletries & Plush Bathrobes',
    ],
  },
  {
    id: 4,
    name: 'Urban Comfort King',
    code: 'standard_king',
    roomType: 'Standard',
    badge: 'Great Value',
    tagline: 'Intelligently tailored urban room with modern smart comforts',
    basePrice: 165,
    sizeM2: 30,
    maxOccupancy: 2,
    bedType: '1 Queen or King Bed',
    view: 'Courtyard & City View',
    imageUrl: 'https://images.unsplash.com/photo-1618773928121-c32242e63f39?auto=format&fit=crop&w=1200&q=80',
    images: ['https://images.unsplash.com/photo-1618773928121-c32242e63f39?auto=format&fit=crop&w=1200&q=80'],
    features: [
      'Smart App Keyless Room Entry',
      'Individual AC Climate Control',
      'Ambient LED Mood Lighting',
      '50" Smart TV with Chromecast',
      'Workstation with USB-C Fast Charging Hub',
      'Complimentary Artisan Coffee & Tea Station',
    ],
  },
];

const TAX_RATE = 0.12;

/** Room type discount set in the admin, kept between 0 and 90 %. */
const clampDiscount = (v) => Math.min(90, Math.max(0, Number(v) || 0));
const applyDiscount = (rate, pct) => Math.round(rate * (1 - pct / 100) * 100) / 100;

/** The catalog with prices taken from the hotel's room types where they are set. */
export async function getCatalog(hotelId = null) {
  const [roomsCount, roomTypes, options] = await Promise.all([Room.countActive(hotelId), Room.allRoomTypes(hotelId), paymentOptions(hotelId ?? 1)]);
  const priceMap = {};
  const discountMap = {};
  for (const rt of roomTypes) {
    if (rt.base_price != null) priceMap[rt.name.toLowerCase()] = Number(rt.base_price);
    discountMap[rt.name.toLowerCase()] = clampDiscount(rt.discount_percent);
  }

  const catalog = LUXURY_SUITES_CATALOG.map((item) => {
    const matchedPrice = priceMap[item.roomType.toLowerCase()] ?? priceMap[item.name.toLowerCase()] ?? priceMap[item.code.toLowerCase()];
    const basePrice = matchedPrice !== undefined ? matchedPrice : item.basePrice;
    const discountPercent = discountMap[item.roomType.toLowerCase()] ?? discountMap[item.name.toLowerCase()] ?? discountMap[item.code.toLowerCase()] ?? 0;
    // basePrice is the normal nightly rate; price is what the guest pays per night after the admin's discount.
    return { ...item, currency: options.currency, basePrice, discountPercent, price: applyDiscount(basePrice, discountPercent) };
  });
  return {
    catalog,
    availableRoomsCount: roomsCount || 12,
    taxesPercent: TAX_RATE * 100,
    checkInTime: '15:00',
    checkOutTime: '12:00',
    currency: options.currency,
    // Which ways to pay the guest app should offer: online providers switched on in the admin, and pay at hotel.
    paymentOptions: { providers: options.providers, payAtHotel: options.payAtHotel },
  };
}

/** First active room free for [from, to): of the matched type, else any room. */
async function findFreeRoom(matchedDb, matchedSuite, from, to, hotelId = null) {
  const candidates = await Room.listActiveForBooking({ roomTypeId: matchedDb?.id, typeNameLike: matchedSuite.roomType, hotelId });
  for (const room of candidates) if (!(await Stay.findOverlap(null, room.id, from, to))) return room;
  for (const room of await Room.listActiveWithFloor(hotelId)) if (!(await Stay.findOverlap(null, room.id, from, to))) return room;
  return null;
}

const money = (n, currency) => `${currency} ${Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

/**
 * Prices a booking request. The quote is computed on the server only (the app's numbers are
 * never trusted), and it is exactly what gets charged online.
 */
export async function quoteBooking(body) {
  const arrivalDate = new Date(body.arrival);
  const departureDate = new Date(body.departure);
  if (isNaN(arrivalDate.getTime()) || isNaN(departureDate.getTime())) throw badRequest('Invalid arrival or departure date format');
  if (departureDate <= arrivalDate) throw badRequest('Departure date must be after arrival date');
  const nights = Math.max(1, Math.round((departureDate.getTime() - arrivalDate.getTime()) / 86_400_000));

  const hotelId = body.hotelId ?? null;
  const wanted = body.roomType.toLowerCase();
  const matchedDb = (await Room.allRoomTypes(hotelId)).find((rt) => rt.name.toLowerCase() === wanted || wanted.includes(rt.name.toLowerCase()) || rt.name.toLowerCase().includes(wanted));
  const matchedSuite = LUXURY_SUITES_CATALOG.find((s) => s.roomType.toLowerCase() === wanted || s.name.toLowerCase().includes(wanted) || s.code === body.roomType) || LUXURY_SUITES_CATALOG[0];

  const originalRate = matchedDb?.base_price != null ? Number(matchedDb.base_price) : matchedSuite.basePrice;
  const discountPercent = clampDiscount(matchedDb?.discount_percent);
  const ratePerNight = applyDiscount(originalRate, discountPercent);
  const subtotal = ratePerNight * nights;
  const taxes = Math.round(subtotal * TAX_RATE * 100) / 100;
  const totalAmount = Math.round((subtotal + taxes) * 100) / 100;

  return {
    hotelId: hotelId ?? matchedDb?.hotel_id ?? 1,
    arrival: arrivalDate.toISOString(),
    departure: departureDate.toISOString(),
    nights,
    roomTypeId: matchedDb?.id ?? null,
    suiteCode: matchedSuite.code,
    originalRate,
    discountPercent,
    discountAmount: Math.round((originalRate - ratePerNight) * nights * 100) / 100,
    ratePerNight,
    subtotal,
    taxes,
    totalAmount,
    currency: (await getSettings()).booking_currency,
  };
}

const suiteFor = (quote) => LUXURY_SUITES_CATALOG.find((s) => s.code === quote.suiteCode) || LUXURY_SUITES_CATALOG[0];
const roomTypeFor = async (quote) => (quote.roomTypeId ? (await Room.allRoomTypes()).find((rt) => rt.id === quote.roomTypeId) : null);

/** Throws if a booking that wants instant access has no free room. Checked before taking money. */
export async function assertBookable(body, quote) {
  if (body.instantAccess === false) return;
  const hotelId = body.hotelId ?? quote.hotelId ?? null;
  const room = await findFreeRoom(await roomTypeFor(quote), suiteFor(quote), new Date(quote.arrival), new Date(quote.departure), hotelId);
  if (!room) throw conflict('All suites are currently occupied for the selected dates. Please choose alternative dates.');
}

/** Writes the stay's folio: the room charge and, for an online payment, the settled payment. */
async function writeFolio(stay, quote, suiteName, payment) {
  const folioId = await Folio.create({
    hotel_id: quote.hotelId ?? stay.hotel_id ?? 1,
    stay_id: stay.id,
    guest_id: stay.guest.id,
    folio_number: `FOL-${stay.reference}-${Date.now().toString().slice(-4)}`,
    status: payment ? 'settled' : 'open',
    currency: quote.currency,
    balance: payment ? 0 : quote.totalAmount,
  });
  await Folio.addCharge({
    folio_id: folioId,
    charge_type: 'room_rate',
    description: `${suiteName} (${quote.nights} night${quote.nights > 1 ? 's' : ''} @ ${money(quote.ratePerNight, quote.currency)}/night)`,
    amount: quote.subtotal,
    tax_amount: quote.taxes,
    reference_id: stay.reference,
  });
  if (payment) {
    await Folio.addPayment({
      folio_id: folioId,
      payment_method: payment.channel === 'card' ? 'credit_card' : 'bank_transfer',
      amount: quote.totalAmount,
      transaction_reference: `${payment.provider}:${payment.reference}`,
      card_last_four: payment.cardLast4 || null,
      auth_code: null,
      settled_at: payment.paidAt ? new Date(payment.paidAt) : new Date(),
    });
  }
}

/**
 * Creates the booking. `payment` is the confirmed online payment ({ reference, channel, cardLast4, paidAt })
 * or null for pay-at-hotel. Only a paid booking with instant access gets a room and is checked in now.
 * Returns the confirmation data without a guest session (the caller decides whether to issue one).
 */
export async function fulfilBooking(body, quote, payment, meta) {
  const { adults, children, guest, specialRequests, instantAccess = true } = body;
  const suite = suiteFor(quote);
  const arrivalDate = new Date(quote.arrival);
  const departureDate = new Date(quote.departure);
  const grantAccess = Boolean(payment) && instantAccess;

  const compositeNotes = [
    guest.notes,
    specialRequests ? `Special Requests: ${specialRequests}` : null,
    `Rate: ${money(quote.ratePerNight, quote.currency)}/night (${quote.nights} nights). Total: ${money(quote.totalAmount, quote.currency)} (Taxes: ${money(quote.taxes, quote.currency)}). ` +
      (quote.discountPercent ? `Discount: ${quote.discountPercent}% off ${money(quote.originalRate, quote.currency)}. ` : '') +
      (payment ? `Paid online via ${payment.providerLabel || payment.provider} (ref ${payment.reference}).` : 'To be paid at the hotel.'),
  ]
    .filter(Boolean)
    .join(' | ');

  let assignedRoom = null;
  if (grantAccess) {
    assignedRoom = await findFreeRoom(await roomTypeFor(quote), suite, arrivalDate, departureDate, body.hotelId ?? quote.hotelId ?? null);
    if (!assignedRoom) throw conflict('All suites are currently occupied for the selected dates.');
  }

  const result = await createStay(
    {
      // Book under the guest's own account so the stay, their ID and app session all line up.
      guest: guest.id ? { id: guest.id } : { firstName: guest.firstName, lastName: guest.lastName, email: guest.email, phone: guest.phone || null },
      roomType: suite.roomType,
      roomId: assignedRoom?.id || null,
      checkInNow: grantAccess,
      arrival: arrivalDate,
      departure: departureDate,
      adults,
      children,
      notes: compositeNotes,
    },
    { type: 'guest', id: null, hotelId: body.hotelId ?? quote.hotelId ?? 1, ip: meta.ip },
  );

  const stay = result.stay;
  try {
    await writeFolio(stay, quote, suite.name, payment);
  } catch (folioErr) {
    console.warn('Folio write failed for stay', stay.id, folioErr.message);
  }

  return {
    stayId: stay.id,
    reference: stay.reference,
    accessCode: result.accessCode,
    qrToken: result.qrToken,
    qrUrl: result.qrUrl,
    roomNumber: stay.room?.number || assignedRoom?.number || null,
    floor: stay.room?.floor || assignedRoom?.floor || null,
    roomId: stay.room?.id || assignedRoom?.id || null,
    suiteName: suite.name,
    roomType: suite.roomType,
    arrival: body.arrival,
    departure: body.departure,
    nights: quote.nights,
    ratePerNight: quote.ratePerNight,
    originalRate: quote.originalRate ?? quote.ratePerNight,
    discountPercent: quote.discountPercent ?? 0,
    discountAmount: quote.discountAmount ?? 0,
    subtotal: quote.subtotal,
    taxes: quote.taxes,
    totalAmount: quote.totalAmount,
    currency: quote.currency,
    paymentMethod: payment ? payment.provider : 'pay_at_hotel',
    paymentStatus: payment ? 'paid' : 'unpaid',
    paymentReference: payment?.reference || null,
    cardLast4: payment?.cardLast4 || null,
    status: stay.status,
    accessGranted: grantAccess,
    digitalKeyCount: result.keys?.length || (grantAccess ? 1 : 0),
    guest: { id: stay.guest.id, firstName: guest.firstName, lastName: guest.lastName, email: guest.email, phone: guest.phone },
  };
}

/** Starts the guest-app session for a checked-in booking. */
export async function sessionForStay(stayId, meta) {
  const stay = await getStay(stayId);
  if (!stay || stay.status !== 'checked_in') return null;
  return startSession({ ...stay, room_id: stay.room?.id ?? null }, stay.guest.id, 'booking_code', meta);
}

/** Pay-at-hotel booking: a reservation without a room; the folio stays open. Returns { data, message }. */
export async function createPayAtHotelBooking(body, meta) {
  if (!(await getSettings()).pay_at_hotel_enabled) throw badRequest('Pay at hotel is not available. Please pay online to book.');
  const quote = await quoteBooking(body);
  const data = await fulfilBooking(body, quote, null, meta);
  return {
    data: { ...data, token: null, expiresAt: null },
    message: `Reservation ${data.reference} confirmed. You'll pay ${money(quote.totalAmount, quote.currency)} at the hotel.`,
  };
}

/** The signed-in guest's bookings, newest first. */
export const getMyBookings = (guestId) => Stay.bookingsForGuest(guestId);
