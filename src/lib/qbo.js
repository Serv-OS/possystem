// src/lib/qbo.js
//
// QuickBooks Online, slice 1 (5.12.131): thin wrappers around qbo-connect and qbo-config.
// supabase.functions.invoke attaches the signed in Back Office user's token; the functions
// check site access and hold the QuickBooks tokens (sealed) server side.

import { supabase } from './supabase';

async function call(fn, body) {
  const { data, error } = await supabase.functions.invoke(fn, { body });
  if (error) {
    let msg = error.message, extra = {};
    try {
      const ctx = await error.context?.json?.();
      if (ctx?.error) msg = ctx.error;
      extra = { reconnect: !!ctx?.reconnect, tid: ctx?.tid || null, errors: ctx?.errors || null };
    } catch { /* ignore */ }
    throw Object.assign(new Error(msg || 'QuickBooks request failed'), extra);
  }
  if (data?.error) throw Object.assign(new Error(data.error), { reconnect: !!data.reconnect, tid: data.tid || null });
  return data;
}

export const qboStatus = (locationId) => call('qbo-connect', { action: 'status', locationId });
export const qboOAuthStart = (locationId, returnUrl, environment = 'production') => call('qbo-connect', { action: 'oauth_start', locationId, returnUrl, environment });
export const qboOAuthFinish = (code, realmId, state) => call('qbo-connect', { action: 'oauth_finish', code, realmId, state });
export const qboLinkCompany = (locationId, connectionId) => call('qbo-connect', { action: 'link_company', locationId, connectionId });
export const qboDisconnect = (locationId) => call('qbo-connect', { action: 'disconnect', locationId });

export const qboOptions = (locationId) => call('qbo-config', { action: 'options', locationId });
export const qboSaveSetup = (locationId, mapping, qboLocationId) => call('qbo-config', { action: 'save', locationId, mapping, qboLocationId });
export const qboMakeAccounts = (locationId) => call('qbo-config', { action: 'make_accounts', locationId });
export const qboMakeLocation = (locationId) => call('qbo-config', { action: 'make_location', locationId });
export const qboRunTests = (locationId) => call('qbo-config', { action: 'run_tests', locationId });
export const qboLastTests = (locationId) => call('qbo-config', { action: 'last_tests', locationId });

// D2 (5.12.138): the daily sales journal entry.
export const qboDayPreview = (locationId, date) => call('qbo-sales', { action: 'preview', locationId, date });
export const qboDayPost = (locationId, date) => call('qbo-sales', { action: 'post', locationId, date });
export const qboDayHistory = (locationId) => call('qbo-sales', { action: 'history', locationId });
export const qboDaySettings = (locationId, autoDaily, startDate) => call('qbo-sales', { action: 'settings', locationId, autoDaily, startDate });

// D5 (5.12.141): supplier bills and credits.
export const qboBillsList = (locationId) => call('qbo-bills', { action: 'list', locationId });
export const qboSendBill = (locationId, invoiceId) => call('qbo-bills', { action: 'send_bill', locationId, invoiceId });
export const qboSendCredit = (locationId, noteId) => call('qbo-bills', { action: 'send_credit', locationId, noteId });
export const qboBillsSettings = (locationId, autoBills) => call('qbo-bills', { action: 'settings', locationId, autoBills });

// D5 part 2 (5.12.142): the month end stock journal.
export const qboStockPreview = (locationId, month) => call('qbo-bills', { action: 'stock_preview', locationId, month });
export const qboStockSend = (locationId, month) => call('qbo-bills', { action: 'stock_send', locationId, month });
// D4 (5.12.144): the sales tax report for filing (reads only).
export const qboTaxReport = (locationId, from, to) => call('qbo-sales', { action: 'tax_report', locationId, from, to });

export { methodLabel, accountsForRole, TRACK_LOCATIONS_STEPS } from '../../supabase/functions/_shared/qboPlan.js';
