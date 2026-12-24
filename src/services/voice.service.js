import { guestCommand, listRoomDevices } from './controls.service.js';
import { setRoomStatus } from './roomStatus.service.js';
import { createGuestRequest } from './requests.service.js';
import { env } from '../config/env.js';
import { AppError, badRequest } from '../utils/errors.js';

const TRANSCRIBE_PROMPT = 'Transcribe this spoken hotel room voice command into plain text. Return only the exact words spoken, with no extra commentary.';

/** 3GP files start with an "ftyp" box whose brand is 3gp4/3gp5/3gp6/3gs7. */
function looksLike3gp(buffer) {
  if (!buffer || buffer.length < 12) return false;
  return buffer.toString('latin1', 4, 8) === 'ftyp' && buffer.toString('latin1', 8, 11) === '3gp';
}

/**
 * Asks Gemini for a transcript. Tries the configured model and then fallbacks. A request Gemini
 * calls invalid is retried without the thinking setting (not every model accepts it) and, for
 * .m4a recordings, labelled audio/aac (a type Gemini lists) instead of audio/mp4.
 */
async function transcribeWithGemini(buffer, mimeType) {
  const models = [...new Set([env.voice.geminiModel, 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.8-flash'].filter(Boolean))];
  const mimes = mimeType === 'audio/mp4' ? ['audio/mp4', 'audio/aac'] : [mimeType];
  const data = buffer.toString('base64');
  let lastError = 'Gemini transcription failed';

  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(env.voice.geminiApiKey)}`;
    const attempts = [];
    for (const mime of mimes) {
      attempts.push({ mime, thinking: true }, { mime, thinking: false });
    }
    let modelGone = false;
    for (const { mime, thinking } of attempts) {
      let res;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(20000),
          body: JSON.stringify({
            contents: [{ parts: [{ text: TRANSCRIBE_PROMPT }, { inlineData: { mimeType: mime, data } }] }],
            generationConfig: { maxOutputTokens: 64, temperature: 0, ...(thinking ? { thinkingConfig: { thinkingBudget: 0 } } : {}) },
          }),
        });
      } catch (err) {
        lastError = err?.message || 'Gemini transcription timed out';
        break; // timeout or network: try the next model
      }
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join(' ').trim();
        if (!text) throw badRequest('Could not hear any speech in the audio clip. Please try again.');
        return text;
      }
      lastError = json.error?.message || `Gemini transcription failed (${res.status})`;
      console.warn(`[voice] Gemini ${model} (${mime}${thinking ? ', thinkingBudget 0' : ''}, ${buffer.length} bytes) -> ${res.status}: ${lastError}`);
      if (res.status === 400) continue; // try the request in another form
      if (res.status === 401 || res.status === 403) throw new AppError(502, `Gemini API key rejected: ${lastError}`, 'TRANSCRIPTION_FAILED');
      modelGone = true; // 404 (model retired), 429/5xx (busy): next model
      break;
    }
    // Every form of the request was refused as invalid: the audio itself is the problem, and
    // other models would refuse it too.
    if (!modelGone) break;
  }
  throw new AppError(502, lastError, 'TRANSCRIPTION_FAILED');
}

/**
 * Transcribes a short voice-command audio clip using Gemini (if GEMINI_API_KEY is set)
 * or OpenAI Whisper (if OPENAI_API_KEY is set).
 */
export async function transcribeAudio(buffer, mimeType = 'audio/mp4') {
  let cleanMime = (mimeType || 'audio/mp4').split(';')[0].trim().toLowerCase();
  if (!cleanMime.startsWith('audio/') || cleanMime === 'audio/m4a' || cleanMime === 'audio/x-m4a') {
    cleanMime = 'audio/mp4';
  }

  // Older app builds recorded AMR-NB in a .3gp file on Android. Neither Gemini nor Whisper reads
  // that format, so say what to do instead of passing on the provider's "invalid argument".
  if (/3gpp|amr/.test(cleanMime) || looksLike3gp(buffer)) {
    throw new AppError(
      415,
      'This version of the app records voice in a format the assistant cannot read. Please update the SmartStay app, or type your command.',
      'UNSUPPORTED_AUDIO_FORMAT'
    );
  }

  if (env.voice.geminiApiKey) {
    let lastError = 'Gemini transcription failed';
    try {
      return await transcribeWithGemini(buffer, cleanMime);
    } catch (err) {
      if (err.status === 400 && err.code !== 'TRANSCRIPTION_FAILED') throw err; // e.g. no speech heard
      lastError = err.message || lastError;
    }
    if (!env.voice.openaiApiKey) throw new AppError(502, lastError, 'TRANSCRIPTION_FAILED');
  }

  if (env.voice.openaiApiKey) {
    const ext = cleanMime.includes('webm') ? 'webm' : cleanMime.includes('wav') ? 'wav' : cleanMime.includes('mpeg') ? 'mp3' : 'm4a';
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: cleanMime }), `voice.${ext}`);
    form.append('model', 'whisper-1');
    const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.voice.openaiApiKey}` },
      signal: AbortSignal.timeout(10000),
      body: form,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new AppError(502, json.error?.message || `Whisper transcription failed (${res.status})`, 'TRANSCRIPTION_FAILED');
    }
    const text = (json.text || '').trim();
    if (!text) throw badRequest('Could not hear any speech in the audio clip. Please try again.');
    return text;
  }

  throw new AppError(
    503,
    'Server voice transcription is not configured yet. Add GEMINI_API_KEY or OPENAI_API_KEY to the API environment.',
    'STT_NOT_CONFIGURED'
  );
}

/**
 * Voice assistant for the guest app (Google Assistant style). Matches keywords in what the
 * guest said and controls room devices, sets DND or cleaning, opens requests or answers FAQs.
 */

const has = (text, words) => words.some((w) => text.includes(w));

/** Removes "hey google", "please", "can you" and similar from the start. */
function cleanUp(speech) {
  return speech
    .toLowerCase()
    .replace(/^(hey|ok|okay)\s+(google|smartstay|assistant|siri|alexa)[,\s]*/i, '')
    .replace(/^(please|can you|could you|would you|i want to|i'd like to)\s+/i, '')
    .trim();
}

/** Answers for a guest without a room yet. */
function answerWithoutRoom(speech) {
  if (has(speech, ['wifi', 'wi-fi', 'internet'])) return { action: 'info_wifi', speechReply: 'Our complimentary high-speed Wi-Fi is Serene-Luxury-Guest. Simply enter your room number to connect.' };
  if (has(speech, ['breakfast', 'dining'])) return { action: 'info_breakfast', speechReply: 'Breakfast is served daily from 6:30 AM to 10:30 AM at The Palm Terrace on Level 1.' };
  if (has(speech, ['pool', 'gym'])) return { action: 'info_amenities', speechReply: 'The Rooftop Infinity Pool and Fitness Center on Level 4 are open daily from 6:00 AM to 10:00 PM.' };
  return { action: 'no_active_room', speechReply: 'You are not checked into an active room suite yet. Once you link your stay, you can control your lights, climate, and TV via voice!' };
}

async function climate(speech, command, thermostat, zoneLabel = '') {
  const prefix = zoneLabel ? `${zoneLabel} ` : '';
  const numMatch = speech.match(/\b([1-3][0-9])\b/);
  if (has(speech, ['off', 'stop', 'standby'])) {
    await command(thermostat, { power: false });
    return { action: 'climate_off', speechReply: `${prefix}Air conditioning turned off.` };
  }
  if (speech.includes('eco')) {
    await command(thermostat, { power: true, mode: 'auto' });
    return { action: 'climate_eco', speechReply: `Eco comfort mode activated for ${zoneLabel ? `the ${zoneLabel.toLowerCase()}` : 'your suite'}.` };
  }
  if (numMatch && thermostat) {
    const targetC = parseInt(numMatch[1], 10);
    await command(thermostat, { power: true, setpoint: targetC });
    return { action: 'climate_setpoint', speechReply: `${prefix}Climate setpoint adjusted to ${targetC}°C.`, executedDetails: { setpoint: targetC } };
  }
  if (has(speech, ['cooler', 'cold', 'lower'])) {
    await command(thermostat, { power: true, setpoint: 20 });
    return { action: 'climate_cooler', speechReply: `${prefix}Temperature lowered to 20°C.` };
  }
  if (has(speech, ['warmer', 'warm', 'higher'])) {
    await command(thermostat, { power: true, setpoint: 24 });
    return { action: 'climate_warmer', speechReply: `${prefix}Temperature raised to 24°C.` };
  }
  await command(thermostat, { power: true, mode: 'cool' });
  return { action: 'climate_on', speechReply: `${prefix}Air conditioning turned on.` };
}

async function lighting(speech, command, light, zoneLabel = '') {
  const prefix = zoneLabel ? `${zoneLabel} ` : 'Suite ';
  const dimmable = Boolean(light?.capabilities?.dimmable);
  const withBrightness = (pct) => (dimmable ? { on: true, brightness: pct } : { on: true });

  if (has(speech, ['off', 'all off'])) {
    await command(light, { on: false });
    return { action: 'lights_off', speechReply: `${prefix}lights turned off.` };
  }
  if (has(speech, ['cinema', 'movie'])) {
    await command(light, withBrightness(25));
    return { action: 'scene_cinema', speechReply: dimmable ? 'Cinema atmosphere mode activated. Lights dimmed to 25% for your screening.' : 'Cinema atmosphere mode activated. Suite lights turned on.' };
  }
  if (speech.includes('relax')) {
    await command(light, withBrightness(50));
    return { action: 'scene_relax', speechReply: 'Relaxation ambient scene activated.' };
  }
  if (speech.includes('romantic')) {
    await command(light, withBrightness(35));
    return { action: 'scene_romantic', speechReply: 'Romantic mood lighting enabled.' };
  }
  if (has(speech, ['night', 'sleep'])) {
    await command(light, withBrightness(10));
    return { action: 'scene_night', speechReply: 'Night mode engaged. Suite lighting adjusted to sleep levels.' };
  }
  const pctMatch = speech.match(/\b([1-9][0-9]?|100)%\b/);
  if (pctMatch && light) {
    const brightness = parseInt(pctMatch[1], 10);
    await command(light, withBrightness(brightness));
    return { action: 'lights_dim', speechReply: dimmable ? `${prefix}lighting adjusted to ${brightness}% brightness.` : `${prefix}lights turned on.` };
  }
  await command(light, { on: true });
  return { action: 'lights_on', speechReply: `${prefix}lights turned on.` };
}

async function curtains(speech, command, curtain) {
  if (has(speech, ['close', 'shut'])) {
    await command(curtain, { action: 'close' });
    return { action: 'curtains_close', speechReply: 'Closing motorized suite curtains.' };
  }
  await command(curtain, { action: 'open' });
  return { action: 'curtains_open', speechReply: 'Opening motorized curtains to let in natural light.' };
}

async function television(speech, command, tv, zoneLabel = '') {
  const prefix = zoneLabel ? `${zoneLabel} ` : 'Smart ';
  if (speech.includes('off')) {
    await command(tv, { power: false });
    return { action: 'tv_off', speechReply: `${prefix}TV turned off.` };
  }
  if (speech.includes('mute')) {
    await command(tv, { mute: true });
    return { action: 'tv_mute', speechReply: `${prefix}TV audio muted.` };
  }
  if (speech.includes('unmute')) {
    await command(tv, { mute: false });
    return { action: 'tv_unmute', speechReply: `${prefix}TV audio unmuted.` };
  }
  await command(tv, { power: true });
  return { action: 'tv_on', speechReply: `${prefix}TV powered on.` };
}

async function fridge(speech, command, fridgeDev, zoneLabel = '') {
  const prefix = zoneLabel ? `${zoneLabel} ` : 'Mini-bar ';
  if (has(speech, ['off', 'standby', 'stop'])) {
    await command(fridgeDev, { power: false });
    return { action: 'fridge_off', speechReply: `${prefix}fridge turned off.` };
  }
  await command(fridgeDev, { power: true });
  return { action: 'fridge_on', speechReply: `${prefix}fridge turned on.` };
}

/**
 * Handles one spoken command for the signed-in guest.
 * Returns { noRoom: true, action, speechReply } when the guest has no room yet,
 * otherwise { action, speechReply, originalPrompt, executedDetails }.
 */
export async function handleVoiceCommand({ roomId, stayId, guestId }, speechText) {
  const rawSpeech = speechText.trim();
  const speech = cleanUp(rawSpeech);
  if (!roomId) return { noRoom: true, ...answerWithoutRoom(speech) };

  const devices = await listRoomDevices(roomId);
  // Separate Bedroom vs Parlor by keywords ("parlor", "parlour", "living room", "sitting room", "lounge")
  const wantsParlor = has(speech, ['parlor', 'parlour', 'living room', 'sitting room', 'lounge']);
  const wantsBoth = has(speech, ['all lights', 'both lights', 'everything off', 'all off']);
  const zoneLabel = wantsParlor ? 'Parlor' : '';

  const relayPrefix = wantsParlor
    ? { light: 'parlor_light', thermostat: 'parlor_ac', tv: 'parlor_tv', other: 'parlor_fridge' }
    : { light: 'light', thermostat: 'ac', tv: 'tv', other: 'fridge' };

  const ofType = (type, customPrefix = null) => {
    const prefix = customPrefix || relayPrefix[type];
    const isExact = (d) => prefix && typeof d.externalId === 'string' && new RegExp(`^${prefix}-[^-]+$`, 'i').test(d.externalId);
    const isParlorDev = (d) => Boolean(d?.externalId?.toLowerCase().startsWith('parlor_') || d?.name?.toLowerCase().includes('parlor'));
    return (
      devices.find((d) => d.type === type && isExact(d)) ||
      devices.find((d) => d.type === type && (wantsParlor ? isParlorDev(d) : !isParlorDev(d)) && d.online !== false) ||
      devices.find((d) => d.type === type && (wantsParlor ? isParlorDev(d) : !isParlorDev(d))) ||
      devices.find((d) => d.type === type)
    );
  };
  // Sends a device command when the room has that device; missing devices are skipped silently.
  const command = async (device, body) => {
    if (device) await guestCommand({ roomId, guestId }, device.id, body);
  };
  const guest = { roomId, stayId, guestId };

  let result;
  if (has(speech, ['temperature', 'temp', 'ac', 'air condition', 'thermostat', 'cooler', 'warmer', 'degrees', 'celsius'])) {
    result = await climate(speech, command, ofType('thermostat'), zoneLabel);
  } else if (has(speech, ['light', 'lights', 'lamp', 'scene', 'cinema', 'movie', 'relax', 'romantic', 'night', 'sleep', 'dim', 'bright'])) {
    if (wantsBoth && !wantsParlor) {
      const on = !has(speech, ['off', 'all off']);
      await Promise.all([
        command(ofType('light', 'light'), { on }),
        command(ofType('light', 'parlor_light'), { on }),
      ]);
      result = { action: on ? 'lights_on' : 'lights_off', speechReply: on ? 'All bedroom and parlor lights turned on.' : 'All bedroom and parlor lights turned off.' };
    } else {
      result = await lighting(speech, command, ofType('light'), zoneLabel);
    }
  } else if (has(speech, ['curtain', 'curtains', 'drapes', 'blinds', 'privacy glass', 'frost'])) {
    result = await curtains(speech, command, ofType('curtain'));
  } else if (has(speech, ['tv', 'television', 'netflix', 'spotify', 'volume', 'mute', 'unmute'])) {
    result = await television(speech, command, ofType('tv'), zoneLabel);
  } else if (has(speech, ['fridge', 'refrigerator', 'minibar', 'mini-bar', 'mini bar'])) {
    result = await fridge(speech, command, ofType('other'), zoneLabel);
  } else if (has(speech, ['disturb', 'dnd'])) {
    if (has(speech, ['off', 'cancel', 'disable'])) {
      await setRoomStatus(guest, { dnd: false });
      result = { action: 'dnd_disabled', speechReply: 'Do Not Disturb has been cancelled. Staff may now service your suite.' };
    } else {
      await setRoomStatus(guest, { dnd: true });
      result = { action: 'dnd_enabled', speechReply: 'Do Not Disturb enabled. Front desk and housekeeping have been notified.' };
    }
  } else if (has(speech, ['towel', 'towels', 'pillow', 'pillows', 'blanket', 'toiletries', 'clean', 'housekeeping', 'water', 'porter', 'luggage'])) {
    if (has(speech, ['clean', 'turn down'])) {
      await setRoomStatus(guest, { cleaningRequested: true });
      result = { action: 'cleaning_requested', speechReply: 'Room turnover requested. Housekeeping has received your dispatch.' };
    } else {
      await createGuestRequest({ ...guest, category: 'housekeeping', description: `Voice Command: ${rawSpeech}`, priority: 'normal' });
      result = { action: 'service_dispatched', speechReply: `I have dispatched a request for ${rawSpeech}. An attendant will deliver it to your suite within 10 minutes.` };
    }
  } else if (has(speech, ['wifi', 'wi-fi', 'internet'])) {
    result = { action: 'info_wifi', speechReply: 'The complimentary high-speed Wi-Fi is "Serene-Luxury-Guest". Connect with your room number for 500 Mbps connection.' };
  } else if (has(speech, ['breakfast', 'dining'])) {
    result = { action: 'info_breakfast', speechReply: 'Breakfast is served daily from 6:30 to 10:30 AM at The Palm Terrace on Level 1. In-room dining is also available 24/7.' };
  } else if (has(speech, ['checkout', 'check out'])) {
    result = { action: 'info_checkout', speechReply: 'Standard check-out is at 12:00 PM (Noon). You can request late check-out or express checkout directly in the app.' };
  } else if (has(speech, ['pool', 'gym', 'fitness'])) {
    result = { action: 'info_amenities', speechReply: 'The Rooftop Infinity Pool and Fitness Club are on Level 4, open from 6:00 AM to 10:00 PM daily.' };
  } else {
    result = {
      action: 'ai_fallback',
      speechReply: `I heard: "${rawSpeech}". I have noted your inquiry. You can ask me to adjust the room temperature, toggle lights, order extra towels, or inquire about hotel amenities anytime!`,
    };
  }
  return { action: result.action, speechReply: result.speechReply, originalPrompt: rawSpeech, executedDetails: result.executedDetails ?? null };
}
