// src/lib/bamboohr.js  (5.12.338, the BambooHR link)
//
// Thin wrappers around the bamboohr edge function. supabase.functions.invoke attaches the signed in
// Back Office login; the function checks site access and keeps the BambooHR key server side (in the
// vault): it never reaches the browser.

import { supabase } from './supabase';

async function call(body) {
  const { data, error } = await supabase.functions.invoke('bamboohr', { body });
  if (error) {
    let msg = error.message;
    try { const ctx = await error.context?.json?.(); if (ctx?.error) msg = ctx.error; } catch { /* ignore */ }
    throw new Error(msg || 'BambooHR request failed');
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

export const bambooStatus = (locationId) => call({ action: 'status', locationId });
export const bambooConnect = (locationId, domain, apiKey) => call({ action: 'connect', locationId, domain, apiKey });
export const bambooLists = (locationId) => call({ action: 'lists', locationId });
// 5.12.354: the company's BambooHR leaver types and reasons, for the archive dialog (any manager of the site).
// Answers { connected, types: [name], reasons: [name], failed? }.
export const bambooLeaverOptions = (locationId) => call({ action: 'leaver_options', locationId });
export const bambooSaveMapping = (locationId, mapping) => call({ action: 'save_mapping', locationId, mapping });
export const bambooSetMode = (locationId, mode) => call({ action: 'set_mode', locationId, mode });
export const bambooPair = (locationId, personKey, bambooId) => call({ action: 'pair', locationId, personKey, bambooId: bambooId || '' });
export const bambooCreateEmployee = (locationId, personKey) => call({ action: 'create_employee', locationId, personKey });
export const bambooRun = (locationId) => call({ action: 'run', locationId });
export const bambooSendOne = (locationId, personKey) => call({ action: 'send_one', locationId, personKey });
export const bambooInBamboo = (locationId, personKey) => call({ action: 'in_bamboo', locationId, personKey });
export const bambooResend = (locationId, personKey) => call({ action: 'resend', locationId, personKey });
export const bambooDisconnect = (locationId) => call({ action: 'disconnect', locationId });
