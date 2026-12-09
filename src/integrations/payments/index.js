import * as paystack from './paystack.js';
import * as flutterwave from './flutterwave.js';

/** Online payment providers the hotel can switch on from the admin. */
export const PROVIDERS = { paystack, flutterwave };
export const PROVIDER_IDS = Object.keys(PROVIDERS);

export const providerFor = (id) => PROVIDERS[id] || null;
