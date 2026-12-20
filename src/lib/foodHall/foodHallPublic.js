// src/lib/foodHall/foodHallPublic.js
// FOOD HALL release 1: is this site an enabled food hall? Fails closed to "not a hall" (null):
// any error, a database without the food hall file, or a hall that is switched off.

export const FOOD_HALL_MODES = ['online', 'qr', 'counter'];

export const FOOD_HALL_READ_MS = 2500;   // a slow database never holds an ordering page

export async function readFoodHall(client, opsLocationId, timeoutMs = FOOD_HALL_READ_MS) {
  if (!client || !opsLocationId) return null;
  let timer;
  try {
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ data: null, error: { message: 'timeout' } }), timeoutMs); });
    const { data, error } = await Promise.race([client.rpc('food_hall_public', { p_location_id: opsLocationId }), late]);
    if (error || !data || data.hall !== true) return null;
    const venues = Array.isArray(data.venues) ? data.venues.filter((v) => v && v.location_id) : [];
    if (!venues.length) return null;
    // 5.12.330: the hall's ways to order (at least one is on; an older database says nothing, so both).
    const tableService = data.table_service !== false;
    const counterCollect = data.counter_collect !== false || !tableService;
    return { hallLocationId: data.hall_location_id, venues, tableService, counterCollect, showClosed: data.show_closed !== false };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
