// src/lib/urbanpiper.js
//
// Thin client wrappers around the urbanpiper-* edge functions (like lib/hubrise.js).
// supabase.functions.invoke attaches the signed in Back Office user's session (or the paired
// device's); the edge functions check access to the location and hold the UrbanPiper key server
// side, so it never reaches the browser after connect. The calls themselves are built in
// lib/urbanpiperApi.js (node tested). In demo / mock mode they go to lib/urbanpiperMock.js, so the
// screens can be seen with no keys and nothing is sent anywhere.

import { supabase, isMock } from './supabase';
import { createUrbanpiperApi } from './urbanpiperApi.js';
import { createUrbanpiperMock } from './urbanpiperMock.js';

async function call(fn, body) {
  const { data, error } = await supabase.functions.invoke(fn, { body });
  if (error) {
    let msg = error.message;
    try { const ctx = await error.context?.json?.(); if (ctx?.error) msg = ctx.error; } catch { /* ignore */ }
    throw new Error(msg || 'request failed');
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

const mock = isMock ? createUrbanpiperMock() : null;
const api = createUrbanpiperApi(mock ? mock.invoke : call);

export const urbanpiperIsDemo = !!mock;

// ── Connection (Back Office) ────────────────────────────────────────────────
export const urbanpiperStatus = (locId) => api.status(locId);
export const urbanpiperConnect = (locId, creds) => api.connect(locId, creds);
export const urbanpiperSaveStore = (locId, store) => api.saveStore(locId, store);
export const urbanpiperSetPolicy = (locId, patch) => api.setPolicy(locId, patch);
export const urbanpiperRegisterWebhooks = (locId) => api.registerWebhooks(locId);
export const urbanpiperDisconnect = (locId) => api.disconnect(locId);

// ── Menu and stock ──────────────────────────────────────────────────────────
export const urbanpiperPreviewMenu = (locId) => api.previewMenu(locId);
export const urbanpiperSendMenu = (locId) => api.sendMenu(locId);
export const urbanpiperResyncStock = (locId) => api.resyncStock(locId);
export const urbanpiperPushStock = (locId, changes) => api.pushStock(locId, changes);

// ── Pause orders (Back Office and the Orders screen) ────────────────────────
export const urbanpiperPause = (locId, opts) => api.pause(locId, opts);
export const urbanpiperResume = (locId, opts) => api.resume(locId, opts);

// ── Order status (the POS goes through lib/deliveryAppPush, which picks the pipe) ──
export const urbanpiperPushStatus = (locId, ref, action, opts) => api.pushStatus(locId, ref, action, opts);

// ── Reads for the card (menus to pick, refs to download) ────────────────────
export async function urbanpiperMenus(locId) {
  if (mock) return mock.menus.map((m) => ({ ...m }));
  const { data } = await supabase.from('menus').select('id, name, is_active').eq('location_id', locId).order('sort_order', { ascending: true });
  return data || [];
}

export async function urbanpiperRefsData(locId) {
  if (mock) return JSON.parse(JSON.stringify(mock.refs));
  const [{ data: categories }, { data: items }, { data: groups }] = await Promise.all([
    supabase.from('menu_categories').select('id,name,label').eq('location_id', locId),
    supabase.from('menu_items').select('id,name,menu_name,parent_id,archived').eq('location_id', locId),
    supabase.from('modifier_groups').select('id,name,options').eq('location_id', locId),
  ]);
  return { categories: categories || [], items: items || [], groups: groups || [] };
}
